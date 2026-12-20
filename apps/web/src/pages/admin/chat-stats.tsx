import { defineRoute } from "@teyik0/furin";
import ChatStatsPage from "@web/components/admin/chat-stats-page";
import {
	type ChatStatsSearch,
	chatStatsSeriesFilters,
	chatStatsUsersFilters,
	normalizeChatStatsSearch,
	parseChatStatsSearch,
} from "@web/lib/admin/chat-stats";
import { adminKeys } from "@web/lib/admin/query-keys";
import { useSeedQueries } from "@web/lib/query-seed";
import { seoMeta } from "@web/lib/seo";
import { documentOnly } from "@web/lib/spa-request";
import {
	adminGetChatUsageSeries,
	adminGetChatUsageUsers,
} from "@web/server/admin/chat";
import * as z from "zod/mini";

const ADMIN_TITLE = "管理后台 | GalZY - Galgame 资源站";

/**
 * Chat 用量统计（docs/chat-page-spec.md §13.1.4）。
 *
 * 首屏数据只在文档请求的 loader 取（documentOnly）：直链/刷新带着数据进水合，
 * 站内切页交给页面组件内的 useQuery。筛选 / 排序 / 分页状态写入地址栏，
 * 刷新与分享可还原，交互只重新请求对应 query，不整页刷新。
 */
const QUERY_SCHEMA = z.object({
	range: z._default(z.optional(z.enum(["7d", "30d", "custom"])), "7d"),
	from: z.optional(z.string()),
	to: z.optional(z.string()),
	split: z._default(z.optional(z.enum(["none", "model"])), "none"),
	sort: z._default(
		z.optional(
			z.enum([
				"totalTokens",
				"promptTokens",
				"completionTokens",
				"requests",
				"lastUsedAt",
			]),
		),
		"totalTokens",
	),
	order: z._default(z.optional(z.enum(["desc", "asc"])), "desc"),
	search: z.optional(z.string()),
	page: z._default(z.optional(z.coerce.number()), 1),
});

async function fetchSeries(search: ChatStatsSearch) {
	const filters = chatStatsSeriesFilters(search);
	return await adminGetChatUsageSeries({
		data: {
			from: filters.from,
			to: filters.to,
			splitBy: filters.splitBy,
		},
	});
}

async function fetchUsers(search: ChatStatsSearch) {
	const filters = chatStatsUsersFilters(search);
	return await adminGetChatUsageUsers({
		data: {
			from: filters.from,
			to: filters.to,
			sort: filters.sort,
			order: filters.order,
			search: filters.search || undefined,
			limit: filters.limit,
			offset: filters.offset,
		},
	});
}

type SeedData = {
	series: Awaited<ReturnType<typeof fetchSeries>> | null;
	users: Awaited<ReturnType<typeof fetchUsers>> | null;
};

export const route = defineRoute("/admin/chat-stats")
	.config({ mode: "ssr", query: QUERY_SCHEMA as never })
	.loader(async ({ request }) => {
		const initial = parseChatStatsSearch(new URL(request.url).searchParams);
		const seed = await documentOnly(request, async () => {
			const [series, users] = await Promise.all([
				fetchSeries(initial),
				fetchUsers(initial),
			]);
			return { series, users };
		});
		return {
			series: seed?.series ?? null,
			users: seed?.users ?? null,
		};
	})
	.head(() => seoMeta({ title: ADMIN_TITLE, noindex: true }))
	.page(({ query, series, users }) => (
		<ChatStatsRoute
			initialSearch={normalizeChatStatsSearch(
				query as Partial<ChatStatsSearch>,
			)}
			seed={{ series, users }}
		/>
	));

function ChatStatsRoute({
	initialSearch,
	seed,
}: {
	initialSearch: ChatStatsSearch;
	seed: SeedData;
}) {
	const seeds: Array<[readonly unknown[], unknown]> = [];
	if (seed.series) {
		seeds.push([
			adminKeys.chatStatsSeries(chatStatsSeriesFilters(initialSearch)),
			seed.series,
		]);
	}
	if (seed.users) {
		seeds.push([
			adminKeys.chatStatsUsers(chatStatsUsersFilters(initialSearch)),
			seed.users,
		]);
	}
	useSeedQueries(seeds);
	return <ChatStatsPage initialSearch={initialSearch} />;
}
