// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { adminKeys } from "@web/lib/admin/query-keys";
import { afterEach, describe, expect, it, vi } from "vitest";

const { getChatAiSettingsMock, updateChatAiSettingsMock } = vi.hoisted(() => ({
	getChatAiSettingsMock: vi.fn(),
	updateChatAiSettingsMock: vi.fn(),
}));

vi.mock("@web/server/admin/meilisearch", () => ({
	getChatAiSettings: getChatAiSettingsMock,
	updateChatAiSettings: updateChatAiSettingsMock,
	getEmbedders: vi.fn(),
	updateEmbedders: vi.fn(),
	triggerGameIndexRebuild: vi.fn(),
	triggerProducerIndexRebuild: vi.fn(),
	triggerTagIndexRebuild: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		error: vi.fn(),
		info: vi.fn(),
		success: vi.fn(),
	}),
}));

const { ModelConfigTab } = await import(
	"@web/components/admin/meilisearch/model-config-tab"
);

const SERVER_SETTINGS = {
	sync: { ok: true, issues: [] },
	enabled: true,
	apiBase: "https://gateway.example.com/v1",
	chatModel: "db-chat-model",
	embeddingModel: "BAAI/bge-m3",
	hasApiKey: true,
	configured: true,
	updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderTab(seed: Record<string, unknown> = SERVER_SETTINGS) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { staleTime: Number.POSITIVE_INFINITY, retry: false },
			mutations: { retry: false },
		},
	});
	client.setQueryData(adminKeys.meiliChatSettings(), seed);
	getChatAiSettingsMock.mockResolvedValue(seed);
	return render(
		<QueryClientProvider client={client}>
			<ModelConfigTab />
		</QueryClientProvider>,
	);
}

function saveButton() {
	return screen.getByRole("button", { name: /保存配置/ });
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("模型配置 tab", () => {
	it("GET 只回 hasApiKey：密钥输入框为空并提示已保存，不显示明文", async () => {
		renderTab();
		const keyInput = await screen.findByPlaceholderText("已配置，留空保持不变");
		expect(keyInput).toHaveProperty("value", "");
		expect(screen.getByText(/留空保存将沿用已保存的密钥/)).toBeTruthy();
		expect(screen.getByDisplayValue("db-chat-model")).toBeTruthy();
		expect(
			screen.getByDisplayValue("https://gateway.example.com/v1"),
		).toBeTruthy();
		// 未改动时保存按钮置灰
		expect(saveButton()).toHaveProperty("disabled", true);
	});

	it("改 chat_model 保存：无需确认，直接提交新值", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			chatModel: "new-chat-model",
			sync: { ok: true },
		});
		renderTab();
		const chatModelInput = await screen.findByDisplayValue("db-chat-model");
		fireEvent.change(chatModelInput, {
			target: { value: "new-chat-model" },
		});
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateChatAiSettingsMock).toHaveBeenCalled());
		expect(updateChatAiSettingsMock).toHaveBeenCalledWith({
			data: {
				enabled: true,
				apiBase: "https://gateway.example.com/v1",
				chatModel: "new-chat-model",
				embeddingModel: "BAAI/bge-m3",
			},
		});
	});

	it("改 embedding_model 有二次确认文案（全量重建索引 + 429 限流），确认后才提交", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			embeddingModel: "text-embedding-3-small",
			sync: { ok: true },
		});
		renderTab();
		const embedInput = await screen.findByDisplayValue("BAAI/bge-m3");
		fireEvent.change(embedInput, {
			target: { value: "text-embedding-3-small" },
		});
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());

		// 二次确认弹窗出现，文案写明需全量重建索引与已知 429 限流
		expect(await screen.findByText("确认修改嵌入模型？")).toBeTruthy();
		expect(screen.getAllByText(/必须全量重建索引/).length).toBeGreaterThan(0);
		expect(screen.getAllByText(/429/).length).toBeGreaterThan(0);
		expect(updateChatAiSettingsMock).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: /继续保存/ }));
		await waitFor(() => expect(updateChatAiSettingsMock).toHaveBeenCalled());
		expect(updateChatAiSettingsMock).toHaveBeenCalledWith({
			data: {
				enabled: true,
				apiBase: "https://gateway.example.com/v1",
				chatModel: "db-chat-model",
				embeddingModel: "text-embedding-3-small",
				confirmEmbeddingModelChange: true,
			},
		});
	});

	it("模拟 Meilisearch 推送失败：页面显示未同步 + 原因，表单保留已提交的值", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			chatModel: "new-chat-model",
			sync: {
				ok: false,
				issues: [
					"Meilisearch 未启用 chatCompletions（feature_not_enabled），workspace 设置 推送失败：feature_not_enabled",
				],
			},
		});
		renderTab();
		const chatModelInput = await screen.findByDisplayValue("db-chat-model");
		fireEvent.change(chatModelInput, {
			target: { value: "new-chat-model" },
		});
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getAllByText(/未同步：/).length).toBeGreaterThan(0);
		expect(screen.getAllByText(/feature_not_enabled/).length).toBeGreaterThan(
			0,
		);
		// DB 两边的值保留（不回滚）：输入框仍是刚保存的新值
		expect(screen.getByDisplayValue("new-chat-model")).toBeTruthy();
	});

	it("GET 的 sync.ok=false 也显示告警条（刷新后仍能看到不一致）", async () => {
		renderTab({
			...SERVER_SETTINGS,
			sync: {
				ok: false,
				issues: ["workspace.baseUrl 与保存值不一致"],
			},
		});
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getAllByText(/未同步：/).length).toBeGreaterThan(0);
		expect(
			screen.getAllByText(/workspace\.baseUrl 与保存值不一致/).length,
		).toBeGreaterThan(0);
	});

	it("改 embedding_model 成功：提示需在 Meilisearch 重建索引", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			embeddingModel: "text-embedding-3-small",
			sync: { ok: true, issues: [] },
		});
		renderTab();
		const embedInput = await screen.findByDisplayValue("BAAI/bge-m3");
		fireEvent.change(embedInput, {
			target: { value: "text-embedding-3-small" },
		});
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());
		fireEvent.click(await screen.findByRole("button", { name: /继续保存/ }));
		expect(
			(await screen.findAllByText(/需要在 Meilisearch 重建/)).length,
		).toBeGreaterThan(0);
	});

	it("三态保存：空串清空密钥（清空开关 → 提交 apiKey=''）", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			hasApiKey: false,
			sync: { ok: true },
		});
		renderTab();
		const clearToggle = await screen.findByRole("button", {
			name: /清空密钥/,
		});
		fireEvent.click(clearToggle);
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateChatAiSettingsMock).toHaveBeenCalled());
		expect(updateChatAiSettingsMock.mock.calls[0][0]).toMatchObject({
			data: { apiKey: "" },
		});
	});

	it("三态保存：新填密钥时提交覆盖值（非空）", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			sync: { ok: true },
		});
		renderTab();
		const keyInput = await screen.findByPlaceholderText("已配置，留空保持不变");
		fireEvent.change(keyInput, { target: { value: "  sk-new-key  " } });
		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateChatAiSettingsMock).toHaveBeenCalled());
		expect(updateChatAiSettingsMock.mock.calls[0][0]).toMatchObject({
			data: { apiKey: "sk-new-key" },
		});
	});
});
