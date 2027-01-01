import type {
	ChatDownloadWidget,
	ChatMessage,
	ChatSourceItem,
	ChatTagRankingWidget,
	ChatToolStep,
} from "./chat-types";

/**
 * 游客本地会话存储（docs/chat-history-spec.md §6.4 / §6.5）。
 *
 * - 键 `galzy.chat.guest.v1`，整块 JSON 读写；
 * - 读回时做结构校验，坏项丢弃单个而不是整键（§6.4 / §7.3）；
 * - localStorage 不可用或写满时降级到内存实现，当前页签内仍可继续聊（§6.5）。
 */

export const GUEST_STORAGE_KEY = "galzy.chat.guest.v1";
export const ACTIVE_PREF_KEY = "galzy.chat.active.v1";

export type StoredMessage = {
	id: string;
	seq: number;
	role: "user" | "assistant" | "tool";
	content: string;
	createdAt: string;
	model?: string | null;
	finishReason?: string | null;
	sources?: ChatSourceItem[] | null;
	steps?: ChatToolStep[] | null;
	tagRanking?: ChatTagRankingWidget | null;
	downloads?: ChatDownloadWidget | null;
	toolCalls?: unknown;
	toolCallId?: string | null;
};

export type GuestConversation = {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	messages: StoredMessage[];
};

export type GuestStoreState = {
	version: 1;
	activeId: string | null;
	conversations: GuestConversation[];
};

export type StorageLike = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
};

const SESSION_CAP = 100;
const SOURCE_URL_RE = /^\/[A-Za-z0-9_-]+$/;

export function emptyGuestState(): GuestStoreState {
	return { version: 1, activeId: null, conversations: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

export function sanitizeSources(raw: unknown): ChatSourceItem[] | null {
	if (!Array.isArray(raw)) return null;
	const out: ChatSourceItem[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		if (typeof item.id !== "string" || !item.id) continue;
		const url = typeof item.url === "string" ? item.url : `/${item.id}`;
		if (!SOURCE_URL_RE.test(url)) continue;
		const coverUrl =
			typeof item.coverUrl === "string" && /^https?:\/\//i.test(item.coverUrl)
				? item.coverUrl
				: null;
		const titles = Array.isArray(item.titles_obj)
			? item.titles_obj.filter(isRecord).map((t) => ({
					lang: typeof t.lang === "string" ? t.lang : null,
					title: typeof t.title === "string" ? t.title : null,
				}))
			: [];
		out.push({
			id: item.id,
			titles_obj: titles,
			olang: typeof item.olang === "string" ? item.olang : null,
			coverUrl,
			rating: typeof item.rating === "number" ? item.rating : null,
			releasedFirst:
				typeof item.releasedFirst === "string" ? item.releasedFirst : null,
			...(typeof item.updatedAt === "string"
				? { updatedAt: item.updatedAt }
				: {}),
			url,
		});
	}
	return out.length > 0 ? out : null;
}

export function sanitizeMessage(
	raw: unknown,
	fallbackSeq: number,
): StoredMessage | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.id !== "string" || !raw.id) return null;
	if (raw.role !== "user" && raw.role !== "assistant" && raw.role !== "tool") {
		return null;
	}
	const content = typeof raw.content === "string" ? raw.content : "";
	const createdAt =
		typeof raw.createdAt === "string" &&
		!Number.isNaN(Date.parse(raw.createdAt))
			? raw.createdAt
			: new Date().toISOString();
	const seq =
		typeof raw.seq === "number" && Number.isFinite(raw.seq)
			? raw.seq
			: fallbackSeq;
	const msg: StoredMessage = {
		id: raw.id,
		seq,
		role: raw.role,
		content,
		createdAt,
	};
	if (typeof raw.model === "string") msg.model = raw.model;
	if (typeof raw.finishReason === "string") msg.finishReason = raw.finishReason;
	const sources = sanitizeSources(raw.sources);
	if (sources) msg.sources = sources;
	if (Array.isArray(raw.steps) && raw.steps.length > 0) {
		msg.steps = raw.steps as ChatToolStep[];
	}
	if (
		isRecord(raw.tagRanking) &&
		raw.tagRanking.kind === "tag_ranking" &&
		Array.isArray(raw.tagRanking.items)
	) {
		msg.tagRanking = raw.tagRanking as unknown as ChatTagRankingWidget;
	}
	if (
		isRecord(raw.downloads) &&
		raw.downloads.kind === "game_downloads" &&
		Array.isArray(raw.downloads.games)
	) {
		msg.downloads = raw.downloads as unknown as ChatDownloadWidget;
	}
	if (raw.toolCalls !== undefined) msg.toolCalls = raw.toolCalls;
	if (typeof raw.toolCallId === "string") msg.toolCallId = raw.toolCallId;
	return msg;
}

export function sanitizeConversation(raw: unknown): GuestConversation | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.id !== "string" || !raw.id) return null;
	const title =
		typeof raw.title === "string" && raw.title.trim() ? raw.title : "新对话";
	const now = new Date().toISOString();
	const createdAt =
		typeof raw.createdAt === "string" &&
		!Number.isNaN(Date.parse(raw.createdAt))
			? raw.createdAt
			: now;
	const updatedAt =
		typeof raw.updatedAt === "string" &&
		!Number.isNaN(Date.parse(raw.updatedAt))
			? raw.updatedAt
			: createdAt;
	const messages: StoredMessage[] = [];
	if (Array.isArray(raw.messages)) {
		raw.messages.forEach((item, index) => {
			const msg = sanitizeMessage(item, index + 1);
			if (msg) messages.push(msg);
		});
	}
	return { id: raw.id, title, createdAt, updatedAt, messages };
}

export function parseGuestState(raw: string | null): GuestStoreState {
	if (!raw) return emptyGuestState();
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return emptyGuestState();
	}
	if (!isRecord(parsed) || parsed.version !== 1) return emptyGuestState();
	const conversations: GuestConversation[] = [];
	if (Array.isArray(parsed.conversations)) {
		const seen = new Set<string>();
		for (const item of parsed.conversations) {
			const conv = sanitizeConversation(item);
			if (!conv || seen.has(conv.id)) continue;
			seen.add(conv.id);
			conversations.push(conv);
		}
	}
	const activeId =
		typeof parsed.activeId === "string" &&
		conversations.some((c) => c.id === parsed.activeId)
			? (parsed.activeId as string)
			: null;
	return { version: 1, activeId, conversations };
}

function createMemoryStorage(): StorageLike {
	const map = new Map<string, string>();
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => {
			map.set(key, value);
		},
		removeItem: (key) => {
			map.delete(key);
		},
	};
}

let fallbackStorage: StorageLike | null = null;
let storageProbed = false;
let localStorageAvailable = false;

function probeLocalStorage(): boolean {
	if (typeof window === "undefined") return false;
	try {
		const storage = window.localStorage;
		const probeKey = "galzy.chat.probe";
		storage.setItem(probeKey, "1");
		storage.removeItem(probeKey);
		return true;
	} catch {
		return false;
	}
}

/** 惰性探测 localStorage 可用性；首次探测失败时标记为不可用（§6.5 / F3）。 */
export function localStorageUsable(): boolean {
	if (!storageProbed) {
		storageProbed = true;
		localStorageAvailable = probeLocalStorage();
		if (!localStorageAvailable && !fallbackStorage) {
			fallbackStorage = createMemoryStorage();
		}
	}
	return localStorageAvailable;
}

/** 惰性探测 localStorage 可用性；不可用时返回内存实现（§6.5）。 */
export function getGuestStorage(): StorageLike {
	localStorageUsable();
	if (localStorageAvailable && typeof window !== "undefined") {
		return window.localStorage;
	}
	if (!fallbackStorage) fallbackStorage = createMemoryStorage();
	return fallbackStorage;
}

/** 仅供测试：重置模块级探测状态。 */
export function resetGuestStorageProbeForTests(): void {
	storageProbed = false;
	localStorageAvailable = false;
	fallbackStorage = null;
}

/** 强制把后续读写切换到内存实现（写满后降级）。 */
export function degradeToMemoryStorage(): void {
	localStorageAvailable = false;
	if (!fallbackStorage) fallbackStorage = createMemoryStorage();
}

export function readGuestState(storage: StorageLike = getGuestStorage()): {
	state: GuestStoreState;
	degraded: boolean;
} {
	try {
		const raw = storage.getItem(GUEST_STORAGE_KEY);
		return { state: parseGuestState(raw), degraded: false };
	} catch {
		return { state: emptyGuestState(), degraded: true };
	}
}

export function sortConversations<T extends { updatedAt: string }>(
	list: T[],
): T[] {
	return [...list].sort((a, b) => {
		const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
		if (diff !== 0) return diff;
		return b.updatedAt.localeCompare(a.updatedAt);
	});
}

/**
 * 写入本地存储；先直接写，QuotaExceeded 时丢弃最旧空会话重试一次，
 * 仍失败则降级为内存实现（返回 false，调用方 toast 一次）。
 */
export function writeGuestState(
	state: GuestStoreState,
	storage: StorageLike = getGuestStorage(),
): boolean {
	// 会话上限 100：超出时删除最旧且没有消息的会话
	let next = state;
	if (next.conversations.length > SESSION_CAP) {
		const removable = [...next.conversations]
			.filter((c) => c.messages.length === 0)
			.sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
		const drop = new Set(
			removable
				.slice(0, next.conversations.length - SESSION_CAP)
				.map((c) => c.id),
		);
		next = {
			...next,
			conversations: next.conversations.filter((c) => !drop.has(c.id)),
		};
	}
	const tryWrite = (payload: GuestStoreState): boolean => {
		try {
			storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(payload));
			return true;
		} catch {
			return false;
		}
	};
	if (tryWrite(next)) return true;
	const trimmed = {
		...next,
		conversations: next.conversations.filter((c) => c.messages.length > 0),
	};
	if (tryWrite(trimmed)) return true;
	degradeToMemoryStorage();
	tryWrite(trimmed);
	return false;
}

export function titleFromQuestion(question: string): string {
	const text = question.trim();
	const parts = Array.from(text);
	// 与后端 autoTitle 一致：最多 30 个字形（截断时末位是「…」）
	return parts.length <= 30 ? text : `${parts.slice(0, 29).join("")}…`;
}

export function nextSeq(messages: StoredMessage[]): number {
	let max = 0;
	for (const msg of messages) if (msg.seq > max) max = msg.seq;
	return max + 1;
}

/** 会话消息 → 请求体 history 的白名单四字段（默认不截断条数，由服务端 300K token 自动压缩上下文；传入 limit 时按 limit 截取）。 */
export function toWhiteListHistory(
	messages: StoredMessage[],
	limit?: number,
): ChatMessage[] {
	const valid = messages.filter(
		(m) =>
			(m.role === "user" || m.role === "assistant" || m.role === "tool") &&
			typeof m.content === "string",
	);
	const slice =
		typeof limit === "number" && Number.isFinite(limit) && limit > 0
			? valid.slice(Math.max(0, valid.length - limit))
			: valid;
	const out: ChatMessage[] = [];
	for (const m of slice) {
		const msg: ChatMessage = { role: m.role, content: m.content };
		if (Array.isArray(m.toolCalls)) msg.tool_calls = m.toolCalls;
		if (m.toolCallId !== undefined && m.toolCallId !== null) {
			msg.tool_call_id = m.toolCallId;
		}
		out.push(msg);
	}
	return out;
}

export function relativeTime(iso: string, now: number = Date.now()): string {
	const time = Date.parse(iso);
	if (Number.isNaN(time)) return "";
	const diffSec = Math.max(0, Math.floor((now - time) / 1000));
	if (diffSec < 60) return "刚刚";
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin} 分钟前`;
	const diffHour = Math.floor(diffMin / 60);
	if (diffHour < 24) return `${diffHour} 小时前`;
	const diffDay = Math.floor(diffHour / 24);
	if (diffDay < 30) return `${diffDay} 天前`;
	return new Date(time).toLocaleDateString("zh-CN");
}

export function sortMessages(messages: StoredMessage[]): StoredMessage[] {
	return [...messages].sort((a, b) => a.seq - b.seq);
}
