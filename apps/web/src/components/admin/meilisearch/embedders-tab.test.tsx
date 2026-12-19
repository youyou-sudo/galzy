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

const {
	getEmbeddersMock,
	updateEmbeddersMock,
	toastErrorMock,
	toastSuccessMock,
} = vi.hoisted(() => ({
	getEmbeddersMock: vi.fn(),
	updateEmbeddersMock: vi.fn(async () => ({ taskUid: 1 })),
	toastErrorMock: vi.fn(),
	toastSuccessMock: vi.fn(),
}));

vi.mock("@web/server/admin/meilisearch", () => ({
	getEmbedders: getEmbeddersMock,
	updateEmbedders: updateEmbeddersMock,
	triggerGameIndexRebuild: vi.fn(async () => ({})),
	triggerProducerIndexRebuild: vi.fn(async () => ({})),
	triggerTagIndexRebuild: vi.fn(async () => ({})),
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		error: toastErrorMock,
		info: vi.fn(),
		success: toastSuccessMock,
	}),
}));

const { EmbeddersTab } = await import(
	"@web/components/admin/meilisearch/embedders-tab"
);

function renderTab(seed: unknown) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { staleTime: Number.POSITIVE_INFINITY, retry: false },
		},
	});
	client.setQueryData(adminKeys.meiliEmbedders(), seed);
	getEmbeddersMock.mockResolvedValue(seed);
	return render(
		<QueryClientProvider client={client}>
			<EmbeddersTab />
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

describe("EmbeddersTab 脏检查", () => {
	it("索引无 embedder（{}）时空表单按钮置灰，输入后可点，清空后重新置灰", async () => {
		renderTab({});
		const save = await screen.findByRole("button", { name: /保存配置/ });
		expect(save).toHaveProperty("disabled", true);
		expect(screen.getByText("已是最新配置")).toBeTruthy();

		const [urlInput] = screen.getAllByPlaceholderText(/api\.openai\.com/);
		fireEvent.change(urlInput, { target: { value: "https://example.com/v1" } });
		await waitFor(() => expect(save).toHaveProperty("disabled", false));
		expect(screen.getAllByText("有未保存的更改").length).toBeGreaterThan(0);

		fireEvent.change(urlInput, { target: { value: "" } });
		await waitFor(() => expect(save).toHaveProperty("disabled", true));
	});

	it("已有 embedder 时回填正确，改回原值后按钮重新置灰", async () => {
		renderTab({
			default: {
				source: "rest",
				url: "https://api.example.com/v1/embeddings",
				apiKey: "",
				hasApiKey: true,
				model: "bge-large-zh-v1.5",
				documentTemplateMaxBytes: 1024,
				documentTemplate: "{{doc.title}}",
			},
		});
		const save = await screen.findByRole("button", { name: /保存配置/ });
		const urlInput = screen.getByDisplayValue(
			"https://api.example.com/v1/embeddings",
		);
		// 密钥不回显：输入框为空，placeholder/说明提示已保存
		const keyInput = screen.getByPlaceholderText("已保存（留空保持不变）");
		expect(keyInput).toHaveProperty("value", "");
		expect(screen.getByText(/留空保存将沿用旧密钥/)).toBeTruthy();
		expect(screen.getByDisplayValue("bge-large-zh-v1.5")).toBeTruthy();
		expect(screen.getByDisplayValue("1024")).toBeTruthy();
		expect(screen.getByDisplayValue("{{doc.title}}")).toBeTruthy();
		expect(save).toHaveProperty("disabled", true);

		fireEvent.change(urlInput, {
			target: { value: "https://changed.example.com/v1" },
		});
		await waitFor(() => expect(save).toHaveProperty("disabled", false));
		fireEvent.change(urlInput, {
			target: { value: "https://api.example.com/v1/embeddings" },
		});
		await waitFor(() => expect(save).toHaveProperty("disabled", true));
	});

	it("最大字节数留空时按 400 发送，空模板原样发送由服务端回落默认值", async () => {
		renderTab({});
		await screen.findByRole("button", { name: /保存配置/ });
		fireEvent.change(screen.getAllByPlaceholderText(/api\.openai\.com/)[0], {
			target: { value: "https://example.com/v1" },
		});
		fireEvent.change(screen.getByPlaceholderText("text-embedding-3-small"), {
			target: { value: "text-embedding-3-small" },
		});
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateEmbeddersMock).toHaveBeenCalledTimes(1));
		expect(updateEmbeddersMock).toHaveBeenCalledWith({
			data: expect.objectContaining({
				documentTemplateMaxBytes: 400,
				documentTemplate: "",
			}),
		});
	});

	it("最大字节数为 0 时前端拦截，不发请求", async () => {
		renderTab({});
		await screen.findByRole("button", { name: /保存配置/ });
		fireEvent.change(screen.getAllByPlaceholderText(/api\.openai\.com/)[0], {
			target: { value: "https://example.com/v1" },
		});
		fireEvent.change(screen.getByPlaceholderText("text-embedding-3-small"), {
			target: { value: "text-embedding-3-small" },
		});
		const bytes = screen.getByPlaceholderText("400");
		fireEvent.change(bytes, { target: { value: "0" } });
		fireEvent.click(saveButton());
		await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
		expect(toastErrorMock.mock.calls.flat().join(" ")).toContain("不小于 1");
		expect(updateEmbeddersMock).not.toHaveBeenCalled();
	});

	it("刷新后只改 maxBytes 再保存不提交 apiKey（保留旧密钥）", async () => {
		renderTab({
			default: {
				source: "rest",
				url: "https://api.example.com/v1/embeddings",
				apiKey: "",
				hasApiKey: true,
				model: "BAAI/bge-m3",
				documentTemplateMaxBytes: 1024,
				documentTemplate: "{{doc.title}}",
			},
		});
		await screen.findByRole("button", { name: /保存配置/ });
		fireEvent.change(screen.getByDisplayValue("1024"), {
			target: { value: "2048" },
		});
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateEmbeddersMock).toHaveBeenCalledTimes(1));
		const payload = (updateEmbeddersMock.mock.calls as unknown[][])[0]?.[0] as {
			data: Record<string, unknown>;
		};
		expect(payload.data.documentTemplateMaxBytes).toBe(2048);
		expect(payload.data).not.toHaveProperty("embeddingApiKey");
		await waitFor(() => expect(toastSuccessMock).toHaveBeenCalled());
	});

	it("服务端返回掩码 apiKey 时也不会把掩码当密钥提交", async () => {
		renderTab({
			default: {
				source: "rest",
				url: "https://api.example.com/v1/embeddings",
				apiKey: "sk-xxxxxxxx...",
				hasApiKey: true,
				model: "BAAI/bge-m3",
				documentTemplateMaxBytes: 1024,
				documentTemplate: "{{doc.title}}",
			},
		});
		await screen.findByRole("button", { name: /保存配置/ });
		// 掩码值绝不能进入输入框
		expect(screen.queryByDisplayValue("sk-xxxxxxxx...")).toBeNull();
		fireEvent.change(screen.getByDisplayValue("1024"), {
			target: { value: "2048" },
		});
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateEmbeddersMock).toHaveBeenCalledTimes(1));
		const payload = (updateEmbeddersMock.mock.calls as unknown[][])[0]?.[0] as {
			data: Record<string, unknown>;
		};
		expect(payload.data).not.toHaveProperty("embeddingApiKey");
	});

	it("保存成功时发送归一化后的扁平 apiKey 并提示成功", async () => {
		renderTab({});
		await screen.findByRole("button", { name: /保存配置/ });
		fireEvent.change(screen.getAllByPlaceholderText(/api\.openai\.com/)[0], {
			target: { value: "https://example.com/v1/embeddings" },
		});
		fireEvent.change(screen.getByPlaceholderText("sk-..."), {
			target: { value: "Bearer sk-real" },
		});
		fireEvent.change(screen.getByPlaceholderText("text-embedding-3-small"), {
			target: { value: "BAAI/bge-m3" },
		});
		fireEvent.click(saveButton());
		await waitFor(() => expect(updateEmbeddersMock).toHaveBeenCalledTimes(1));
		expect(updateEmbeddersMock).toHaveBeenCalledWith({
			data: expect.objectContaining({
				url: "https://example.com/v1/embeddings",
				embeddingApiKey: "sk-real",
				model: "BAAI/bge-m3",
			}),
		});
		await waitFor(() => expect(toastSuccessMock).toHaveBeenCalled());
	});

	it("任务失败（BFF 返回错误）时提示失败且不出现成功 toast", async () => {
		updateEmbeddersMock.mockRejectedValueOnce(
			new Error("Embedders 更新失败：Invalid API key"),
		);
		renderTab({});
		await screen.findByRole("button", { name: /保存配置/ });
		fireEvent.change(screen.getAllByPlaceholderText(/api\.openai\.com/)[0], {
			target: { value: "https://example.com/v1/embeddings" },
		});
		fireEvent.change(screen.getByPlaceholderText("text-embedding-3-small"), {
			target: { value: "BAAI/bge-m3" },
		});
		fireEvent.click(saveButton());
		await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
		expect(toastErrorMock.mock.calls.flat().join(" ")).toContain(
			"Invalid API key",
		);
		expect(toastSuccessMock).not.toHaveBeenCalled();
	});
});
