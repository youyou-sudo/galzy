// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { ChatPage } from "./chat-page";

vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: { user: { id: "u1" } }, isPending: false }),
}));

vi.mock("@web/lib/nav", () => ({
	Link: ({
		to,
		children,
		...props
	}: {
		to: string;
		children?: React.ReactNode;
	}) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

const bff = vi.hoisted(() => ({
	list: vi.fn(),
	get: vi.fn(),
	create: vi.fn(),
	rename: vi.fn(),
	remove: vi.fn(),
}));

vi.mock("@web/server/chat/conversations", () => ({
	chatListConversations: (...args: unknown[]) => bff.list(...args),
	chatGetConversation: (...args: unknown[]) => bff.get(...args),
	chatCreateConversation: (...args: unknown[]) => bff.create(...args),
	chatRenameConversation: (...args: unknown[]) => bff.rename(...args),
	chatDeleteConversation: (...args: unknown[]) => bff.remove(...args),
}));

const convA = {
	id: "conv-aaaa",
	title: "时间循环",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-03T00:00:00.000Z",
};
const convB = {
	id: "conv-bbbb",
	title: "校园日常",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-02T00:00:00.000Z",
};

const realFetch = globalThis.fetch;

beforeAll(() => {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
});

beforeEach(() => {
	window.localStorage.clear();
	window.history.replaceState({}, "", "/chat");
	bff.list
		.mockReset()
		.mockResolvedValue({ items: [convA, convB], nextCursor: null });
	bff.get
		.mockReset()
		.mockImplementation(async ({ data }: { data: { id: string } }) => {
			if (data.id === "conv-aaaa") {
				return {
					conversation: convA,
					messages: [
						{
							id: "m1",
							seq: 1,
							role: "user",
							content: "问题A",
							createdAt: "2026-01-03T00:00:00.000Z",
						},
						{
							id: "m2",
							seq: 2,
							role: "assistant",
							content: "回答A",
							createdAt: "2026-01-03T00:00:01.000Z",
							finishReason: "stop",
							sources: null,
						},
					],
					hasMore: false,
				};
			}
			return {
				conversation: convB,
				messages: [
					{
						id: "n1",
						seq: 1,
						role: "user",
						content: "问题B",
						createdAt: "2026-01-02T00:00:00.000Z",
					},
					{
						id: "n2",
						seq: 2,
						role: "assistant",
						content: "回答B",
						createdAt: "2026-01-02T00:00:01.000Z",
						finishReason: "stop",
						sources: null,
					},
				],
				hasMore: false,
			};
		});
	bff.create.mockReset().mockResolvedValue({
		id: "conv-new1",
		title: "新对话",
		createdAt: "2026-01-04T00:00:00.000Z",
		updatedAt: "2026-01-04T00:00:00.000Z",
	});
	bff.rename
		.mockReset()
		.mockImplementation(
			async ({ data }: { data: { id: string; title: string } }) => ({
				...convA,
				id: data.id,
				title: data.title,
				updatedAt: "2026-01-05T00:00:00.000Z",
			}),
		);
	bff.remove.mockReset().mockResolvedValue(undefined);
	globalThis.fetch = vi.fn(async (url: string) => {
		if (url === "/api/chat/quota") {
			return Response.json({
				limit: 0,
				used: 0,
				remaining: null,
				unlimited: true,
			});
		}
		if (url === "/api/chat/stream") {
			const encoder = new TextEncoder();
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({ type: "delta", text: "新回答" })}\n\n`,
						),
					);
					controller.enqueue(
						encoder.encode(
							`data: ${JSON.stringify({ type: "done", reason: "stop", nextHistory: [], elapsedMs: 5 })}\n\n`,
						),
					);
					controller.close();
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;
});

afterEach(() => {
	cleanup();
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
});

describe("ChatPage 登录用户路径", () => {
	it("首屏拉列表并恢复第一个会话的消息（含 user/assistant，忽略 tool 行）", async () => {
		bff.get.mockImplementationOnce(async () => ({
			conversation: convA,
			messages: [
				{
					id: "m1",
					seq: 1,
					role: "user",
					content: "问题A",
					createdAt: "2026-01-03T00:00:00.000Z",
				},
				{
					id: "m2",
					seq: 2,
					role: "tool",
					content: "工具",
					createdAt: "2026-01-03T00:00:01.000Z",
				},
				{
					id: "m3",
					seq: 3,
					role: "assistant",
					content: "回答A",
					createdAt: "2026-01-03T00:00:02.000Z",
					finishReason: "stop",
					sources: null,
				},
			],
			hasMore: false,
		}));
		render(<ChatPage />);
		await waitFor(() => expect(bff.list).toHaveBeenCalled());
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledWith({ data: { id: "conv-aaaa" } });
		expect(screen.queryByText("工具")).toBeNull();
		expect(screen.getByLabelText("输入问题")).toBeTruthy();
	});

	it("点击另一条会话切换并加载其消息", async () => {
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: /^校园日常/ }));
		await waitFor(() => expect(screen.getByText("回答B")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledWith({ data: { id: "conv-bbbb" } });
	});

	it("点「新对话」仅本地新建空白窗口，不立即调用服务端创建；输入发送消息时才乐观更新并创建保存", async () => {
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getAllByRole("button", { name: "新对话" })[0]);
		// 点击「新对话」直接切到空白窗口，零创建请求
		expect(screen.queryByText("回答A")).toBeNull();
		expect(bff.create).not.toHaveBeenCalled();

		// 再点「新对话」依然不触发创建请求
		fireEvent.click(screen.getAllByRole("button", { name: "新对话" })[0]);
		await new Promise((r) => setTimeout(r, 20));
		expect(bff.create).not.toHaveBeenCalled();
	});

	it("新建会话后发送消息：先乐观更新侧栏与消息，再调用创建接口与 /api/chat/stream", async () => {
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getAllByRole("button", { name: "新对话" })[0]);
		expect(bff.create).not.toHaveBeenCalled();

		const input = screen.getByLabelText("输入问题");
		fireEvent.change(input, { target: { value: "新问题" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() => expect(bff.create).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.getByText("新回答")).toBeTruthy());
		const streamCall = (
			globalThis.fetch as unknown as {
				mock: { calls: Array<[string, RequestInit]> };
			}
		).mock.calls.find((c) => c[0] === "/api/chat/stream");
		expect(streamCall).toBeTruthy();
		const body = JSON.parse(String(streamCall![1].body));
		expect(body.conversationId).toBe("conv-new1");
		expect(body.history[body.history.length - 1]).toEqual({
			role: "user",
			content: "新问题",
		});
		await waitFor(() =>
			expect(bff.list.mock.calls.length).toBeGreaterThanOrEqual(2),
		);
	});

	it("通过菜单重命名会话并更新侧栏", async () => {
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "更多操作：时间循环" }));
		await waitFor(() => expect(screen.getByText("重命名")).toBeTruthy());
		fireEvent.click(screen.getByText("重命名"));
		const input = await waitFor(() => screen.getByLabelText("会话标题"));
		fireEvent.change(input, { target: { value: "改过的标题" } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() =>
			expect(bff.rename).toHaveBeenCalledWith({
				data: { id: "conv-aaaa", title: "改过的标题" },
			}),
		);
		await waitFor(() =>
			expect(screen.getAllByText("改过的标题").length).toBeGreaterThan(0),
		);
	});

	it("通过菜单删除当前会话：确认后调用 BFF 并从列表移除", async () => {
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "更多操作：时间循环" }));
		await waitFor(() => expect(screen.getByText("删除")).toBeTruthy());
		fireEvent.click(screen.getByText("删除"));
		await waitFor(() =>
			expect(screen.getByText("删掉之后聊天记录就找不回来了喵…")).toBeTruthy(),
		);
		const buttons = screen.getAllByRole("button", { name: "删除" });
		fireEvent.click(buttons[buttons.length - 1]);
		await waitFor(() =>
			expect(bff.remove).toHaveBeenCalledWith({ data: { id: "conv-aaaa" } }),
		);
		await waitFor(() => expect(screen.queryByText("回答A")).toBeNull());
	});
});
