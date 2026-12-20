// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { replycardActions } from "@web/stores/reply-edit-input";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { GUEST_STORAGE_KEY } from "./chat-history-store";
import { ChatWidget } from "./chat-widget";

const nav = vi.hoisted(() => ({
	path: "/",
	navigate: vi.fn(),
}));

vi.mock("@web/lib/nav", () => ({
	usePathname: () => nav.path,
	useNavigate: () => nav.navigate,
	Link: ({
		to,
		search,
		children,
		...props
	}: {
		to: string;
		search?: Record<string, string>;
		children?: React.ReactNode;
	}) => {
		const qs =
			search && Object.keys(search).length
				? `?${new URLSearchParams(search).toString()}`
				: "";
		return (
			<a href={`${to}${qs}`} {...props}>
				{children}
			</a>
		);
	},
}));

const auth = vi.hoisted(() => ({
	session: null as { user?: { id: string } } | null,
}));

vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: auth.session, isPending: false }),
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

const media = vi.hoisted(() => ({ narrow: false }));
const realFetch = globalThis.fetch;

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

function mockFetchStream() {
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		if (url === "/api/chat/quota") {
			return Response.json({ limit: 20, used: 0, remaining: 20 });
		}
		if (url === "/api/chat/stream") {
			return sseResponse([
				`data: ${JSON.stringify({ type: "delta", text: "新回答" })}\n\n`,
				`data: ${JSON.stringify({
					type: "done",
					reason: "stop",
					nextHistory: [],
					elapsedMs: 10,
					guestQuota: { limit: 20, used: 1, remaining: 19 },
				})}\n\n`,
			]);
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;
	return calls;
}

beforeAll(() => {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
	window.matchMedia = vi.fn((query: string) => ({
		matches: query.includes("max-width: 767px") && media.narrow,
		media: query,
		onchange: null,
		addListener: () => {},
		removeListener: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => false,
	})) as unknown as typeof window.matchMedia;
});

beforeEach(() => {
	window.localStorage.clear();
	window.history.replaceState({}, "", "/");
	nav.path = "/";
	nav.navigate.mockReset();
	auth.session = null;
	media.narrow = false;
	replycardActions.setMobileDockHeight(0);
	bff.list.mockReset().mockResolvedValue({ items: [], nextCursor: null });
});

afterEach(() => {
	cleanup();
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
	window.localStorage.clear();
});

function seedGuestConversation(id: string, title: string, answer: string) {
	const now = new Date().toISOString();
	window.localStorage.setItem(
		GUEST_STORAGE_KEY,
		JSON.stringify({
			version: 1,
			activeId: id,
			conversations: [
				{
					id,
					title,
					createdAt: now,
					updatedAt: now,
					messages: [
						{ id: "m1", seq: 1, role: "user", content: "问题", createdAt: now },
						{
							id: "m2",
							seq: 2,
							role: "assistant",
							content: answer,
							createdAt: now,
							finishReason: "stop",
						},
					],
				},
			],
		}),
	);
}

describe("ChatWidget 显示范围", () => {
	it("公开页显示触发按钮；/chat、/admin、/auth/login 等不渲染", () => {
		const { rerender } = render(<ChatWidget />);
		expect(screen.getByRole("button", { name: "AI 问答" })).toBeTruthy();

		for (const path of ["/games/123", "/topics/abc", "/tags/vndb"]) {
			nav.path = path;
			rerender(<ChatWidget />);
			expect(screen.getByRole("button", { name: "AI 问答" })).toBeTruthy();
		}

		for (const path of [
			"/chat",
			"/chat/",
			"/admin",
			"/admin/users",
			"/auth/login",
			"/auth/signup",
			"/auth/forgot-password",
		]) {
			nav.path = path;
			rerender(<ChatWidget />);
			expect(screen.queryByRole("button", { name: "AI 问答" })).toBeNull();
			expect(screen.queryByRole("dialog")).toBeNull();
		}
	});

	it("默认关闭，点击打开并隐藏触发按钮；面板内无会话列表 / 新建入口", async () => {
		mockFetchStream();
		render(<ChatWidget />);
		expect(screen.queryByRole("dialog")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		const dialog = await waitFor(() =>
			screen.getByRole("dialog", { name: "AI 问答" }),
		);
		expect(dialog.getAttribute("role")).toBe("dialog");
		expect(screen.queryByRole("button", { name: "AI 问答" })).toBeNull();
		expect(screen.getByRole("button", { name: "关闭" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "全屏" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "打开会话列表" })).toBeNull();
		expect(screen.queryByRole("button", { name: "新对话" })).toBeNull();
		expect(screen.getByLabelText("输入问题")).toBeTruthy();
	});
});

describe("ChatWidget 关闭与焦点", () => {
	it("X 关闭后再开保留输入草稿", async () => {
		mockFetchStream();
		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		fireEvent.change(screen.getByLabelText("输入问题"), {
			target: { value: "还没发出去的草稿" },
		});
		fireEvent.click(screen.getByRole("button", { name: "关闭" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.getByRole("button", { name: "AI 问答" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() =>
			expect(
				(screen.getByLabelText("输入问题") as HTMLTextAreaElement).value,
			).toBe("还没发出去的草稿"),
		);
	});

	it("Esc 关闭并把焦点还给触发按钮", async () => {
		mockFetchStream();
		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		const input = screen.getByLabelText("输入问题");
		input.focus();
		expect(document.activeElement).toBe(input);

		fireEvent.keyDown(input, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const trigger = screen.getByRole("button", { name: "AI 问答" });
		await waitFor(() => expect(document.activeElement).toBe(trigger));
	});

	it("移动端点击直接跳 /chat 且不弹悬浮窗；评论页时按钮位于底部评论栏上方", async () => {
		mockFetchStream();
		media.narrow = true;
		replycardActions.setMobileDockHeight(64);
		render(<ChatWidget />);
		const trigger = screen.getByRole("button", { name: "AI 问答" });
		expect(trigger.textContent).toBe("AI");
		expect(trigger.getAttribute("data-above-comment-dock")).toBe("true");
		expect(trigger.style.bottom).toContain("76px");

		fireEvent.click(trigger);
		expect(nav.navigate).toHaveBeenCalledWith({ to: "/chat" });
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

describe("ChatWidget 会话衔接与全屏", () => {
	it("游客有活动会话时全屏带会话 id 跳 /chat?c=<id>", async () => {
		mockFetchStream();
		seedGuestConversation("conv-x", "已有会话", "回答X");
		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => expect(screen.getByText("已有会话")).toBeTruthy());
		await waitFor(() => expect(screen.getByText("回答X")).toBeTruthy());

		fireEvent.click(screen.getByRole("button", { name: "全屏" }));
		expect(nav.navigate).toHaveBeenCalledWith({
			to: "/chat",
			search: { c: "conv-x" },
		});
	});

	it("没有当前会话时全屏跳 /chat 不带 c", async () => {
		mockFetchStream();
		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		fireEvent.click(screen.getByRole("button", { name: "全屏" }));
		expect(nav.navigate).toHaveBeenCalledWith({ to: "/chat" });
	});

	it("游客在面板完成一轮：localStorage 写入会话且 /chat 同源可读", async () => {
		const calls = mockFetchStream();
		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		await waitFor(() =>
			expect(screen.getByText("游客还能问喵喵 20/20 次喵～")).toBeTruthy(),
		);
		const input = screen.getByLabelText("输入问题");
		fireEvent.change(input, { target: { value: "悬浮面板提问" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(screen.getByText("新回答")).toBeTruthy());
		await waitFor(() =>
			expect(screen.getByText("游客还能问喵喵 19/20 次喵～")).toBeTruthy(),
		);
		expect(calls.some((c) => c.url === "/api/chat/stream")).toBe(true);

		const stored = JSON.parse(window.localStorage.getItem(GUEST_STORAGE_KEY)!);
		expect(stored.conversations).toHaveLength(1);
		expect(stored.activeId).toBe(stored.conversations[0].id);
		expect(stored.conversations[0].messages).toHaveLength(2);
		expect(stored.conversations[0].messages[1].content).toBe("新回答");
	});

	it("登录用户在面板新建会话：走服务端 create，全屏带新会话 id", async () => {
		auth.session = { user: { id: "u1" } };
		const calls = mockFetchStream();
		const created = {
			id: "conv-new",
			title: "新对话",
			createdAt: "2026-01-04T00:00:00.000Z",
			updatedAt: "2026-01-04T00:00:00.000Z",
		};
		bff.list
			.mockReset()
			.mockResolvedValueOnce({ items: [], nextCursor: null })
			.mockResolvedValue({ items: [created], nextCursor: null });
		bff.create.mockReset().mockResolvedValue(created);

		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		const input = screen.getByLabelText("输入问题");
		fireEvent.change(input, { target: { value: "登录用户提问" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(screen.getByText("新回答")).toBeTruthy());

		expect(bff.create).toHaveBeenCalledTimes(1);
		const streamCall = calls.find((c) => c.url === "/api/chat/stream")!;
		const body = JSON.parse(String(streamCall.init?.body));
		expect(body.conversationId).toBe("conv-new");
		await waitFor(() =>
			expect(bff.list.mock.calls.length).toBeGreaterThanOrEqual(2),
		);

		fireEvent.click(screen.getByRole("button", { name: "全屏" }));
		expect(nav.navigate).toHaveBeenCalledWith({
			to: "/chat",
			search: { c: "conv-new" },
		});
	});

	it("面板内流式出错：展示错误卡片并可重试成功", async () => {
		let streamCount = 0;
		globalThis.fetch = vi.fn(async (url: string) => {
			if (url === "/api/chat/quota") {
				return Response.json({ limit: 20, used: 0, remaining: 20 });
			}
			if (url === "/api/chat/stream") {
				streamCount += 1;
				if (streamCount === 1) {
					return Response.json(
						{
							code: "internal_error",
							message: "出了点问题，请稍后再试",
							requestId: "r1",
						},
						{ status: 500 },
					);
				}
				return sseResponse([
					`data: ${JSON.stringify({ type: "delta", text: "重试成功" })}\n\n`,
					`data: ${JSON.stringify({
						type: "done",
						reason: "stop",
						nextHistory: [],
						elapsedMs: 10,
						guestQuota: { limit: 20, used: 1, remaining: 19 },
					})}\n\n`,
				]);
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		const input = screen.getByLabelText("输入问题");
		fireEvent.change(input, { target: { value: "会失败的提问" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain(
				"呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～",
			),
		);
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await waitFor(() => expect(screen.getByText("重试成功")).toBeTruthy());
	});

	it("生成中点全屏：先停止本轮（abort）再带会话 id 跳转", async () => {
		let signal: AbortSignal | undefined;
		globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/chat/quota") {
				return Response.json({ limit: 20, used: 0, remaining: 20 });
			}
			if (url === "/api/chat/stream") {
				signal = init?.signal ?? undefined;
				const encoder = new TextEncoder();
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`data: ${JSON.stringify({ type: "delta", text: "部分回答" })}\n\n`,
							),
						);
						init?.signal?.addEventListener("abort", () => {
							controller.error(new DOMException("Aborted", "AbortError"));
						});
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		render(<ChatWidget />);
		fireEvent.click(screen.getByRole("button", { name: "AI 问答" }));
		await waitFor(() => screen.getByRole("dialog"));
		const input = screen.getByLabelText("输入问题");
		fireEvent.change(input, { target: { value: "生成中的提问" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "全屏" }));
		await waitFor(() => expect(nav.navigate).toHaveBeenCalled());
		expect(signal?.aborted).toBe(true);
		const target = nav.navigate.mock.calls[0][0];
		expect(target.to).toBe("/chat");
		expect(typeof target.search?.c).toBe("string");
	});
});
