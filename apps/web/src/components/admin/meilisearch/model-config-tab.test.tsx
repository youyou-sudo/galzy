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
	systemPrompt: "",
	siteKnowledge: "本站通用解压码：玖辞",
	defaultSystemPrompt: "默认内置系统提示词内容",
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

describe("Chat 对话模型配置（与 Embedders 分开）", () => {
	it("GET 只回 hasApiKey：密钥输入框为空并提示已保存，不再包含嵌入模型字段", async () => {
		renderTab();
		const keyInput = await screen.findByPlaceholderText("已配置，留空保持不变");
		expect(keyInput).toHaveProperty("value", "");
		expect(screen.getByText(/留空保存将沿用已保存的密钥/)).toBeTruthy();
		expect(screen.getByDisplayValue("db-chat-model")).toBeTruthy();
		expect(
			screen.getByDisplayValue("https://gateway.example.com/v1"),
		).toBeTruthy();
		expect(screen.queryByText(/嵌入模型（embeddingModel）/)).toBeNull();
		expect(saveButton()).toHaveProperty("disabled", true);
	});

	it("改 chatModel 保存：直接提交独立 Chat 配置，不含 embeddingModel", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			chatModel: "new-chat-model",
			sync: { ok: true, issues: [] },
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
				systemPrompt: "",
				siteKnowledge: "本站通用解压码：玖辞",
			},
		});
	});

	it("可编辑自定义系统提示词与站点资料（如解压码），并支持一键填入默认提示词", async () => {
		updateChatAiSettingsMock.mockResolvedValue({
			...SERVER_SETTINGS,
			systemPrompt: "默认内置系统提示词内容",
			siteKnowledge: "本站解压码：玖辞\n备用解压码：galzy",
			sync: { ok: true, issues: [] },
		});
		renderTab();

		// 点击「填入默认提示词」填充内置提示词
		const fillBtn = await screen.findByRole("button", {
			name: "填入默认提示词",
		});
		fireEvent.click(fillBtn);
		expect(screen.getByDisplayValue("默认内置系统提示词内容")).toBeTruthy();

		// 编辑站点资料
		const knowledgeInput = screen.getByDisplayValue("本站通用解压码：玖辞");
		fireEvent.change(knowledgeInput, {
			target: { value: "本站解压码：玖辞\n备用解压码：galzy" },
		});

		await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateChatAiSettingsMock).toHaveBeenCalled());
		expect(updateChatAiSettingsMock).toHaveBeenCalledWith({
			data: {
				enabled: true,
				apiBase: "https://gateway.example.com/v1",
				chatModel: "db-chat-model",
				systemPrompt: "默认内置系统提示词内容",
				siteKnowledge: "本站解压码：玖辞\n备用解压码：galzy",
			},
		});
	});

	it("配置尚未完整（sync.ok=false）时显示告警条", async () => {
		renderTab({
			...SERVER_SETTINGS,
			sync: {
				ok: false,
				issues: ["未配置 API Key"],
			},
		});
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getAllByText(/对话接口配置尚未完整/).length).toBeGreaterThan(
			0,
		);
		expect(screen.getAllByText(/未配置 API Key/).length).toBeGreaterThan(0);
	});
});
