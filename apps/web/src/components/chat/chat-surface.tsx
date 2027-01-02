import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { ConfirmDialog } from "@web/components/admin/confirm-dialog";
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from "@web/components/ai-elements/conversation";
import { Sheet, SheetContent, SheetTitle } from "@web/components/ui/sheet";
import { useAuthSession } from "@web/lib/use-auth-session";
import {
	chatCreateConversation,
	chatDeleteConversation,
	chatGetConversation,
	chatListConversations,
	chatRenameConversation,
} from "@web/server/chat/conversations";
import { Maximize2Icon, MenuIcon, PlusIcon, XIcon } from "lucide-react";
import {
	type MutableRefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { redirectToLogin } from "./chat-auth";
import { ChatComposer, type GuestQuotaInfo } from "./chat-composer";
import { ChatDeleteDialog, ChatRenameDialog } from "./chat-dialogs";
import { ChatEmpty } from "./chat-empty";
import {
	ACTIVE_PREF_KEY,
	emptyGuestState,
	GUEST_STORAGE_KEY,
	type GuestConversation,
	type GuestStoreState,
	localStorageUsable,
	nextSeq,
	readGuestState,
	type StoredMessage,
	sanitizeMessage,
	sortConversations,
	sortMessages,
	titleFromQuestion,
	toWhiteListHistory,
	writeGuestState,
} from "./chat-history-store";
import { ChatMessages } from "./chat-messages";
import {
	type CachedConversationData,
	CHAT_CACHE_GC_TIME,
	CHAT_CONVERSATION_STALE_TIME,
	CHAT_LIST_STALE_TIME,
	type ConversationScrollAnchor,
	chatQueryKeys,
	clearUserChatQueries,
	getCachedConversation,
	getCachedConversations,
	getCachedScrollAnchor,
	removeCachedConversation,
	setCachedConversation,
	setCachedConversations,
	setCachedScrollAnchor,
} from "./chat-query-keys";
import { ChatConversationList, type ConversationMeta } from "./chat-sidebar";
import type {
	AssistantDisplayItem,
	ChatDownloadWidget,
	ChatErrorInfo,
	ChatEvent,
	ChatMessage,
	ChatSourceItem,
	ChatTagRankingWidget,
	ChatToolStep,
	DisplayItem,
} from "./chat-types";

function newId(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function mergeSources(
	previous: ChatSourceItem[],
	next: ChatSourceItem[],
): ChatSourceItem[] {
	const seen = new Set(previous.map((item) => item.id));
	const merged = [...previous];
	for (const item of next) {
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		merged.push(item);
	}
	return merged;
}

function messageFromApi(
	raw: unknown,
	fallbackSeq: number,
): StoredMessage | null {
	if (!raw || typeof raw !== "object") return null;
	const m = raw as Record<string, unknown>;
	const toolCallId =
		typeof m.toolCallId === "string"
			? m.toolCallId
			: typeof m.tool_call_id === "string"
				? m.tool_call_id
				: undefined;
	return sanitizeMessage(
		{
			id: m.id,
			seq: m.seq,
			role: m.role,
			content: m.content,
			createdAt: m.createdAt,
			model: m.model,
			finishReason: m.finishReason,
			sources: m.sources,
			steps: m.steps,
			tagRanking: m.tagRanking,
			downloads: m.downloads,
			toolCalls: m.toolCalls,
			toolCallId,
		},
		fallbackSeq,
	);
}

export function messagesToDisplay(messages: StoredMessage[]): DisplayItem[] {
	const out: DisplayItem[] = [];
	let pendingToolSteps: ChatToolStep[] = [];
	for (const m of sortMessages(messages)) {
		if (m.role === "user") {
			pendingToolSteps = [];
			out.push({ id: m.id, role: "user", content: m.content });
		} else if (m.role === "tool") {
			pendingToolSteps.push({
				id: m.toolCallId ?? m.id,
				label: "已执行站内检索",
			});
		} else if (m.role === "assistant") {
			// 多轮工具调用过程中，模型边发 tool_calls 边带出的过渡文案会作为中间消息入库
			// （用于维持 OpenAI 上下文协议），其正文已合并进最终 assistant 回复；
			// 这里跳过带 toolCalls 的中间消息，避免同一轮回答被拆成多条气泡并重复展示。
			if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
				continue;
			}
			if (
				m.content.trim() !== "" ||
				(m.sources && m.sources.length > 0) ||
				m.tagRanking ||
				m.downloads
			) {
				const steps =
					m.steps && m.steps.length > 0 ? m.steps : pendingToolSteps;
				pendingToolSteps = [];
				out.push({
					id: m.id,
					role: "assistant",
					status: m.finishReason === "aborted" ? "stopped" : "done",
					text: m.content,
					statusLines: steps,
					sources: m.sources ?? [],
					tagRanking: m.tagRanking ?? null,
					downloads: m.downloads ?? null,
				});
			}
		}
	}
	return out;
}

function isNotFoundError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const e = error as { status?: number; message?: string; code?: string };
	return (
		e.status === 404 ||
		e.code === "conversation_not_found" ||
		(typeof e.message === "string" && e.message.includes("会话不存在"))
	);
}

function readActivePrefId(userId: string | null): string | null {
	if (!userId || typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(ACTIVE_PREF_KEY);
		if (!raw) return null;
		const pref = JSON.parse(raw) as {
			userId?: unknown;
			conversationId?: unknown;
		};
		if (pref.userId === userId && typeof pref.conversationId === "string") {
			return pref.conversationId;
		}
	} catch {
		/* ignore */
	}
	return null;
}

function buildCachedConversationData(
	res: {
		conversation?: ConversationMeta;
		messages?: unknown[];
	} | null,
): CachedConversationData {
	const rawMessages = res?.messages ?? [];
	const stored = rawMessages
		.map((m, index) => messageFromApi(m, index + 1))
		.filter((m): m is StoredMessage => !!m);
	const questionPairs: Array<[string, string]> = [];
	let lastUser = "";
	for (const msg of sortMessages(stored)) {
		if (msg.role === "user") lastUser = msg.content;
		if (msg.role === "assistant" && lastUser) {
			questionPairs.push([msg.id, lastUser]);
		}
	}
	const meta = res?.conversation;
	return {
		conversation:
			meta && typeof meta.id === "string"
				? {
						id: meta.id,
						title: meta.title,
						createdAt: meta.createdAt,
						updatedAt: meta.updatedAt,
					}
				: undefined,
		items: messagesToDisplay(stored),
		history: toWhiteListHistory(stored),
		questionByAssistant: questionPairs,
	};
}

const BOTTOM_THRESHOLD_PX = 72;

function ChatScrollAnchorSync({
	conversationId,
	loading,
	itemCount,
	scrollScope,
	queryClient,
	fallbackAnchorsRef,
}: {
	conversationId: string | null;
	loading: boolean;
	itemCount: number;
	scrollScope: string;
	queryClient: QueryClient | undefined;
	fallbackAnchorsRef: MutableRefObject<Map<string, ConversationScrollAnchor>>;
}) {
	const { scrollRef, scrollToBottom, stopScroll } = useStickToBottomContext();
	const restoringRef = useRef(false);
	const restoreRafRef = useRef(0);
	const activeKeyRef = useRef<string | null>(null);
	const lastRestoredKeyRef = useRef<string | null>(null);

	useEffect(() => {
		activeKeyRef.current = conversationId;
		const el = scrollRef.current;
		if (!el) return;

		const onScroll = () => {
			if (restoringRef.current || loading || !activeKeyRef.current) return;
			const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
			const atBottom = maxScroll - el.scrollTop <= BOTTOM_THRESHOLD_PX;
			const anchor: ConversationScrollAnchor = {
				scrollTop: el.scrollTop,
				atBottom,
			};
			const id = activeKeyRef.current;
			if (queryClient) {
				setCachedScrollAnchor(queryClient, scrollScope, id, anchor);
			} else {
				fallbackAnchorsRef.current.set(id, anchor);
			}
		};

		el.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			el.removeEventListener("scroll", onScroll);
		};
	}, [
		conversationId,
		fallbackAnchorsRef,
		loading,
		queryClient,
		scrollRef,
		scrollScope,
	]);

	useLayoutEffect(() => {
		if (loading) {
			lastRestoredKeyRef.current = null;
			return;
		}
		const el = scrollRef.current;
		if (!el) return;
		if (!conversationId) {
			lastRestoredKeyRef.current = null;
			return;
		}
		const restoreKey = `${scrollScope}:${conversationId}:${itemCount > 0 ? "ready" : "empty"}`;
		if (lastRestoredKeyRef.current === restoreKey) return;
		lastRestoredKeyRef.current = restoreKey;

		if (itemCount === 0) {
			el.scrollTop = 0;
			return;
		}

		const saved = queryClient
			? getCachedScrollAnchor(queryClient, scrollScope, conversationId)
			: (fallbackAnchorsRef.current.get(conversationId) ?? null);

		restoringRef.current = true;
		if (restoreRafRef.current) cancelAnimationFrame(restoreRafRef.current);

		const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
		if (saved && !saved.atBottom) {
			stopScroll();
			el.scrollTop = Math.min(saved.scrollTop, maxScroll);
		} else {
			el.scrollTop = maxScroll;
			void scrollToBottom("instant");
		}

		restoreRafRef.current = requestAnimationFrame(() => {
			restoreRafRef.current = 0;
			restoringRef.current = false;
		});
	}, [
		conversationId,
		fallbackAnchorsRef,
		itemCount,
		loading,
		queryClient,
		scrollRef,
		scrollScope,
		scrollToBottom,
		stopScroll,
	]);

	useEffect(() => {
		return () => {
			if (restoreRafRef.current) cancelAnimationFrame(restoreRafRef.current);
		};
	}, []);

	return null;
}

export type ChatSurfaceProps = {
	variant?: "page" | "widget";
	onClose?: () => void;
	onMaximize?: (activeId: string | null) => void;
};

export function ChatSurface({
	variant = "page",
	onClose,
	onMaximize,
}: ChatSurfaceProps) {
	const queryClient = useContext(QueryClientContext);
	const { data: session, isPending } = useAuthSession();
	const authenticated = !!session?.user;
	const userId = session?.user?.id ?? null;

	// 从搜索预测的「AI 搜索」跳入 `/chat?q=xxx&new=1` 时，不恢复旧会话，直接新开对话并自动发送
	const initialLaunchRef = useRef<{
		prompt: string | null;
		forceNew: boolean;
	} | null>(null);
	if (initialLaunchRef.current === null) {
		if (variant === "page" && typeof window !== "undefined") {
			const sp = new URLSearchParams(window.location.search);
			const prompt = sp.get("q")?.trim() || null;
			const forceNew = Boolean(prompt) || sp.get("new") === "1";
			initialLaunchRef.current = { prompt, forceNew };
		} else {
			initialLaunchRef.current = { prompt: null, forceNew: false };
		}
	}
	const initialLaunch = initialLaunchRef.current;

	const initialHydration = (() => {
		if (!authenticated || isPending || !userId) {
			return {
				conversations: [] as ConversationMeta[],
				activeId: null as string | null,
				items: [] as DisplayItem[],
				history: [] as ChatMessage[],
				questionPairs: [] as Array<[string, string]>,
			};
		}
		const cachedList = getCachedConversations(queryClient, userId);
		if (initialLaunch.forceNew) {
			return {
				conversations: cachedList ?? [],
				activeId: null as string | null,
				items: [] as DisplayItem[],
				history: [] as ChatMessage[],
				questionPairs: [] as Array<[string, string]>,
			};
		}
		const urlId =
			variant === "page" && typeof window !== "undefined"
				? new URLSearchParams(window.location.search).get("c")?.trim() || null
				: null;
		const seedId =
			urlId ?? readActivePrefId(userId) ?? cachedList?.[0]?.id ?? null;
		const cachedConv = seedId
			? getCachedConversation(queryClient, userId, seedId)
			: null;
		return {
			conversations: cachedList ?? [],
			activeId: cachedConv ? seedId : null,
			items: cachedConv ? cachedConv.items : [],
			history: cachedConv ? cachedConv.history : [],
			questionPairs: cachedConv ? cachedConv.questionByAssistant : [],
		};
	})();

	const [conversations, setConversations] = useState<ConversationMeta[]>(
		() => initialHydration.conversations,
	);
	const [activeId, setActiveIdState] = useState<string | null>(
		() => initialHydration.activeId,
	);
	const [items, setItems] = useState<DisplayItem[]>(
		() => initialHydration.items,
	);
	const [history, setHistory] = useState<ChatMessage[]>(
		() => initialHydration.history,
	);
	const [input, setInput] = useState("");
	const [pendingAutoPrompt, setPendingAutoPrompt] = useState<string | null>(
		() => initialLaunch.prompt,
	);
	const autoPromptConsumedRef = useRef(false);
	const launchNewConsumedRef = useRef(false);
	const [isGenerating, setIsGenerating] = useState(false);
	const [cooldown, setCooldown] = useState(0);
	const [banner, setBanner] = useState<string | null>(null);
	const [bannerLink, setBannerLink] = useState(false);
	const [guestQuota, setGuestQuota] = useState<GuestQuotaInfo | null>(null);
	const [guestLimitReached, setGuestLimitReached] = useState(false);
	const [guestDisabled, setGuestDisabled] = useState(false);
	const [listLoading, setListLoading] = useState(false);
	const [listError, setListError] = useState(false);
	const [conversationLoading, setConversationLoading] = useState(false);
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [renameTarget, setRenameTarget] = useState<ConversationMeta | null>(
		null,
	);
	const [deleteTarget, setDeleteTarget] = useState<ConversationMeta | null>(
		null,
	);
	const [streamConfirm, setStreamConfirm] = useState<
		{ type: "switch"; id: string } | { type: "new" } | null
	>(null);

	const activeIdRef = useRef<string | null>(initialHydration.activeId);
	const itemsConvIdRef = useRef<string | null>(initialHydration.activeId);
	const conversationsRef = useRef<ConversationMeta[]>(
		initialHydration.conversations,
	);
	const fallbackScrollAnchorsRef = useRef(
		new Map<string, ConversationScrollAnchor>(),
	);
	const openRequestSeqRef = useRef(0);
	const prevUserIdRef = useRef<string | null>(userId);
	const authenticatedRef = useRef(authenticated);
	const isGeneratingRef = useRef(false);
	const guestStateRef = useRef<GuestStoreState>(emptyGuestState());
	const toastShownRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const pendingHistoryRef = useRef<ChatMessage[]>([]);
	const lastQuestionRef = useRef("");
	const questionByAssistantRef = useRef(
		new Map<string, string>(initialHydration.questionPairs),
	);
	const deltaBufferRef = useRef("");
	const deltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeAssistantRef = useRef<string | null>(null);
	const streamTextRef = useRef("");
	const streamSourcesRef = useRef<ChatSourceItem[]>([]);
	const streamStepsRef = useRef<ChatToolStep[]>([]);
	const streamTagRankingRef = useRef<ChatTagRankingWidget | null>(null);
	const streamDownloadsRef = useRef<ChatDownloadWidget | null>(null);
	const streamConvIdRef = useRef<string | null>(null);
	const pendingStorageRefreshRef = useRef(false);
	const initialConversationIdRef = useRef<string | null | undefined>(undefined);

	const resolveInitialConversationId = useCallback((): string | null => {
		if (initialConversationIdRef.current !== undefined) {
			return initialConversationIdRef.current;
		}
		let id: string | null = null;
		if (variant === "page" && typeof window !== "undefined") {
			const raw = new URLSearchParams(window.location.search).get("c");
			id = raw?.trim() ? raw.trim() : null;
		}
		initialConversationIdRef.current = id;
		return id;
	}, [variant]);

	const syncConversationUrlParam = useCallback(
		(id: string | null) => {
			if (variant !== "page" || typeof window === "undefined") return;
			try {
				const url = new URL(window.location.href);
				const trimmed = id?.trim() ? id.trim() : null;
				if (trimmed) {
					url.searchParams.set("c", trimmed);
				} else {
					url.searchParams.delete("c");
				}
				const nextRelative = `${url.pathname}${url.search}${url.hash}`;
				const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
				if (nextRelative !== currentRelative) {
					window.history.replaceState(window.history.state, "", nextRelative);
				}
			} catch {
				/* ignore */
			}
		},
		[variant],
	);

	const setActiveId = useCallback(
		(id: string | null, opts?: { syncUrl?: boolean }) => {
			activeIdRef.current = id;
			setActiveIdState(id);
			if (opts?.syncUrl !== false) {
				syncConversationUrlParam(id);
			}
		},
		[syncConversationUrlParam],
	);

	const handleDegraded = useCallback(() => {
		if (!toastShownRef.current) {
			toastShownRef.current = true;
			toast("当前浏览器存不住本地会话，刷新后聊天记录会不见的喵～");
		}
	}, []);

	const metaOf = (conversationsList: GuestConversation[]): ConversationMeta[] =>
		sortConversations(conversationsList).map((c) => ({
			id: c.id,
			title: c.title,
			createdAt: c.createdAt,
			updatedAt: c.updatedAt,
		}));

	const commitGuest = useCallback(
		(next: GuestStoreState, opts?: { authoritative?: boolean }) => {
			let merged = next;
			if (!opts?.authoritative) {
				try {
					const latest = readGuestState().state;
					const byId = new Map(
						latest.conversations.map((c) => [c.id, c] as const),
					);
					for (const conv of next.conversations) {
						const existing = byId.get(conv.id);
						if (!existing) {
							byId.set(conv.id, conv);
							continue;
						}
						const existingTs = Date.parse(existing.updatedAt);
						const nextTs = Date.parse(conv.updatedAt);
						if (Number.isFinite(existingTs) && existingTs > nextTs) {
							byId.set(conv.id, existing);
						} else {
							byId.set(conv.id, conv);
						}
					}
					const activeCandidate = activeIdRef.current ?? next.activeId;
					merged = {
						version: 1,
						activeId:
							activeCandidate && byId.has(activeCandidate)
								? activeCandidate
								: next.activeId,
						conversations: sortConversations(Array.from(byId.values())),
					};
				} catch {
					merged = next;
				}
			}
			guestStateRef.current = merged;
			const ok = writeGuestState(merged);
			if (!ok) handleDegraded();
			setConversations(metaOf(merged.conversations));
			setActiveId(merged.activeId);
		},
		[handleDegraded, setActiveId],
	);

	const loadGuestConversationIntoView = (id: string) => {
		const conv = guestStateRef.current.conversations.find((c) => c.id === id);
		if (!conv) {
			setItems([]);
			setHistory([]);
			return;
		}
		questionByAssistantRef.current = new Map();
		let lastUser = "";
		for (const msg of sortMessages(conv.messages)) {
			if (msg.role === "user") lastUser = msg.content;
			if (msg.role === "assistant" && lastUser) {
				questionByAssistantRef.current.set(msg.id, lastUser);
			}
		}
		setItems(messagesToDisplay(conv.messages));
		setHistory(toWhiteListHistory(conv.messages));
	};

	const appendGuestTurn = useCallback(
		(
			convId: string,
			question: string,
			assistant: {
				content: string;
				sources: ChatSourceItem[] | null;
				steps?: ChatToolStep[] | null;
				tagRanking?: ChatTagRankingWidget | null;
				downloads?: ChatDownloadWidget | null;
				finishReason: string;
			} | null,
		) => {
			const state = guestStateRef.current;
			const conv = state.conversations.find((c) => c.id === convId);
			if (!conv) return;
			const existing = sortMessages(conv.messages);
			const last = existing[existing.length - 1];
			const nextMessages = [...existing];
			let seq = nextSeq(existing);
			if (!(last && last.role === "user" && last.content === question)) {
				nextMessages.push({
					id: newId(),
					seq: seq++,
					role: "user",
					content: question,
					createdAt: new Date().toISOString(),
				});
			}
			if (
				assistant &&
				(assistant.content.trim() !== "" ||
					(assistant.sources && assistant.sources.length > 0) ||
					!!assistant.tagRanking ||
					!!assistant.downloads)
			) {
				nextMessages.push({
					id: newId(),
					seq: seq++,
					role: "assistant",
					content: assistant.content,
					createdAt: new Date().toISOString(),
					finishReason: assistant.finishReason,
					sources:
						assistant.sources && assistant.sources.length > 0
							? assistant.sources
							: null,
					steps:
						assistant.steps && assistant.steps.length > 0
							? assistant.steps
							: null,
					tagRanking: assistant.tagRanking ?? null,
					downloads: assistant.downloads ?? null,
				});
			}
			const updated: GuestConversation = {
				...conv,
				updatedAt: new Date().toISOString(),
				messages: nextMessages,
			};
			const nextState: GuestStoreState = {
				...state,
				conversations: sortConversations(
					state.conversations.map((c) => (c.id === convId ? updated : c)),
				),
			};
			commitGuest(nextState);
		},
		[commitGuest],
	);

	const updateAssistant = useCallback(
		(
			id: string,
			updater: (item: AssistantDisplayItem) => AssistantDisplayItem,
		) => {
			setItems((prev) =>
				prev.map((item) =>
					item.id === id && item.role === "assistant" ? updater(item) : item,
				),
			);
		},
		[],
	);

	const flushDelta = useCallback(
		(assistantId: string) => {
			if (deltaTimerRef.current) {
				clearTimeout(deltaTimerRef.current);
				deltaTimerRef.current = null;
			}
			const text = deltaBufferRef.current;
			deltaBufferRef.current = "";
			if (!text) return;
			updateAssistant(assistantId, (item) => ({
				...item,
				text: item.text + text,
			}));
		},
		[updateAssistant],
	);

	const removeAssistant = useCallback((assistantId: string) => {
		setItems((prev) => prev.filter((item) => item.id !== assistantId));
	}, []);

	const updateUserConversations = useCallback(
		(
			updater:
				| ConversationMeta[]
				| ((prev: ConversationMeta[]) => ConversationMeta[]),
		) => {
			setConversations((prev) => {
				const next = typeof updater === "function" ? updater(prev) : updater;
				conversationsRef.current = next;
				setCachedConversations(queryClient, userId, next);
				return next;
			});
		},
		[queryClient, userId],
	);

	const refreshUserList = useCallback(
		async (opts?: {
			silent?: boolean;
			force?: boolean;
		}): Promise<ConversationMeta[]> => {
			const hasExisting = conversationsRef.current.length > 0;
			if (!opts?.silent && !hasExisting) {
				setListLoading(true);
			}
			setListError(false);
			try {
				const fetchList = async (): Promise<ConversationMeta[]> => {
					const res = (await chatListConversations({
						data: { limit: 50 },
					})) as unknown as { items?: ConversationMeta[] } | null;
					return sortConversations(res?.items ?? []);
				};
				const sorted =
					queryClient && userId
						? await queryClient.fetchQuery({
								queryKey: chatQueryKeys.conversations(userId),
								queryFn: fetchList,
								staleTime: opts?.force ? 0 : CHAT_LIST_STALE_TIME,
								gcTime: CHAT_CACHE_GC_TIME,
							})
						: await fetchList();
				conversationsRef.current = sorted;
				setConversations(sorted);
				return sorted;
			} catch {
				if (!hasExisting) {
					setListError(true);
				}
				return conversationsRef.current;
			} finally {
				setListLoading(false);
			}
		},
		[queryClient, userId],
	);

	const openConversation = useCallback(
		async (
			id: string,
			opts?: { ignoreNotFound?: boolean; force?: boolean },
		): Promise<boolean> => {
			setSidebarOpen(false);
			if (!authenticatedRef.current) {
				const state = guestStateRef.current;
				if (!state.conversations.some((c) => c.id === id)) return false;
				setActiveId(id);
				guestStateRef.current = { ...state, activeId: id };
				writeGuestState(guestStateRef.current);
				loadGuestConversationIntoView(id);
				return true;
			}
			const reqSeq = ++openRequestSeqRef.current;
			setActiveId(id);

			const cached = getCachedConversation(queryClient, userId, id);
			const listMeta = conversationsRef.current.find((c) => c.id === id);
			const metaNewer =
				!!listMeta?.updatedAt &&
				!!cached?.conversation?.updatedAt &&
				listMeta.updatedAt !== cached.conversation.updatedAt;

			if (cached) {
				itemsConvIdRef.current = id;
				questionByAssistantRef.current = new Map(cached.questionByAssistant);
				setItems(cached.items);
				setHistory(cached.history);
				setConversationLoading(false);
				try {
					window.localStorage.setItem(
						ACTIVE_PREF_KEY,
						JSON.stringify({ userId, conversationId: id }),
					);
				} catch {
					/* ignore */
				}
			} else {
				itemsConvIdRef.current = null;
				setConversationLoading(true);
			}

			try {
				const fetchConv = async (): Promise<CachedConversationData> => {
					const res = (await chatGetConversation({
						data: { id },
					})) as unknown as {
						conversation?: ConversationMeta;
						messages?: unknown[];
					} | null;
					return buildCachedConversationData(res);
				};
				const data =
					queryClient && userId
						? await queryClient.fetchQuery({
								queryKey: chatQueryKeys.conversation(userId, id),
								queryFn: fetchConv,
								staleTime:
									opts?.force || metaNewer ? 0 : CHAT_CONVERSATION_STALE_TIME,
								gcTime: CHAT_CACHE_GC_TIME,
							})
						: await fetchConv();
				const meta = data.conversation;
				if (meta) {
					updateUserConversations((prev) =>
						sortConversations([meta, ...prev.filter((c) => c.id !== meta.id)]),
					);
				}
				if (
					openRequestSeqRef.current !== reqSeq ||
					activeIdRef.current !== id ||
					isGeneratingRef.current
				) {
					return true;
				}
				itemsConvIdRef.current = id;
				questionByAssistantRef.current = new Map(data.questionByAssistant);
				setItems(data.items);
				setHistory(data.history);
				try {
					window.localStorage.setItem(
						ACTIVE_PREF_KEY,
						JSON.stringify({ userId, conversationId: id }),
					);
				} catch {
					/* ignore */
				}
				return true;
			} catch (error) {
				if (isNotFoundError(error)) {
					removeCachedConversation(queryClient, userId, id);
					if (
						openRequestSeqRef.current !== reqSeq ||
						activeIdRef.current !== id
					) {
						return false;
					}
					itemsConvIdRef.current = null;
					if (opts?.ignoreNotFound) {
						setActiveId(null);
						return false;
					}
					setActiveId(null);
					setItems([]);
					setHistory([]);
					try {
						window.localStorage.removeItem(ACTIVE_PREF_KEY);
					} catch {
						/* ignore */
					}
				} else if (!cached && openRequestSeqRef.current === reqSeq) {
					setBanner("呜呜，会话加载失败了，再试一次吧喵～");
				}
				return false;
			} finally {
				if (openRequestSeqRef.current === reqSeq) {
					setConversationLoading(false);
				}
			}
		},
		[queryClient, setActiveId, updateUserConversations, userId],
	);

	const fetchQuota = useCallback(async () => {
		try {
			const res = await fetch("/api/chat/quota", {
				credentials: "same-origin",
			});
			if (res.status === 401) {
				setGuestDisabled(true);
				return;
			}
			if (!res.ok) return;
			const data = (await res.json()) as {
				limit?: number;
				used?: number;
				remaining?: number | null;
				unlimited?: boolean;
			};
			if (data.unlimited) return;
			if (
				typeof data.limit === "number" &&
				typeof data.used === "number" &&
				typeof data.remaining === "number"
			) {
				setGuestQuota({
					limit: data.limit,
					used: data.used,
					remaining: data.remaining,
				});
				if (data.remaining <= 0) setGuestLimitReached(true);
			}
		} catch {
			/* ignore */
		}
	}, []);

	useEffect(() => {
		if (isPending) return;
		if (prevUserIdRef.current && prevUserIdRef.current !== userId) {
			clearUserChatQueries(queryClient, prevUserIdRef.current);
		}
		prevUserIdRef.current = userId;
		authenticatedRef.current = authenticated;
		setBanner(null);
		setBannerLink(false);
		setGuestLimitReached(false);
		setGuestDisabled(false);

		const shouldForceNew =
			initialLaunch.forceNew && !launchNewConsumedRef.current;
		if (shouldForceNew) {
			launchNewConsumedRef.current = true;
			if (variant === "page" && typeof window !== "undefined") {
				try {
					const url = new URL(window.location.href);
					url.searchParams.delete("q");
					url.searchParams.delete("new");
					url.searchParams.delete("c");
					const nextRelative = `${url.pathname}${url.search}${url.hash}`;
					const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
					if (nextRelative !== currentRelative) {
						window.history.replaceState(window.history.state, "", nextRelative);
					}
				} catch {
					/* ignore */
				}
			}
		}

		if (authenticated) {
			setGuestQuota(null);
			const cachedList = getCachedConversations(queryClient, userId);
			if (shouldForceNew) {
				if (cachedList) {
					conversationsRef.current = cachedList;
					setConversations(cachedList);
				}
				itemsConvIdRef.current = null;
				setItems([]);
				setHistory([]);
				questionByAssistantRef.current = new Map();
				setActiveId(null, { syncUrl: false });
				void refreshUserList({ silent: !!cachedList });
				return;
			}
			const initialId = resolveInitialConversationId();
			const prefId = readActivePrefId(userId);
			const seedId = initialId ?? prefId ?? cachedList?.[0]?.id ?? null;
			const cachedConv = seedId
				? getCachedConversation(queryClient, userId, seedId)
				: null;

			if (cachedList) {
				conversationsRef.current = cachedList;
				setConversations(cachedList);
			}
			if (cachedConv && seedId) {
				itemsConvIdRef.current = seedId;
				questionByAssistantRef.current = new Map(
					cachedConv.questionByAssistant,
				);
				setItems(cachedConv.items);
				setHistory(cachedConv.history);
				setActiveId(seedId, { syncUrl: false });
			} else {
				itemsConvIdRef.current = null;
				setItems([]);
				setHistory([]);
				questionByAssistantRef.current = new Map();
				setActiveId(null, { syncUrl: false });
			}

			void (async () => {
				const sorted = await refreshUserList({ silent: !!cachedList });
				if (initialId) {
					const opened = await openConversation(initialId, {
						ignoreNotFound: true,
					});
					if (opened) return;
				}
				const target =
					prefId && sorted.some((c) => c.id === prefId)
						? prefId
						: (sorted[0]?.id ?? null);
				if (target) {
					await openConversation(target);
				} else {
					syncConversationUrlParam(null);
				}
			})();
		} else {
			itemsConvIdRef.current = null;
			setItems([]);
			setHistory([]);
			questionByAssistantRef.current = new Map();
			const usable = localStorageUsable();
			const { state, degraded } = readGuestState();
			if (!usable || degraded) handleDegraded();
			guestStateRef.current = state;
			const sorted = metaOf(state.conversations);
			conversationsRef.current = sorted;
			setConversations(sorted);
			if (shouldForceNew) {
				setActiveId(null, { syncUrl: false });
				void fetchQuota();
				return;
			}
			const initialId = resolveInitialConversationId();
			const active =
				initialId && state.conversations.some((c) => c.id === initialId)
					? initialId
					: state.activeId &&
							state.conversations.some((c) => c.id === state.activeId)
						? state.activeId
						: (sorted[0]?.id ?? null);
			if (active) {
				guestStateRef.current = { ...state, activeId: active };
				setActiveId(active);
				loadGuestConversationIntoView(active);
			} else {
				setActiveId(null);
			}
			void fetchQuota();
		}
	}, [
		isPending,
		authenticated,
		userId,
		queryClient,
		refreshUserList,
		openConversation,
		resolveInitialConversationId,
		fetchQuota,
		handleDegraded,
		setActiveId,
		syncConversationUrlParam,
	]);

	useEffect(() => {
		if (
			!authenticated ||
			!userId ||
			!activeId ||
			isGenerating ||
			conversationLoading ||
			itemsConvIdRef.current !== activeId
		) {
			return;
		}
		const existingCached = getCachedConversation(queryClient, userId, activeId);
		const activeMeta = conversationsRef.current.find((c) => c.id === activeId);
		setCachedConversation(queryClient, userId, activeId, {
			// 保留缓存里已有的 conversation 元数据，避免列表先于消息体更新时把旧消息误标成最新 updatedAt
			conversation: existingCached?.conversation ?? activeMeta,
			items,
			history,
			questionByAssistant: Array.from(questionByAssistantRef.current.entries()),
		});
	}, [
		authenticated,
		userId,
		activeId,
		items,
		history,
		isGenerating,
		conversationLoading,
		queryClient,
	]);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = setInterval(() => {
			setCooldown((prev) => Math.max(0, prev - 1));
		}, 1000);
		return () => clearInterval(timer);
	}, [cooldown]);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			if (deltaTimerRef.current) clearTimeout(deltaTimerRef.current);
		};
	}, []);

	const reloadGuestFromStorage = useCallback(() => {
		const { state } = readGuestState();
		guestStateRef.current = state;
		setConversations(metaOf(state.conversations));
		if (state.activeId) {
			setActiveId(state.activeId);
			loadGuestConversationIntoView(state.activeId);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [setActiveId]);

	useEffect(() => {
		const onStorage = (event: StorageEvent) => {
			if (event.key !== GUEST_STORAGE_KEY) return;
			if (authenticatedRef.current) return;
			if (isGeneratingRef.current) {
				pendingStorageRefreshRef.current = true;
				return;
			}
			reloadGuestFromStorage();
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, [reloadGuestFromStorage]);

	const send = useCallback(
		async (rawQuestion: string, opts?: { retry?: boolean }) => {
			const question = rawQuestion.trim();
			if (!question || isGeneratingRef.current || cooldown > 0) return;
			if (conversationLoading) return;
			if (!authenticatedRef.current && (guestDisabled || guestLimitReached)) {
				return;
			}

			let convId = activeIdRef.current;
			if (!convId && opts?.retry) return;

			const isNewConversation = !convId;
			const now = new Date().toISOString();
			const optimisticTitle = titleFromQuestion(question);
			if (isNewConversation) {
				convId = newId();
				// 乐观更新：先在本地会话列表与当前窗口立即建好会话，不等网络返回
				openRequestSeqRef.current += 1;
				itemsConvIdRef.current = convId;
				setActiveId(convId);
				if (authenticatedRef.current) {
					updateUserConversations((prev) =>
						sortConversations([
							{
								id: convId!,
								title: optimisticTitle,
								createdAt: now,
								updatedAt: now,
							},
							...prev.filter((c) => c.id !== convId),
						]),
					);
				} else {
					const created: GuestConversation = {
						id: convId,
						title: optimisticTitle,
						createdAt: now,
						updatedAt: now,
						messages: [],
					};
					const state = guestStateRef.current;
					commitGuest({
						...state,
						activeId: created.id,
						conversations: sortConversations([created, ...state.conversations]),
					});
				}
			}

			const userMsgId = newId();
			const assistantId = newId();
			questionByAssistantRef.current.set(assistantId, question);
			setInput("");
			setItems((prev) => [
				...prev,
				...(opts?.retry
					? []
					: [{ id: userMsgId, role: "user" as const, content: question }]),
				{
					id: assistantId,
					role: "assistant",
					status: "submitting",
					text: "",
					statusLines: [],
					sources: [],
					tagRanking: null,
					downloads: null,
				},
			]);
			const nextHistory: ChatMessage[] =
				opts?.retry && pendingHistoryRef.current.length > 0
					? pendingHistoryRef.current
					: [...history, { role: "user", content: question }];
			pendingHistoryRef.current = nextHistory;
			lastQuestionRef.current = question;
			activeAssistantRef.current = assistantId;
			deltaBufferRef.current = "";
			streamTextRef.current = "";
			streamSourcesRef.current = [];
			streamStepsRef.current = [];
			streamTagRankingRef.current = null;
			streamDownloadsRef.current = null;
			streamConvIdRef.current = convId;
			setBanner(null);
			setBannerLink(false);
			setIsGenerating(true);
			isGeneratingRef.current = true;

			const controller = new AbortController();
			abortRef.current = controller;

			// 仅在用户真正发送请求时才去服务端持久化创建会话（乐观更新失败时回滚）
			if (isNewConversation && authenticatedRef.current) {
				try {
					const created = (await chatCreateConversation({
						data: { id: convId!, title: optimisticTitle },
					})) as unknown as ConversationMeta | null;
					if (!created) throw new Error("create failed");
					const finalId = created.id || convId!;
					if (finalId !== convId) {
						const oldId = convId;
						convId = finalId;
						streamConvIdRef.current = finalId;
						itemsConvIdRef.current = finalId;
						removeCachedConversation(queryClient, userId, oldId);
						setActiveId(finalId);
						updateUserConversations((prev) =>
							sortConversations(
								prev.map((c) =>
									c.id === oldId
										? {
												id: finalId,
												title: created.title || optimisticTitle,
												createdAt: created.createdAt || now,
												updatedAt: created.updatedAt || now,
											}
										: c,
								),
							),
						);
					}
					try {
						window.localStorage.setItem(
							ACTIVE_PREF_KEY,
							JSON.stringify({ userId, conversationId: convId }),
						);
					} catch {
						/* ignore */
					}
				} catch {
					const failedId = convId;
					itemsConvIdRef.current = null;
					removeCachedConversation(queryClient, userId, failedId);
					updateUserConversations((prev) =>
						prev.filter((c) => c.id !== failedId),
					);
					setActiveId(null);
					setItems((prev) =>
						prev.filter((i) => i.id !== userMsgId && i.id !== assistantId),
					);
					setInput(question);
					setBanner("呜呜，新对话没建起来，再试一次吧喵～");
					if (abortRef.current === controller) abortRef.current = null;
					setIsGenerating(false);
					isGeneratingRef.current = false;
					return;
				}
			}

			const applyEvent = (event: ChatEvent): boolean => {
				switch (event.type) {
					case "status": {
						const step: ChatToolStep = {
							id: event.stepId,
							label: event.label,
							query: event.query,
							index: event.index,
						};
						streamStepsRef.current = [...streamStepsRef.current, step];
						updateAssistant(assistantId, (item) => ({
							...item,
							status: "searching",
							statusLines: [...item.statusLines, step],
						}));
						return false;
					}
					case "sources":
						streamSourcesRef.current = mergeSources(
							streamSourcesRef.current,
							event.items,
						);
						updateAssistant(assistantId, (item) => ({
							...item,
							sources: mergeSources(item.sources, event.items),
						}));
						return false;
					case "widget":
						if (event.widget.kind === "game_downloads") {
							streamDownloadsRef.current = event.widget;
							updateAssistant(assistantId, (item) => ({
								...item,
								downloads: event.widget as ChatDownloadWidget,
							}));
						} else {
							streamTagRankingRef.current = event.widget;
							updateAssistant(assistantId, (item) => ({
								...item,
								tagRanking: event.widget as ChatTagRankingWidget,
							}));
						}
						return false;
					case "delta":
						deltaBufferRef.current += event.text;
						streamTextRef.current += event.text;
						if (!deltaTimerRef.current) {
							deltaTimerRef.current = setTimeout(() => {
								deltaTimerRef.current = null;
								flushDelta(assistantId);
							}, 40);
						}
						updateAssistant(assistantId, (item) =>
							item.status === "streaming"
								? item
								: { ...item, status: "streaming" },
						);
						return false;
					case "done": {
						flushDelta(assistantId);
						setHistory(event.nextHistory);
						if (event.steps && event.steps.length > 0) {
							streamStepsRef.current = event.steps;
						}
						updateAssistant(assistantId, (item) => {
							const empty =
								item.text.trim() === "" &&
								item.sources.length === 0 &&
								!item.tagRanking &&
								!item.downloads;
							return {
								...item,
								status: empty ? "no_results" : "done",
								statusLines:
									event.steps && event.steps.length > 0
										? event.steps
										: item.statusLines,
							};
						});
						if (event.guestQuota) {
							setGuestQuota(event.guestQuota);
							if (event.guestQuota.remaining <= 0) {
								setGuestLimitReached(true);
							}
						}
						if (!authenticatedRef.current) {
							appendGuestTurn(convId!, question, {
								content: streamTextRef.current,
								sources: streamSourcesRef.current,
								steps: streamStepsRef.current,
								tagRanking: streamTagRankingRef.current,
								downloads: streamDownloadsRef.current,
								finishReason: event.reason,
							});
						} else {
							void refreshUserList({ silent: true, force: true });
						}
						return true;
					}
					case "error": {
						flushDelta(assistantId);
						updateAssistant(assistantId, (item) => ({
							...item,
							status: "error",
							error: {
								code: event.code,
								message: event.message,
								retryable: event.retryable,
								requestId: event.requestId,
							},
						}));
						if (!authenticatedRef.current) {
							appendGuestTurn(convId!, question, null);
						}
						return true;
					}
				}
			};

			const handleNonOk = async (res: Response) => {
				let payload: {
					code?: string;
					message?: string;
					requestId?: string;
					limit?: number;
					used?: number;
				} = {};
				try {
					payload = (await res.json()) as typeof payload;
				} catch {
					/* ignore */
				}
				const code = payload.code ?? "internal_error";
				const message = payload.message ?? "出了点问题，请稍后再试";
				const retryAfterHeader = Number(res.headers.get("retry-after"));

				if (res.status === 401 || code === "unauthenticated") {
					if (authenticatedRef.current) {
						setInput(question);
						redirectToLogin();
						return;
					}
					setGuestDisabled(true);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "guest_limit_reached") {
					const limit = payload.limit ?? guestQuota?.limit ?? 20;
					const used = payload.used ?? limit;
					setGuestQuota({ limit, used, remaining: 0 });
					setGuestLimitReached(true);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "guest_quota_unavailable") {
					setBanner(
						message || "喵呜…游客通道暂时打盹了，登录后就能继续问喵喵哦～",
					);
					setBannerLink(true);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "user_daily_limit_reached") {
					setBanner(
						message ||
							"唔…喵～，今天的次数已经榨不出来了喵～，明天再来找喵喵吧",
					);
					setBannerLink(false);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					questionByAssistantRef.current.delete(assistantId);
					return;
				}
				if (
					code === "guest_ip_rate_limited" ||
					code === "user_rate_limited" ||
					(res.status === 429 && !authenticatedRef.current)
				) {
					const seconds =
						Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
							? retryAfterHeader
							: Number(message.match(/\d+/)?.[0] ?? 10);
					setCooldown(seconds);
					setBanner(message);
					setBannerLink(code === "guest_ip_rate_limited" && seconds > 60);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					questionByAssistantRef.current.delete(assistantId);
					return;
				}
				if (res.status === 409 || code === "busy") {
					setBanner("唔…上一个回答喵喵还在努力写呢，等一下下喵～");
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "conversation_not_found") {
					removeCachedConversation(queryClient, userId, convId);
					itemsConvIdRef.current = null;
					setBanner("找不到这个会话了喵，已经帮你回到新对话啦～");
					setActiveId(null);
					setItems([]);
					setHistory([]);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "context_too_long") {
					setHistory([]);
					const error: ChatErrorInfo = {
						code,
						message: "这轮聊得太长啦，喵喵小脑袋装不下，再试一次吧喵～",
						retryable: true,
						requestId: payload.requestId,
					};
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error,
					}));
					setInput(question);
					return;
				}
				const retryable = code !== "chat_disabled";
				const error: ChatErrorInfo = {
					code,
					message,
					retryable,
					requestId: payload.requestId,
				};
				updateAssistant(assistantId, (item) => ({
					...item,
					status: "error",
					error,
				}));
			};

			try {
				const res = await fetch("/api/chat/stream", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						conversationId: convId,
						history: nextHistory,
					}),
					signal: controller.signal,
				});

				if (!res.ok) {
					await handleNonOk(res);
					return;
				}
				if (!res.body) {
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error: {
							code: "upstream_unavailable",
							message: "呜呜，回答说到一半断掉了，再试一次吧喵～",
							retryable: true,
						},
					}));
					return;
				}

				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let finished = false;
				while (!finished) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					let nl = buffer.indexOf("\n");
					while (nl >= 0) {
						const rawLine = buffer.slice(0, nl).replace(/\r$/, "");
						buffer = buffer.slice(nl + 1);
						if (rawLine.startsWith("data:")) {
							const data = rawLine.slice(5).trim();
							if (data && data !== "[DONE]") {
								try {
									const event = JSON.parse(data) as ChatEvent;
									if (applyEvent(event)) {
										finished = true;
										break;
									}
								} catch {
									/* ignore */
								}
							}
						}
						nl = buffer.indexOf("\n");
					}
				}
				if (finished) {
					await reader.cancel().catch(() => {});
				} else if (!controller.signal.aborted) {
					flushDelta(assistantId);
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error: {
							code: "upstream_unavailable",
							message: "呜呜，回答说到一半断掉了，再试一次吧喵～",
							retryable: true,
						},
					}));
				}
			} catch (error) {
				if (error instanceof DOMException && error.name === "AbortError") {
					return;
				}
				flushDelta(assistantId);
				updateAssistant(assistantId, (item) => ({
					...item,
					status: "error",
					error: {
						code: "network_error",
						message: "网络好像不太好喵，检查一下连接再试试吧～",
						retryable: true,
					},
				}));
			} finally {
				if (abortRef.current === controller) abortRef.current = null;
				setIsGenerating(false);
				isGeneratingRef.current = false;
				if (pendingStorageRefreshRef.current && !authenticatedRef.current) {
					pendingStorageRefreshRef.current = false;
					reloadGuestFromStorage();
				}
			}
		},
		[
			appendGuestTurn,
			reloadGuestFromStorage,
			commitGuest,
			conversationLoading,
			cooldown,
			flushDelta,
			guestDisabled,
			guestLimitReached,
			guestQuota,
			history,
			queryClient,
			refreshUserList,
			removeAssistant,
			setActiveId,
			updateAssistant,
			updateUserConversations,
			userId,
		],
	);

	// `/chat?q=xxx&new=1` 跳入后在初始化完成时自动新开对话并发送
	useEffect(() => {
		if (isPending || !pendingAutoPrompt || autoPromptConsumedRef.current) {
			return;
		}
		autoPromptConsumedRef.current = true;
		const promptToSend = pendingAutoPrompt;
		setPendingAutoPrompt(null);
		void send(promptToSend);
	}, [isPending, pendingAutoPrompt, send]);

	const stop = useCallback(() => {
		const assistantId = activeAssistantRef.current;
		const controller = abortRef.current;
		if (!controller || !assistantId) return;
		controller.abort();
		if (deltaTimerRef.current) {
			clearTimeout(deltaTimerRef.current);
			deltaTimerRef.current = null;
		}
		const pending = deltaBufferRef.current;
		deltaBufferRef.current = "";
		updateAssistant(assistantId, (item) => {
			const text = item.text + pending;
			return { ...item, text, status: "stopped" };
		});
		const text = streamTextRef.current;
		if (text.trim() !== "") {
			setHistory([
				...pendingHistoryRef.current,
				{ role: "assistant", content: text },
			]);
		}
		if (!authenticatedRef.current) {
			const convId = streamConvIdRef.current;
			if (convId) {
				appendGuestTurn(
					convId,
					lastQuestionRef.current,
					text.trim() !== "" ||
						streamSourcesRef.current.length > 0 ||
						streamTagRankingRef.current !== null ||
						streamDownloadsRef.current !== null
						? {
								content: text,
								sources: streamSourcesRef.current,
								steps: streamStepsRef.current,
								tagRanking: streamTagRankingRef.current,
								downloads: streamDownloadsRef.current,
								finishReason: "aborted",
							}
						: null,
				);
			}
		} else {
			void refreshUserList({ silent: true, force: true });
		}
		abortRef.current = null;
		activeAssistantRef.current = null;
		setIsGenerating(false);
		isGeneratingRef.current = false;
		if (pendingStorageRefreshRef.current && !authenticatedRef.current) {
			pendingStorageRefreshRef.current = false;
			reloadGuestFromStorage();
		}
	}, [
		appendGuestTurn,
		refreshUserList,
		reloadGuestFromStorage,
		updateAssistant,
	]);

	const retry = useCallback(
		(assistantId: string) => {
			if (isGeneratingRef.current) return;
			const question =
				questionByAssistantRef.current.get(assistantId) ??
				lastQuestionRef.current;
			if (!question) return;
			removeAssistant(assistantId);
			void send(question, { retry: true });
		},
		[removeAssistant, send],
	);

	const switchTo = useCallback(
		(id: string) => {
			setSidebarOpen(false);
			if (id === activeIdRef.current) return;
			if (isGeneratingRef.current) {
				setStreamConfirm({ type: "switch", id });
				return;
			}
			void openConversation(id);
		},
		[openConversation],
	);

	/**
	 * 点击「新对话」：立即在本地打开空白新对话窗口（零网络请求、不在服务端创建空会话）；
	 * 只有在用户输入消息并点击发送时，才在 send() 内进行乐观更新与服务端创建保存。
	 */
	const startNew = useCallback(() => {
		setSidebarOpen(false);
		if (isGeneratingRef.current) {
			setStreamConfirm({ type: "new" });
			return;
		}
		openRequestSeqRef.current += 1;
		itemsConvIdRef.current = null;
		setActiveId(null);
		setItems([]);
		setHistory([]);
		setBanner(null);
		setBannerLink(false);
		questionByAssistantRef.current = new Map();
		if (!authenticatedRef.current) {
			const state = guestStateRef.current;
			guestStateRef.current = { ...state, activeId: null };
			writeGuestState(guestStateRef.current);
		} else {
			try {
				window.localStorage.removeItem(ACTIVE_PREF_KEY);
			} catch {
				/* ignore */
			}
		}
	}, [setActiveId]);

	const handleRename = useCallback(
		async (title: string) => {
			const conv = renameTarget;
			if (!conv) return;
			setRenameTarget(null);
			if (authenticatedRef.current) {
				const previousList = conversations;
				const optimisticUpdatedAt = new Date().toISOString();
				updateUserConversations((prev) =>
					sortConversations(
						prev.map((c) =>
							c.id === conv.id
								? { ...c, title, updatedAt: optimisticUpdatedAt }
								: c,
						),
					),
				);
				try {
					const updated = (await chatRenameConversation({
						data: { id: conv.id, title },
					})) as unknown as ConversationMeta | null;
					if (updated) {
						const nextMeta: ConversationMeta = {
							...conv,
							title: updated.title,
							updatedAt: updated.updatedAt ?? conv.updatedAt,
						};
						updateUserConversations((prev) =>
							sortConversations(
								prev.map((c) => (c.id === conv.id ? nextMeta : c)),
							),
						);
						const cached = getCachedConversation(queryClient, userId, conv.id);
						if (cached) {
							setCachedConversation(queryClient, userId, conv.id, {
								...cached,
								conversation: nextMeta,
							});
						}
					}
				} catch {
					updateUserConversations(previousList);
					setBanner("重命名失败了喵，再试一次吧～");
				}
			} else {
				const state = guestStateRef.current;
				const updatedAt = new Date().toISOString();
				commitGuest({
					...state,
					conversations: sortConversations(
						state.conversations.map((c) =>
							c.id === conv.id ? { ...c, title, updatedAt } : c,
						),
					),
				});
			}
		},
		[
			commitGuest,
			conversations,
			queryClient,
			renameTarget,
			updateUserConversations,
			userId,
		],
	);

	const handleDelete = useCallback(async () => {
		const conv = deleteTarget;
		if (!conv) return;
		if (conv.id === activeIdRef.current && isGeneratingRef.current) {
			stop();
		}
		const wasActive = activeIdRef.current === conv.id;
		setDeleteTarget(null);

		if (authenticatedRef.current) {
			const previousList = conversations;
			updateUserConversations((prev) => prev.filter((c) => c.id !== conv.id));
			removeCachedConversation(queryClient, userId, conv.id);
			fallbackScrollAnchorsRef.current.delete(conv.id);
			if (wasActive) {
				openRequestSeqRef.current += 1;
				itemsConvIdRef.current = null;
				setActiveId(null);
				setItems([]);
				setHistory([]);
			}
			try {
				await chatDeleteConversation({ data: { id: conv.id } });
			} catch {
				updateUserConversations(previousList);
				setBanner("删除失败了喵，再试一次吧～");
			}
		} else {
			const state = guestStateRef.current;
			const remaining = state.conversations.filter((c) => c.id !== conv.id);
			const nextActive = state.activeId === conv.id ? null : state.activeId;
			commitGuest(
				{
					...state,
					conversations: remaining,
					activeId: nextActive,
				},
				{ authoritative: true },
			);
			if (wasActive) {
				setActiveId(null);
				setItems([]);
				setHistory([]);
			}
		}
	}, [
		commitGuest,
		conversations,
		deleteTarget,
		queryClient,
		setActiveId,
		stop,
		updateUserConversations,
		userId,
	]);

	const onPick = useCallback(
		(question: string) => {
			if (isPending) return;
			if (!authenticated && (guestDisabled || guestLimitReached)) return;
			void send(question);
		},
		[authenticated, guestDisabled, guestLimitReached, isPending, send],
	);

	const questionFor = useCallback(
		(assistantId: string) => questionByAssistantRef.current.get(assistantId),
		[],
	);

	const lastAssistant = [...items]
		.reverse()
		.find((item): item is AssistantDisplayItem => item.role === "assistant");
	const activeConversation = conversations.find((c) => c.id === activeId);
	const guestBlocked = !authenticated && (guestDisabled || guestLimitReached);

	const listProps = {
		conversations,
		activeId,
		guest: !authenticated,
		loading: authenticated && listLoading,
		error: authenticated && listError,
		onRetry: () => void refreshUserList(),
		onSelect: switchTo,
		onNew: startNew,
		onRename: (conv: ConversationMeta) => setRenameTarget(conv),
		onDelete: (conv: ConversationMeta) => setDeleteTarget(conv),
	};

	const handleMaximize = useCallback(() => {
		if (isGeneratingRef.current) stop();
		onMaximize?.(activeIdRef.current);
	}, [onMaximize, stop]);

	const isWidget = variant === "widget";

	return (
		<div
			className={
				isWidget
					? "flex flex-col flex-1 min-h-0 min-w-0"
					: "flex flex-1 gap-5 w-full min-h-0 min-w-0"
			}
		>
			{!isWidget ? (
				<>
					<aside className="hidden pr-3 border-r md:flex md:flex-col md:w-[260px] shrink-0 border-border/60">
						<ChatConversationList {...listProps} />
					</aside>

					<Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
						<SheetContent
							side="left"
							showCloseButton={false}
							className="flex flex-col p-0 w-[280px]"
						>
							<SheetTitle className="sr-only">会话列表</SheetTitle>
							<ChatConversationList
								{...listProps}
								onAfterSelect={() => setSidebarOpen(false)}
							/>
						</SheetContent>
					</Sheet>
				</>
			) : null}

			<div className="flex flex-col flex-1 min-w-0 min-h-0">
				{isWidget ? (
					<div className="flex gap-2 items-center px-2 py-2 border-b shrink-0 border-border">
						<button
							type="button"
							aria-label="关闭"
							data-chat-widget-close
							onClick={onClose}
							className="inline-flex justify-center items-center rounded-lg size-8 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							<XIcon className="size-4" />
						</button>
						<span className="flex-1 text-sm font-medium truncate">
							{activeConversation?.title ?? "AI 问答"}
						</span>
						<button
							type="button"
							aria-label="全屏"
							onClick={handleMaximize}
							className="inline-flex justify-center items-center rounded-lg size-8 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							<Maximize2Icon className="size-4" />
						</button>
					</div>
				) : (
					<div className="flex gap-2 items-center mb-2 shrink-0 md:hidden">
						<button
							type="button"
							aria-label="打开会话列表"
							onClick={() => setSidebarOpen(true)}
							className="inline-flex justify-center items-center rounded-lg border border-border size-9"
						>
							<MenuIcon className="size-4" />
						</button>
						<span className="flex-1 text-sm font-medium truncate">
							{activeConversation?.title ?? "新对话"}
						</span>
						<button
							type="button"
							aria-label="新对话"
							onClick={startNew}
							className="inline-flex justify-center items-center rounded-lg border border-border size-9"
						>
							<PlusIcon className="size-4" />
						</button>
					</div>
				)}

				<Conversation
					data-chat-conversation
					resize={isGenerating ? "smooth" : "instant"}
					className="relative flex-1 min-h-0"
				>
					<ChatScrollAnchorSync
						conversationId={activeId}
						loading={conversationLoading}
						itemCount={items.length}
						scrollScope={userId ?? "guest"}
						queryClient={queryClient}
						fallbackAnchorsRef={fallbackScrollAnchorsRef}
					/>
					<ConversationContent
						className={
							isWidget
								? "flex flex-col gap-5 px-2 pb-4"
								: "flex flex-col gap-5 px-1 pb-4"
						}
					>
						{conversationLoading ? (
							<div className="flex flex-col gap-3 py-4" aria-hidden="true">
								<div className="w-2/3 h-10 rounded-lg animate-pulse bg-muted" />
								<div className="w-full h-24 rounded-lg animate-pulse bg-muted" />
							</div>
						) : items.length === 0 ? (
							<ChatEmpty
								onPick={onPick}
								disabled={isPending || isGenerating || guestBlocked}
							/>
						) : (
							<>
								<ChatMessages
									items={items}
									onRetry={retry}
									questionFor={questionFor}
								/>
								{lastAssistant?.status === "no_results" ? (
									<ChatEmpty
										onPick={onPick}
										disabled={isPending || isGenerating || guestBlocked}
									/>
								) : null}
							</>
						)}
					</ConversationContent>
					<ConversationScrollButton
						data-chat-jump
						aria-label="回到底部"
						title="回到底部"
					/>
				</Conversation>

				<ChatComposer
					value={input}
					onChange={setInput}
					onSend={() => void send(input)}
					onStop={stop}
					isGenerating={isGenerating}
					authenticated={authenticated}
					cooldown={cooldown}
					banner={banner}
					bannerLink={bannerLink}
					guestQuota={guestQuota}
					guestLimitReached={guestLimitReached}
					guestDisabled={guestDisabled}
					conversationLoading={conversationLoading}
				/>
			</div>

			{!isWidget ? (
				<>
					<ChatRenameDialog
						open={!!renameTarget}
						conversation={renameTarget}
						onOpenChange={(open) => {
							if (!open) setRenameTarget(null);
						}}
						onSubmit={handleRename}
					/>
					<ChatDeleteDialog
						open={!!deleteTarget}
						conversation={deleteTarget}
						streaming={isGenerating && deleteTarget?.id === activeId}
						onOpenChange={(open) => {
							if (!open) setDeleteTarget(null);
						}}
						onConfirm={handleDelete}
					/>
					<ConfirmDialog
						open={!!streamConfirm}
						onOpenChange={(open) => {
							if (!open) setStreamConfirm(null);
						}}
						title="当前回答还在生成"
						desc="切换会停止生成。"
						confirmText="继续"
						onConfirm={() => {
							const action = streamConfirm;
							setStreamConfirm(null);
							stop();
							if (action?.type === "switch" && action.id) {
								void openConversation(action.id);
							} else if (action?.type === "new") {
								startNew();
							}
						}}
					/>
				</>
			) : null}
		</div>
	);
}
