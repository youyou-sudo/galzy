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
import { resetGuestStorageProbeForTests } from "./chat-history-store";
import { ChatPage } from "./chat-page";

const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

const { redirectToLogin } = vi.hoisted(() => ({ redirectToLogin: vi.fn() }));
vi.mock("./chat-auth", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./chat-auth")>();
	return { ...actual, redirectToLogin };
});

let mockSession: { user?: { id: string } } | null = null;
vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: mockSession, isPending: false }),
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

vi.mock("@web/server/chat/conversations", () => ({
	chatListConversations: vi.fn(async () => ({ items: [], nextCursor: null })),
	chatCreateConversation: vi.fn(),
	chatGetConversation: vi.fn(),
	chatRenameConversation: vi.fn(),
	chatDeleteConversation: vi.fn(),
}));

const realFetch = globalThis.fetch;

beforeAll(() => {
	// use-stick-to-bottom（AI Elements Conversation）依赖 ResizeObserver，jsdom 未实现
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
});

beforeEach(() => {
	window.localStorage.clear();
	mockSession = null;
});

afterEach(() => {
	cleanup();
	redirectToLogin.mockReset();
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
	window.localStorage.clear();
});

function sseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function mockFetch(
	opts: {
		quota?: { limit: number; used: number; remaining: number } | null;
		stream?: () => Response;
	} = {},
) {
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		if (url === "/api/chat/quota") {
			if (opts.quota) return Response.json(opts.quota);
			return Response.json({ unlimited: true });
		}
		if (url === "/api/chat/stream") {
			return (
				opts.stream?.() ??
				sseResponse([
					`data: ${JSON.stringify({ type: "delta", text: "推荐一部" })}\n\n`,
					`data: ${JSON.stringify({
						type: "done",
						reason: "stop",
						nextHistory: [],
						elapsedMs: 10,
						guestQuota: { limit: 20, used: 1, remaining: 19 },
					})}\n\n`,
				])
			);
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;
	return calls;
}

describe("ChatPage 游客路径", () => {
	it("未登录可直接提问：显示输入框与游客剩余次数，不跳登录", async () => {
		mockFetch({ quota: { limit: 20, used: 0, remaining: 20 } });
		render(<ChatPage />);
		expect(screen.getByLabelText("输入问题")).toBeTruthy();
		expect(screen.queryByRole("link", { name: /登录后提问/ })).toBeNull();
		await waitFor(() =>
			expect(screen.getByText("游客还能问喵喵 20/20 次喵～")).toBeTruthy(),
		);
	});

	it("顶部不再渲染 AI 提示块（ChatHeader 整块已删除，D5）", async () => {
		mockFetch({ quota: { limit: 20, used: 0, remaining: 20 } });
		const { container } = render(<ChatPage />);
		expect(screen.queryByText(/回答基于全库条目检索生成/)).toBeNull();
		expect(screen.queryByText(/回答由 AI 生成/)).toBeNull();
		expect(container.querySelector("h1")).toBeNull();
		await waitFor(() =>
			expect(screen.getByText("游客还能问喵喵 20/20 次喵～")).toBeTruthy(),
		);
	});

	it("点击示例问题发送流式请求，done 后本地保存会话并在重挂载后恢复", async () => {
		const calls = mockFetch({ quota: { limit: 20, used: 0, remaining: 20 } });
		const { unmount } = render(<ChatPage />);
		fireEvent.click(
			screen.getByRole("button", {
				name: /有没有类似《CLANNAD》的校园日常向纯爱游戏？/,
			}),
		);
		await waitFor(() =>
			expect(calls.some((c) => c.url === "/api/chat/stream")).toBe(true),
		);
		const streamCall = calls.find((c) => c.url === "/api/chat/stream")!;
		const body = JSON.parse(String(streamCall.init?.body));
		expect(typeof body.conversationId).toBe("string");
		expect(body.conversationId.length).toBeGreaterThanOrEqual(8);
		expect(body.history).toHaveLength(1);
		expect(body.history[0]).toMatchObject({ role: "user" });

		await waitFor(() => expect(screen.getByText("推荐一部")).toBeTruthy());

		const stored = window.localStorage.getItem("galzy.chat.guest.v1");
		expect(stored).toBeTruthy();
		const state = JSON.parse(stored!);
		expect(state.version).toBe(1);
		expect(state.conversations).toHaveLength(1);
		expect(state.conversations[0].messages).toHaveLength(2);
		expect(state.conversations[0].messages[1].content).toBe("推荐一部");

		unmount();
		mockFetch({ quota: { limit: 20, used: 1, remaining: 19 } });
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("推荐一部")).toBeTruthy());
		expect(screen.getAllByText(/有没有类似《CLANNAD》/).length).toBeGreaterThan(
			0,
		);
	});

	it("剩余次数为 0 时输入区替换为登录 / 注册提示", async () => {
		mockFetch({ quota: { limit: 20, used: 20, remaining: 0 } });
		render(<ChatPage />);
		await waitFor(() =>
			expect(screen.getByText("唔…喵～，榨不出来了喵～")).toBeTruthy(),
		);
		const link = screen.getByRole("link", { name: /登录 \/ 注册/ });
		expect(link.getAttribute("href")).toBe("/auth/login?return_to=/chat");
		expect(screen.queryByLabelText("输入问题")).toBeNull();
		expect(
			screen.getByText(/聊过的内容还好好保存在这台设备上喵～/),
		).toBeTruthy();
	});

	it("第 21 次被服务端拒绝（429 guest_limit_reached）后切到到限 UI", async () => {
		mockFetch({
			quota: { limit: 20, used: 20, remaining: 20 },
			stream: () =>
				Response.json(
					{
						code: "guest_limit_reached",
						message: "游客提问次数已用完，登录或注册后可以继续",
						requestId: "r1",
						limit: 20,
						used: 20,
					},
					{ status: 429 },
				),
		});
		render(<ChatPage />);
		fireEvent.change(screen.getByLabelText("输入问题"), {
			target: { value: "还有别的时间循环游戏吗" },
		});
		fireEvent.keyDown(screen.getByLabelText("输入问题"), {
			key: "Enter",
		});
		await waitFor(() =>
			expect(screen.getByText("唔…喵～，榨不出来了喵～")).toBeTruthy(),
		);
		expect(screen.getByRole("link", { name: /登录 \/ 注册/ })).toBeTruthy();
	});

	it("localStorage 首次探测失败时仍可提问并弹出一次降级提示（F3 / N2）", async () => {
		resetGuestStorageProbeForTests();
		toastMock.mockReset();
		const spy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(() => {
				throw new DOMException("denied", "SecurityError");
			});
		mockFetch({ quota: { limit: 20, used: 0, remaining: 20 } });
		try {
			const { unmount } = render(<ChatPage />);
			await waitFor(() =>
				expect(toastMock).toHaveBeenCalledWith(
					"当前浏览器存不住本地会话，刷新后聊天记录会不见的喵～",
				),
			);
			expect(screen.getByLabelText("输入问题")).toBeTruthy();
			fireEvent.click(
				screen.getByRole("button", {
					name: /有没有类似《CLANNAD》的校园日常向纯爱游戏？/,
				}),
			);
			await waitFor(() => expect(screen.getByText("推荐一部")).toBeTruthy());
			expect(toastMock).toHaveBeenCalledTimes(1);
			unmount();
		} finally {
			spy.mockRestore();
			resetGuestStorageProbeForTests();
		}
	});

	it("多标签页：本标签流式结束时合并另一标签页写入的本地会话（F5 / N1）", async () => {
		const calls = mockFetch({ quota: { limit: 20, used: 0, remaining: 20 } });
		render(<ChatPage />);
		// 模拟另一标签页在本标签不知道的情况下写入了一个新会话
		const other = {
			id: "other-tab-conv",
			title: "别处新建",
			createdAt: "2026-02-01T00:00:00.000Z",
			updatedAt: "2026-02-01T00:00:00.000Z",
			messages: [],
		};
		const existing = {
			version: 1,
			activeId: null,
			conversations: [other],
		};
		window.localStorage.setItem(
			"galzy.chat.guest.v1",
			JSON.stringify(existing),
		);
		fireEvent.change(screen.getByLabelText("输入问题"), {
			target: { value: "本标签的问题" },
		});
		fireEvent.keyDown(screen.getByLabelText("输入问题"), { key: "Enter" });
		await waitFor(() =>
			expect(calls.some((c) => c.url === "/api/chat/stream")).toBe(true),
		);
		await waitFor(() => expect(screen.getByText("推荐一部")).toBeTruthy());
		const saved = JSON.parse(
			window.localStorage.getItem("galzy.chat.guest.v1")!,
		);
		const ids = saved.conversations.map((c: { id: string }) => c.id);
		expect(ids).toContain("other-tab-conv");
		expect(saved.conversations.length).toBe(2);
	});

	it("游客功能关闭（quota 401）时输入区是登录后提问按钮", async () => {
		globalThis.fetch = vi.fn(async (url: string) => {
			if (url === "/api/chat/quota") {
				return Response.json(
					{ code: "unauthenticated", message: "请先登录", requestId: "r" },
					{ status: 401 },
				);
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;
		render(<ChatPage />);
		await waitFor(() =>
			expect(screen.getByRole("link", { name: /登录后提问/ })).toBeTruthy(),
		);
	});
});
