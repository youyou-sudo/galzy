// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type {
	IndexType,
	MeiliProgress,
} from "@web/components/admin/meilisearch/types";
import { adminKeys } from "@web/lib/admin/query-keys";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
	getProgressMock,
	triggerGameMock,
	triggerTagMock,
	triggerProducerMock,
	toastSuccessMock,
	toastErrorMock,
} = vi.hoisted(() => ({
	getProgressMock: vi.fn(),
	triggerGameMock: vi.fn(async () => ({ ok: true })),
	triggerTagMock: vi.fn(async () => ({ ok: true })),
	triggerProducerMock: vi.fn(async () => ({ ok: true })),
	toastSuccessMock: vi.fn(),
	toastErrorMock: vi.fn(),
}));

vi.mock("@web/server/admin/meilisearch", () => ({
	getMeiliSearchProgress: getProgressMock,
	triggerGameIndexRebuild: triggerGameMock,
	triggerTagIndexRebuild: triggerTagMock,
	triggerProducerIndexRebuild: triggerProducerMock,
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		error: toastErrorMock,
		info: vi.fn(),
		success: toastSuccessMock,
	}),
}));

const { IndexesTab } = await import(
	"@web/components/admin/meilisearch/indexes-tab"
);

function makeProgress(
	type: IndexType,
	logMessage: string,
	status: MeiliProgress["status"] = "completed",
): MeiliProgress {
	const now = "2027-01-03T00:00:00.000Z";
	return {
		status,
		type,
		startedAt: now,
		completedAt: status === "completed" ? now : null,
		totalPages: 4,
		processedPages: status === "completed" ? 4 : 1,
		errors: 0,
		logs: [{ time: now, level: "info", message: logMessage }],
		lastUpdated: now,
	};
}

function createClientWithSeeds() {
	const client = new QueryClient({
		defaultOptions: {
			queries: { staleTime: Number.POSITIVE_INFINITY, retry: false },
		},
	});
	const seeds: Record<IndexType, MeiliProgress> = {
		game: makeProgress("game", "游戏索引专属日志"),
		tag: makeProgress("tag", "标签索引专属日志"),
		producer: makeProgress("producer", "厂商索引专属日志"),
	};
	for (const type of ["game", "tag", "producer"] as const) {
		client.setQueryData(adminKeys.meiliIndexes(type), seeds[type]);
	}
	getProgressMock.mockImplementation(
		async ({ data: { type } }: { data: { type: IndexType } }) => seeds[type],
	);
	return client;
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("IndexesTab", () => {
	it("只显示当前选中索引的重建面板与专属日志，并随 indexType 切换更新", () => {
		const client = createClientWithSeeds();
		const { rerender } = render(
			<QueryClientProvider client={client}>
				<IndexesTab indexType="game" />
			</QueryClientProvider>,
		);

		expect(screen.getByText("索引重建 · 游戏索引")).toBeTruthy();
		expect(screen.getByText("游戏索引专属日志")).toBeTruthy();
		expect(screen.queryByText("标签索引专属日志")).toBeNull();
		expect(screen.queryByText("厂商索引专属日志")).toBeNull();

		rerender(
			<QueryClientProvider client={client}>
				<IndexesTab indexType="tag" />
			</QueryClientProvider>,
		);

		expect(screen.getByText("索引重建 · 标签索引")).toBeTruthy();
		expect(screen.getByText("标签索引专属日志")).toBeTruthy();
		expect(screen.queryByText("游戏索引专属日志")).toBeNull();
		expect(screen.queryByText("厂商索引专属日志")).toBeNull();

		rerender(
			<QueryClientProvider client={client}>
				<IndexesTab indexType="producer" />
			</QueryClientProvider>,
		);

		expect(screen.getByText("索引重建 · 厂商索引")).toBeTruthy();
		expect(screen.getByText("厂商索引专属日志")).toBeTruthy();
		expect(screen.queryByText("游戏索引专属日志")).toBeNull();
		expect(screen.queryByText("标签索引专属日志")).toBeNull();
	});

	it("触发当前索引重建时只调用对应的后端接口，且切换索引不串状态", async () => {
		const client = createClientWithSeeds();
		const { rerender } = render(
			<QueryClientProvider client={client}>
				<IndexesTab indexType="tag" />
			</QueryClientProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "重建标签索引" }));
		fireEvent.click(await screen.findByRole("button", { name: "确认重建" }));

		await waitFor(() => {
			expect(triggerTagMock).toHaveBeenCalledTimes(1);
		});
		expect(triggerGameMock).not.toHaveBeenCalled();
		expect(triggerProducerMock).not.toHaveBeenCalled();

		// 切换到厂商索引时，不应把标签索引的本地 queued 状态带过去
		rerender(
			<QueryClientProvider client={client}>
				<IndexesTab indexType="producer" />
			</QueryClientProvider>,
		);

		expect(screen.getByText("索引重建 · 厂商索引")).toBeTruthy();
		expect(screen.getByText("已完成")).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "重建厂商索引" })
				.hasAttribute("disabled"),
		).toBe(false);
	});
});
