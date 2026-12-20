import "@teyik0/furin/server-only";
import { api } from "@libs";
import type {
	ChatUsageAggregate,
	ChatUsageModelAggregate,
	ChatUsageSeriesBucket,
	ChatUsageSeriesResponse,
	ChatUsageUserItem,
	ChatUsageUsersResponse,
} from "@web/lib/admin/chat-stats";
import { defineBff } from "@web/lib/bff/define";
import { cookiePass } from "@web/lib/cookie-pass";
import { elysiaErrorF } from "@web/lib/elysia-error";
import * as z from "zod/mini";

/**
 * 后台：Chat 用量统计 BFF（docs/chat-page-spec.md §13.1.3）。
 * 读接口全部转发当前会话 Cookie，最终权限由 API 的 isAdmin 宏判定。
 *
 * Eden 客户端会把响应里的 ISO 日期字符串（YYYY-MM-DD 与时间戳）解析成 Date 对象，
 * 而接口契约要求纯字符串（日期桶 `YYYY-MM-DD`、最后使用时间 ISO 8601 UTC）。
 * 这里在 BFF 边界统一归一化回字符串，页面组件拿到的就是稳定 DTO。
 */

const SERIES_INPUT = z.object({
	from: z.optional(z.string()),
	to: z.optional(z.string()),
	splitBy: z.optional(z.enum(["none", "model"])),
});

const USERS_INPUT = z.object({
	from: z.optional(z.string()),
	to: z.optional(z.string()),
	sort: z.optional(
		z.enum([
			"totalTokens",
			"promptTokens",
			"completionTokens",
			"requests",
			"lastUsedAt",
		]),
	),
	order: z.optional(z.enum(["desc", "asc"])),
	search: z.optional(z.string()),
	limit: z.optional(z.number()),
	offset: z.optional(z.number()),
});

/** Eden 把 "YYYY-MM-DD" 解析为 UTC 零点 Date，取回原日期字符串。 */
function toDateString(value: unknown): string {
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	return typeof value === "string" ? value : "";
}

/** Eden 把时间戳解析为 Date，取回 ISO 8601 UTC 字符串。 */
function toIsoString(value: unknown): string {
	if (value instanceof Date) return value.toISOString();
	return typeof value === "string" ? value : "";
}

function aggregateOf(value: unknown): ChatUsageAggregate {
	const row = (value ?? {}) as Record<string, unknown>;
	return {
		requests: Number(row.requests ?? 0),
		promptTokens: Number(row.promptTokens ?? 0),
		completionTokens: Number(row.completionTokens ?? 0),
		totalTokens: Number(row.totalTokens ?? 0),
	};
}

function modelAggregateOf(value: unknown): ChatUsageModelAggregate {
	const row = (value ?? {}) as Record<string, unknown>;
	return {
		model: typeof row.model === "string" ? row.model : "",
		...aggregateOf(row),
	};
}

function normalizeSeries(value: unknown): ChatUsageSeriesResponse | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, any>;
	const range = (raw.range ?? {}) as Record<string, unknown>;
	const buckets: ChatUsageSeriesBucket[] = Array.isArray(raw.buckets)
		? raw.buckets.map((bucket: Record<string, unknown>) => ({
				date: toDateString(bucket.date),
				...aggregateOf(bucket),
				...(Array.isArray(bucket.models)
					? { models: bucket.models.map(modelAggregateOf) }
					: {}),
			}))
		: [];
	const result: ChatUsageSeriesResponse = {
		range: {
			from: toDateString(range.from),
			to: toDateString(range.to),
			timezone:
				typeof range.timezone === "string" ? range.timezone : "Asia/Shanghai",
		},
		totals: aggregateOf(raw.totals),
		buckets,
	};
	if (Array.isArray(raw.models)) {
		result.models = raw.models.map(modelAggregateOf);
	}
	return result;
}

function normalizeUsers(value: unknown): ChatUsageUsersResponse | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, any>;
	const range = (raw.range ?? {}) as Record<string, unknown>;
	const items: ChatUsageUserItem[] = Array.isArray(raw.items)
		? raw.items.map((item: Record<string, unknown>) => ({
				userId: typeof item.userId === "string" ? item.userId : null,
				name: typeof item.name === "string" ? item.name : "",
				email: typeof item.email === "string" ? item.email : null,
				...aggregateOf(item),
				lastUsedAt: toIsoString(item.lastUsedAt),
			}))
		: [];
	return {
		range: {
			from: toDateString(range.from),
			to: toDateString(range.to),
			timezone:
				typeof range.timezone === "string" ? range.timezone : "Asia/Shanghai",
		},
		sort: raw.sort,
		order: raw.order,
		items,
		total: Number(raw.total ?? 0),
	};
}

export const adminGetChatUsageSeries = defineBff(
	SERIES_INPUT,
	async ({ data }) => {
		const { data: result, error } = await api.chat.admin.usage.series.get({
			query: {
				from: data.from,
				to: data.to,
				splitBy: data.splitBy,
			},
			...cookiePass(),
		});
		elysiaErrorF(error);
		return normalizeSeries(result);
	},
);

export const adminGetChatUsageUsers = defineBff(
	USERS_INPUT,
	async ({ data }) => {
		const { data: result, error } = await api.chat.admin.usage.users.get({
			query: {
				from: data.from,
				to: data.to,
				sort: data.sort,
				order: data.order,
				search: data.search,
				limit: data.limit == null ? undefined : String(data.limit),
				offset: data.offset == null ? undefined : String(data.offset),
			},
			...cookiePass(),
		});
		elysiaErrorF(error);
		return normalizeUsers(result);
	},
);
