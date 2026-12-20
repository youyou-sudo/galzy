// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSeries = vi.fn();
const getUsers = vi.fn();

vi.mock("@web/server/admin/chat", () => ({
	adminGetChatUsageSeries: (...args: unknown[]) => getSeries(...args),
	adminGetChatUsageUsers: (...args: unknown[]) => getUsers(...args),
}));
vi.mock("@web/lib/nav", () => ({
	Link: ({ to, children, ...rest }: any) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
}));

import { CHAT_STATS_DEFAULTS } from "@web/lib/admin/chat-stats";
import ChatStatsPage from "./chat-stats-page";

const seriesData = {
	range: { from: "2026-12-14", to: "2026-12-20", timezone: "Asia/Shanghai" },
	totals: {
		requests: 12,
		promptTokens: 18000,
		completionTokens: 3000,
		totalTokens: 21000,
	},
	buckets: [
		{
			date: "2026-12-14",
			requests: 12,
			promptTokens: 18000,
			completionTokens: 3000,
			totalTokens: 21000,
		},
		{
			date: "2026-12-15",
			requests: 0,
			promptTokens: 0,
			completionTokens: 0,
			totalTokens: 0,
		},
	],
};

const usersData = {
	range: { from: "2026-12-14", to: "2026-12-20", timezone: "Asia/Shanghai" },
	sort: "totalTokens",
	order: "desc",
	total: 2,
	items: [
		{
			userId: "u1",
			name: "夜雨声烦",
			email: "nightrain@example.test",
			requests: 10,
			promptTokens: 15000,
			completionTokens: 2000,
			totalTokens: 17000,
			lastUsedAt: "2026-12-20T20:00:00.000Z",
		},
		{
			userId: null,
			name: "游客/已删除",
			email: null,
			requests: 2,
			promptTokens: 3000,
			completionTokens: 1000,
			totalTokens: 4000,
			lastUsedAt: "2026-12-20T06:40:00.000Z",
		},
	],
};

function renderPage() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<ChatStatsPage initialSearch={CHAT_STATS_DEFAULTS} />
		</QueryClientProvider>,
	);
}

describe("ChatStatsPage", () => {
	beforeEach(() => {
		getSeries.mockReset();
		getUsers.mockReset();
		getSeries.mockResolvedValue(seriesData);
		getUsers.mockResolvedValue(usersData);
	});

	it("渲染汇总、分桶与用户排行，游客行不可点开", async () => {
		renderPage();
		expect(screen.getAllByText("问答统计").length).toBeGreaterThan(0);
		expect(screen.getAllByText("系统").length).toBeGreaterThan(0);
		expect(await screen.findAllByText("夜雨声烦")).toBeTruthy();
		expect(screen.getAllByText("2026/12/21 04:00:00").length).toBeGreaterThan(
			0,
		);
		expect(screen.getAllByText("游客/已删除").length).toBeGreaterThan(0);
		expect(screen.getAllByText(/21,000/).length).toBeGreaterThan(0);
		const userLink = screen.getAllByText("夜雨声烦")[0]!.closest("a");
		expect(userLink?.getAttribute("href")).toContain(
			"/admin/users?searchField=email",
		);
		const guest = screen.getAllByText("游客/已删除")[0]!;
		expect(guest.closest("a")).toBeNull();
	});

	it("加载中显示骨架（加载态）", () => {
		getSeries.mockImplementation(() => new Promise(() => {}));
		getUsers.mockImplementation(() => new Promise(() => {}));
		const { container } = renderPage();
		expect(
			container.querySelectorAll('[aria-busy="true"]').length,
		).toBeGreaterThan(0);
		expect(container.textContent).toContain("请求与 token");
	});

	it("空数据时显示空态", async () => {
		getSeries.mockResolvedValue({
			...seriesData,
			totals: {
				requests: 0,
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
			},
			buckets: seriesData.buckets.map((b) => ({
				...b,
				requests: 0,
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
			})),
		});
		getUsers.mockResolvedValue({ ...usersData, items: [], total: 0 });
		renderPage();
		expect(
			(await screen.findAllByText("所选时间段没有请求")).length,
		).toBeGreaterThan(0);
	});

	it("加载失败时显示错误态与重试", async () => {
		getSeries.mockRejectedValue(new Error("boom"));
		getUsers.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(
			(await screen.findAllByText("用量数据加载失败")).length,
		).toBeGreaterThan(0);
		expect(
			(await screen.findAllByText("用户排行加载失败")).length,
		).toBeGreaterThan(0);
		expect(screen.getAllByText("重试").length).toBeGreaterThanOrEqual(2);
	});
});
