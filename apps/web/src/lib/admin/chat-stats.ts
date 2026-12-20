import type { AdminSort } from "@web/components/admin/data-table/types";

/** Chat 用量统计（docs/chat-page-spec.md §13.1.3–§13.1.5）的前端类型与纯函数。 */

export type ChatUsageAggregate = {
	requests: number;
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
};

export type ChatUsageModelAggregate = ChatUsageAggregate & { model: string };

export type ChatUsageSeriesBucket = ChatUsageAggregate & {
	date: string;
	models?: ChatUsageModelAggregate[];
};

export type ChatUsageSeriesResponse = {
	range: { from: string; to: string; timezone: string };
	totals: ChatUsageAggregate;
	buckets: ChatUsageSeriesBucket[];
	models?: ChatUsageModelAggregate[];
};

export type ChatUsageSort =
	| "totalTokens"
	| "promptTokens"
	| "completionTokens"
	| "requests"
	| "lastUsedAt";

export type ChatUsageOrder = "desc" | "asc";

export type ChatUsageUserItem = ChatUsageAggregate & {
	userId: string | null;
	name: string;
	email: string | null;
	lastUsedAt: string;
};

export type ChatUsageUsersResponse = {
	range: { from: string; to: string; timezone: string };
	sort: ChatUsageSort;
	order: ChatUsageOrder;
	items: ChatUsageUserItem[];
	total: number;
};

export const CHAT_STATS_TIMEZONE = "Asia/Shanghai";
export const CHAT_STATS_PAGE_SIZE = 20;

export const CHAT_STATS_SORTS: readonly ChatUsageSort[] = [
	"totalTokens",
	"promptTokens",
	"completionTokens",
	"requests",
	"lastUsedAt",
];

export const CHAT_STATS_SORT_LABEL: Record<ChatUsageSort, string> = {
	totalTokens: "total tokens",
	promptTokens: "prompt tokens",
	completionTokens: "completion tokens",
	requests: "请求数",
	lastUsedAt: "最后使用时间",
};

export type ChatStatsRangePreset = "7d" | "30d" | "custom";
export type ChatStatsSplit = "none" | "model";

export type ChatStatsSearch = {
	range: ChatStatsRangePreset;
	from: string;
	to: string;
	split: ChatStatsSplit;
	sort: ChatUsageSort;
	order: ChatUsageOrder;
	search: string;
	page: number;
};

export const CHAT_STATS_DEFAULTS: ChatStatsSearch = {
	range: "7d",
	from: "",
	to: "",
	split: "none",
	sort: "totalTokens",
	order: "desc",
	search: "",
	page: 1,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateString(value: string): boolean {
	if (!DATE_RE.test(value)) return false;
	const [year, month, day] = value.split("-").map(Number);
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day
	);
}

/** YYYY-MM-DD 加减天数（纯 UTC 运算，与浏览器时区无关）。 */
export function addDays(dateString: string, delta: number): string {
	const [year, month, day] = dateString.split("-").map(Number);
	const date = new Date(Date.UTC(year, month - 1, day + delta));
	return date.toISOString().slice(0, 10);
}

/** Asia/Shanghai 的今天（YYYY-MM-DD）。 */
export function todayInShanghai(): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: CHAT_STATS_TIMEZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date());
	const value = (type: "year" | "month" | "day") =>
		parts.find((part) => part.type === type)?.value ?? "";
	return `${value("year")}-${value("month")}-${value("day")}`;
}

/**
 * 把页面搜索状态换算成实际查询区间：
 * - 7d / 30d：to = Asia/Shanghai 今天，from = to - (days-1)；
 * - custom：起止都合法时按自定义（非法由 API 返回 400，页面走错误态）。
 */
export function resolveChatStatsRange(
	search: Pick<ChatStatsSearch, "range" | "from" | "to">,
): { from: string; to: string } {
	if (
		search.range === "custom" &&
		isValidDateString(search.from) &&
		isValidDateString(search.to)
	) {
		return { from: search.from, to: search.to };
	}
	const days = search.range === "30d" ? 30 : 7;
	const to = todayInShanghai();
	return { from: addDays(to, -(days - 1)), to };
}

export type ChatStatsSeriesFilters = {
	from: string;
	to: string;
	splitBy: ChatStatsSplit;
};

export function chatStatsSeriesFilters(
	search: Pick<ChatStatsSearch, "range" | "from" | "to" | "split">,
): ChatStatsSeriesFilters {
	const { from, to } = resolveChatStatsRange(search);
	return { from, to, splitBy: search.split };
}

export type ChatStatsUsersFilters = {
	from: string;
	to: string;
	sort: ChatUsageSort;
	order: ChatUsageOrder;
	search: string;
	limit: number;
	offset: number;
};

export function chatStatsUsersFilters(
	search: ChatStatsSearch,
): ChatStatsUsersFilters {
	const { from, to } = resolveChatStatsRange(search);
	return {
		from,
		to,
		sort: search.sort,
		order: search.order,
		search: search.search.trim(),
		limit: CHAT_STATS_PAGE_SIZE,
		offset: Math.max(0, (search.page - 1) * CHAT_STATS_PAGE_SIZE),
	};
}

function validRangePreset(value: unknown): ChatStatsRangePreset {
	return value === "30d" || value === "custom" ? value : "7d";
}

function validSplit(value: unknown): ChatStatsSplit {
	return value === "model" ? "model" : "none";
}

function validSort(value: unknown): ChatUsageSort {
	return typeof value === "string" &&
		CHAT_STATS_SORTS.includes(value as ChatUsageSort)
		? (value as ChatUsageSort)
		: "totalTokens";
}

function validOrder(value: unknown): ChatUsageOrder {
	return value === "asc" ? "asc" : "desc";
}

function validPage(value: unknown): number {
	const page = Math.trunc(Number(value));
	return Number.isFinite(page) && page >= 1 ? page : 1;
}

/** 归一化来自 furin query（或任意部分对象）的搜索状态。 */
export function normalizeChatStatsSearch(
	input: { [K in keyof ChatStatsSearch]?: unknown } = {},
): ChatStatsSearch {
	return {
		range: validRangePreset(input.range),
		from: typeof input.from === "string" ? input.from : "",
		to: typeof input.to === "string" ? input.to : "",
		split: validSplit(input.split),
		sort: validSort(input.sort),
		order: validOrder(input.order),
		search: typeof input.search === "string" ? input.search : "",
		page: validPage(input.page),
	};
}

/** 从 URLSearchParams 解析初始搜索状态（深链 / 刷新还原）。 */
export function parseChatStatsSearch(params: URLSearchParams): ChatStatsSearch {
	return normalizeChatStatsSearch({
		range: params.get("range") ?? undefined,
		from: params.get("from") ?? undefined,
		to: params.get("to") ?? undefined,
		split: params.get("split") ?? undefined,
		sort: params.get("sort") ?? undefined,
		order: params.get("order") ?? undefined,
		search: params.get("search") ?? undefined,
		page: params.get("page") ?? undefined,
	});
}

/**
 * 表头排序变化（含「取消排序」）→ 搜索状态补丁。
 * 始终保留合法排序并回到第 1 页：切换排序时页码必须重置，避免停在空页。
 */
export function nextChatStatsSortPatch(
	next: AdminSort,
): Partial<ChatStatsSearch> {
	if (!next) {
		return { sort: "totalTokens", order: "desc", page: 1 };
	}
	return {
		sort: validSort(next.id),
		order: next.desc ? "desc" : "asc",
		page: 1,
	};
}

export function formatTokenCount(value: number): string {
	return Math.round(value).toLocaleString("zh-CN");
}

/** 用户排行表的列元数据（列显隐菜单用）。 */
export const CHAT_STATS_USERS_COLUMN_META = [
	{ id: "user", label: "用户" },
	{ id: "requests", label: "请求数" },
	{ id: "promptTokens", label: "prompt tokens" },
	{ id: "completionTokens", label: "completion tokens" },
	{ id: "totalTokens", label: "total tokens" },
	{ id: "lastUsedAt", label: "最后使用时间" },
];

/** 含首尾的天数差（同一天 = 1）。 */
export function diffDaysInclusive(from: string, to: string): number {
	const [fy, fm, fd] = from.split("-").map(Number);
	const [ty, tm, td] = to.split("-").map(Number);
	return (
		Math.round(
			(Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000,
		) + 1
	);
}
