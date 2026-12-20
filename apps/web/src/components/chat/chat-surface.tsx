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
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { redirectToLogin } from "./chat-auth";
import { ChatComposer, type GuestQuotaInfo } from "./chat-composer";
import { ChatDeleteDialog, ChatRenameDialog } from "./chat-dialogs";
import { ChatEmpty } from "./chat-empty";
import { ChatHeader } from "./chat-header";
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
import { ChatConversationList, type ConversationMeta } from "./chat-sidebar";
import type {
	AssistantDisplayItem,
	ChatErrorInfo,
	ChatEvent,
	ChatMessage,
	ChatSourceItem,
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
			toolCalls: m.toolCalls,
			toolCallId,
		},
		fallbackSeq,
	);
}

function messagesToDisplay(messages: StoredMessage[]): DisplayItem[] {
	const out: DisplayItem[] = [];
	for (const m of sortMessages(messages)) {
		if (m.role === "user") {
			out.push({ id: m.id, role: "user", content: m.content });
		} else if (
			m.role === "assistant" &&
			(m.content.trim() !== "" || (m.sources && m.sources.length > 0))
		) {
			out.push({
				id: m.id,
				role: "assistant",
				status: m.finishReason === "aborted" ? "stopped" : "done",
				text: m.content,
				statusLines: [],
				sources: m.sources ?? [],
			});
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
	const { data: session, isPending } = useAuthSession();
	const authenticated = !!session?.user;
	const userId = session?.user?.id ?? null;

	const [conversations, setConversations] = useState<ConversationMeta[]>([]);
	const [activeId, setActiveIdState] = useState<string | null>(null);
	const [items, setItems] = useState<DisplayItem[]>([]);
	const [history, setHistory] = useState<ChatMessage[]>([]);
	const [input, setInput] = useState("");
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

	const activeIdRef = useRef<string | null>(null);
	const authenticatedRef = useRef(authenticated);
	const isGeneratingRef = useRef(false);
	const guestStateRef = useRef<GuestStoreState>(emptyGuestState());
	const toastShownRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const pendingHistoryRef = useRef<ChatMessage[]>([]);
	const lastQuestionRef = useRef("");
	const questionByAssistantRef = useRef(new Map<string, string>());
	const deltaBufferRef = useRef("");
	const deltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeAssistantRef = useRef<string | null>(null);
	const streamTextRef = useRef("");
	const streamSourcesRef = useRef<ChatSourceItem[]>([]);
	const streamConvIdRef = useRef<string | null>(null);
	const pendingStorageRefreshRef = useRef(false);
	// `/chat?c=<id>`：仅在页面变体初始化时读一次，之后不再读地址栏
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

	const setActiveId = useCallback((id: string | null) => {
		activeIdRef.current = id;
		setActiveIdState(id);
	}, []);

	const handleDegraded = useCallback(() => {
		if (!toastShownRef.current) {
			toastShownRef.current = true;
			toast("当前浏览器无法保存本地会话，刷新后会话会丢失");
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
			// 多标签页：写入前与存储中的最新状态合并，避免过期内存状态覆盖另一标签页
			// 新建的会话（删除等显式操作传 authoritative 直接覆盖）。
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
					(assistant.sources && assistant.sources.length > 0))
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

	const refreshUserList = useCallback(async (): Promise<ConversationMeta[]> => {
		setListLoading(true);
		setListError(false);
		try {
			const res = (await chatListConversations({
				data: { limit: 50 },
			})) as unknown as { items?: ConversationMeta[] } | null;
			const list = res?.items ?? [];
			const sorted = sortConversations(list);
			setConversations(sorted);
			return sorted;
		} catch {
			setListError(true);
			return [];
		} finally {
			setListLoading(false);
		}
	}, []);

	const openConversation = useCallback(
		async (
			id: string,
			opts?: { ignoreNotFound?: boolean },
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
			setActiveId(id);
			setConversationLoading(true);
			try {
				const res = (await chatGetConversation({
					data: { id },
				})) as unknown as {
					conversation?: ConversationMeta;
					messages?: unknown[];
				} | null;
				const meta = res?.conversation;
				if (meta && typeof meta.id === "string") {
					setConversations((prev) =>
						sortConversations([
							{
								id: meta.id,
								title: meta.title,
								createdAt: meta.createdAt,
								updatedAt: meta.updatedAt,
							},
							...prev.filter((c) => c.id !== meta.id),
						]),
					);
				}
				const rawMessages = res?.messages ?? [];
				const stored = rawMessages
					.map((m, index) => messageFromApi(m, index + 1))
					.filter((m): m is StoredMessage => !!m);
				questionByAssistantRef.current = new Map();
				let lastUser = "";
				for (const msg of sortMessages(stored)) {
					if (msg.role === "user") lastUser = msg.content;
					if (msg.role === "assistant" && lastUser) {
						questionByAssistantRef.current.set(msg.id, lastUser);
					}
				}
				setItems(messagesToDisplay(stored));
				setHistory(toWhiteListHistory(stored));
				try {
					window.localStorage.setItem(
						ACTIVE_PREF_KEY,
						JSON.stringify({ userId, conversationId: id }),
					);
				} catch {
					/* 偏好写失败不影响使用 */
				}
				return true;
			} catch (error) {
				if (isNotFoundError(error)) {
					if (opts?.ignoreNotFound) {
						// 初始 ?c= 指向不存在/他人的会话：忽略，不改动偏好与已有恢复规则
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
				} else {
					setBanner("会话加载失败，请重试");
				}
				return false;
			} finally {
				setConversationLoading(false);
			}
		},
		[setActiveId, userId],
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
			/* 2026 spec §6.3: 首屏 quota 失败不阻塞提问 */
		}
	}, []);

	// 身份确定后加载对应会话（登录用户走 BFF；游客读 localStorage 并取剩余次数）
	useEffect(() => {
		if (isPending) return;
		authenticatedRef.current = authenticated;
		setBanner(null);
		setBannerLink(false);
		setGuestLimitReached(false);
		setGuestDisabled(false);
		setItems([]);
		setHistory([]);
		questionByAssistantRef.current = new Map();

		if (authenticated) {
			setGuestQuota(null);
			setActiveId(null);
			void (async () => {
				const sorted = await refreshUserList();
				const initialId = resolveInitialConversationId();
				if (initialId) {
					const opened = await openConversation(initialId, {
						ignoreNotFound: true,
					});
					if (opened) return;
				}
				let prefId: string | null = null;
				try {
					const raw = window.localStorage.getItem(ACTIVE_PREF_KEY);
					if (raw) {
						const pref = JSON.parse(raw) as {
							userId?: unknown;
							conversationId?: unknown;
						};
						if (
							pref.userId === userId &&
							typeof pref.conversationId === "string"
						) {
							prefId = pref.conversationId;
						}
					}
				} catch {
					/* ignore */
				}
				const target =
					prefId && sorted.some((c) => c.id === prefId)
						? prefId
						: (sorted[0]?.id ?? null);
				if (target) await openConversation(target);
			})();
		} else {
			const usable = localStorageUsable();
			const { state, degraded } = readGuestState();
			if (!usable || degraded) handleDegraded();
			guestStateRef.current = state;
			const sorted = metaOf(state.conversations);
			setConversations(sorted);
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
		refreshUserList,
		openConversation,
		resolveInitialConversationId,
		fetchQuota,
		handleDegraded,
		setActiveId,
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

	// 多标签页：另一个标签页写了本地会话；在途流期间延后到本轮结束再刷新（§6.4）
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
			if (question.length > 2000) return;
			if (!authenticatedRef.current && (guestDisabled || guestLimitReached)) {
				return;
			}

			let convId = activeIdRef.current;
			if (!convId && opts?.retry) return;
			if (!convId) {
				if (authenticatedRef.current) {
					try {
						const created = (await chatCreateConversation({
							data: {},
						})) as unknown as ConversationMeta | null;
						if (!created) throw new Error("create failed");
						convId = created.id;
						setConversations((prev) =>
							sortConversations([
								{
									id: created.id,
									title: created.title,
									createdAt: created.createdAt,
									updatedAt: created.updatedAt,
								},
								...prev,
							]),
						);
					} catch {
						setBanner("会话创建失败，请重试");
						return;
					}
				} else {
					const now = new Date().toISOString();
					const created: GuestConversation = {
						id: newId(),
						title: titleFromQuestion(question),
						createdAt: now,
						updatedAt: now,
						messages: [],
					};
					convId = created.id;
					const state = guestStateRef.current;
					commitGuest({
						...state,
						activeId: created.id,
						conversations: sortConversations([created, ...state.conversations]),
					});
				}
				setActiveId(convId);
			}

			const assistantId = newId();
			questionByAssistantRef.current.set(assistantId, question);
			setInput("");
			setItems((prev) => [
				...prev,
				...(opts?.retry
					? []
					: [{ id: newId(), role: "user" as const, content: question }]),
				{
					id: assistantId,
					role: "assistant",
					status: "submitting",
					text: "",
					statusLines: [],
					sources: [],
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
			streamConvIdRef.current = convId;
			setBanner(null);
			setBannerLink(false);
			setIsGenerating(true);
			isGeneratingRef.current = true;

			const controller = new AbortController();
			abortRef.current = controller;

			const applyEvent = (event: ChatEvent): boolean => {
				switch (event.type) {
					case "status":
						updateAssistant(assistantId, (item) => ({
							...item,
							status: "searching",
							statusLines: [
								...item.statusLines,
								{ query: event.query, index: event.index },
							],
						}));
						return false;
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
					case "delta":
						deltaBufferRef.current += event.text;
						streamTextRef.current += event.text;
						if (!deltaTimerRef.current) {
							deltaTimerRef.current = setTimeout(() => {
								deltaTimerRef.current = null;
								flushDelta(assistantId);
							}, 50);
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
						updateAssistant(assistantId, (item) => {
							const empty =
								item.text.trim() === "" && item.sources.length === 0;
							return { ...item, status: empty ? "no_results" : "done" };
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
								finishReason: event.reason,
							});
						} else {
							void refreshUserList();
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
					setBanner(message || "游客提问暂时不可用，登录后可继续");
					setBannerLink(true);
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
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
					setBanner("上一个回答还在生成");
					removeAssistant(assistantId);
					setInput((prev) => (prev ? prev : question));
					return;
				}
				if (code === "conversation_not_found") {
					setBanner("会话不存在，已回到新对话");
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
						message: "这轮对话太长了，已开启新对话",
						retryable: false,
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
							message: "回答中断了，请重试",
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
									/* 忽略无法解析的行 */
								}
							}
						}
						nl = buffer.indexOf("\n");
					}
				}
				if (finished) {
					await reader.cancel().catch(() => {});
				} else if (!controller.signal.aborted) {
					// 流断开但没有 done/error
					flushDelta(assistantId);
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error: {
							code: "upstream_unavailable",
							message: "回答中断了，请重试",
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
						message: "网络不太好，请检查连接后重试",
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
			refreshUserList,
			removeAssistant,
			setActiveId,
			updateAssistant,
		],
	);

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
					text.trim() !== "" || streamSourcesRef.current.length > 0
						? {
								content: text,
								sources: streamSourcesRef.current,
								finishReason: "aborted",
							}
						: null,
				);
			}
		} else {
			void refreshUserList();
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

	const startNew = useCallback(async () => {
		setSidebarOpen(false);
		if (isGeneratingRef.current) {
			setStreamConfirm({ type: "new" });
			return;
		}
		if (!authenticatedRef.current) {
			setActiveId(null);
			setItems([]);
			setHistory([]);
			const state = guestStateRef.current;
			guestStateRef.current = { ...state, activeId: null };
			writeGuestState(guestStateRef.current);
			return;
		}
		// 登录用户：当前会话已是空会话时不重复创建（§6.2）
		if (activeIdRef.current && items.length === 0) {
			return;
		}
		try {
			const created = (await chatCreateConversation({
				data: {},
			})) as unknown as ConversationMeta | null;
			if (!created) throw new Error("create failed");
			setConversations((prev) => sortConversations([created, ...prev]));
			setActiveId(created.id);
			setItems([]);
			setHistory([]);
			try {
				window.localStorage.setItem(
					ACTIVE_PREF_KEY,
					JSON.stringify({ userId, conversationId: created.id }),
				);
			} catch {
				/* 偏好写失败不影响使用 */
			}
		} catch {
			setBanner("会话创建失败，请重试");
		}
	}, [items.length, setActiveId, userId]);

	const handleRename = useCallback(
		async (title: string) => {
			const conv = renameTarget;
			if (!conv) return;
			if (authenticatedRef.current) {
				try {
					const updated = (await chatRenameConversation({
						data: { id: conv.id, title },
					})) as unknown as ConversationMeta | null;
					if (updated) {
						setConversations((prev) =>
							sortConversations(
								prev.map((c) =>
									c.id === conv.id
										? {
												...c,
												title: updated.title,
												updatedAt: updated.updatedAt ?? c.updatedAt,
											}
										: c,
								),
							),
						);
					}
				} catch {
					setBanner("重命名失败，请重试");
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
			setRenameTarget(null);
		},
		[commitGuest, renameTarget],
	);

	const handleDelete = useCallback(async () => {
		const conv = deleteTarget;
		if (!conv) return;
		if (conv.id === activeIdRef.current && isGeneratingRef.current) {
			stop();
		}
		if (authenticatedRef.current) {
			try {
				await chatDeleteConversation({ data: { id: conv.id } });
			} catch {
				setBanner("删除失败，请重试");
				return;
			}
			setConversations((prev) => prev.filter((c) => c.id !== conv.id));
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
		}
		if (activeIdRef.current === conv.id) {
			setActiveId(null);
			setItems([]);
			setHistory([]);
		}
		setDeleteTarget(null);
	}, [commitGuest, deleteTarget, setActiveId, stop]);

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
		// 仍在生成：先按停止路径结束本轮（游客同步写 localStorage），再跳转全屏
		if (isGeneratingRef.current) stop();
		onMaximize?.(activeIdRef.current);
	}, [onMaximize, stop]);

	const isWidget = variant === "widget";

	return (
		<div
			className={
				isWidget
					? "flex flex-col flex-1 min-h-0 min-w-0"
					: "flex gap-4 mx-auto w-full max-w-5xl h-[calc(100dvh-var(--app-header-height)-9.5rem)] min-h-[20rem]"
			}
		>
			{!isWidget ? (
				<>
					<aside className="hidden md:flex md:flex-col md:w-[260px] shrink-0 border-r border-border pr-2">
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

			<div
				className={
					isWidget
						? "flex flex-col flex-1 min-h-0 min-w-0"
						: "flex flex-col flex-1 min-w-0 max-w-3xl"
				}
			>
				{isWidget ? (
					<div className="flex items-center gap-2 shrink-0 px-2 py-2 border-b border-border">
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
					<>
						<div className="flex md:hidden gap-2 items-center mb-2">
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
						<ChatHeader />
					</>
				)}
				<Conversation
					data-chat-conversation
					className="relative flex-1 min-h-0"
				>
					<ConversationContent
						className={
							isWidget
								? "flex flex-col gap-5 px-2 pb-4"
								: "flex flex-col gap-5 px-1 pb-4"
						}
					>
						{conversationLoading ? (
							<div className="flex flex-col gap-3 py-4" aria-hidden="true">
								<div className="h-10 w-2/3 rounded-lg bg-muted animate-pulse" />
								<div className="h-24 w-full rounded-lg bg-muted animate-pulse" />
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
								void startNew();
							}
						}}
					/>
				</>
			) : null}
		</div>
	);
}
