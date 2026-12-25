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
import { GUEST_STORAGE_KEY } from "./chat-history-store";
import { ChatPage } from "./chat-page";

const auth = vi.hoisted(() => ({
	session: null as { user?: { id: string } } | null,
}));

vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: auth.session, isPending: false }),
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
	auth.session = null;
	bff.list
		.mockReset()
		.mockResolvedValue({ items: [convA, convB], nextCursor: null });
	bff.get
		.mockReset()
		.mockImplementation(async ({ data }: { data: { id: string } }) => {
			if (data.id === convA.id) {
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
			if (data.id === convB.id) {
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
			}
			const error = Object.assign(new Error("会话不存在"), { status: 404 });
			throw error;
		});
	globalThis.fetch = vi.fn(async (url: string) => {
		if (url === "/api/chat/quota") {
			return Response.json({ limit: 20, used: 0, remaining: 20 });
		}
		return new Response("not found", { status: 404 });
	}) as unknown as typeof fetch;
});

afterEach(() => {
	cleanup();
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
	window.history.replaceState({}, "", "/");
});

function seedGuest() {
	const now = "2026-02-01T00:00:00.000Z";
	window.localStorage.setItem(
		GUEST_STORAGE_KEY,
		JSON.stringify({
			version: 1,
			activeId: "conv-other",
			conversations: [
				{
					id: "conv-other",
					title: "活动会话",
					createdAt: now,
					updatedAt: "2026-02-02T00:00:00.000Z",
					messages: [
						{
							id: "o1",
							seq: 1,
							role: "assistant",
							content: "其他回答",
							createdAt: now,
						},
					],
				},
				{
					id: "conv-target",
					title: "指定会话",
					createdAt: now,
					updatedAt: now,
					messages: [
						{
							id: "t1",
							seq: 1,
							role: "assistant",
							content: "目标回答",
							createdAt: now,
						},
					],
				},
			],
		}),
	);
}

describe("/chat?c=<id> 初始化", () => {
	it("游客：localStorage 存在该会话时选中 c 指定会话", async () => {
		seedGuest();
		window.history.replaceState({}, "", "/chat?c=conv-target");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("目标回答")).toBeTruthy());
		expect(screen.queryByText("其他回答")).toBeNull();
	});

	it("游客：c 不存在时忽略并回落到既有 activeId，同时同步路由参数", async () => {
		seedGuest();
		window.history.replaceState({}, "", "/chat?c=missing-id");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("其他回答")).toBeTruthy());
		expect(window.location.search).toBe("?c=conv-other");
	});

	it("游客：切换会话与新建对话时同步更新 ?c= 路由参数", async () => {
		seedGuest();
		window.history.replaceState({}, "", "/chat?c=conv-other");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("其他回答")).toBeTruthy());

		fireEvent.click(screen.getByText("指定会话"));
		await waitFor(() => expect(screen.getByText("目标回答")).toBeTruthy());
		expect(window.location.search).toBe("?c=conv-target");

		fireEvent.click(screen.getAllByRole("button", { name: "新对话" })[0]);
		await waitFor(() => expect(window.location.search).toBe(""));
	});

	it("登录用户：c 命中服务端会话时选中它", async () => {
		auth.session = { user: { id: "u1" } };
		window.history.replaceState({}, "", "/chat?c=conv-bbbb");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答B")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledWith({ data: { id: "conv-bbbb" } });
		expect(screen.queryByText("回答A")).toBeNull();
		expect(window.location.search).toBe("?c=conv-bbbb");
	});

	it("登录用户：c 不存在/越权（404）时忽略并回落列表第一项，同时同步路由参数", async () => {
		auth.session = { user: { id: "u1" } };
		window.history.replaceState({}, "", "/chat?c=someone-elses-id");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledWith({ data: { id: "someone-elses-id" } });
		expect(bff.get).toHaveBeenCalledWith({ data: { id: "conv-aaaa" } });
		expect(window.location.search).toBe("?c=conv-aaaa");
	});

	it("登录用户：切换会话与新建对话时同步更新 ?c= 路由参数", async () => {
		auth.session = { user: { id: "u1" } };
		window.history.replaceState({}, "", "/chat?c=conv-aaaa");
		render(<ChatPage />);
		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());

		fireEvent.click(screen.getByText("校园日常"));
		await waitFor(() => expect(screen.getByText("回答B")).toBeTruthy());
		expect(window.location.search).toBe("?c=conv-bbbb");

		fireEvent.click(screen.getAllByRole("button", { name: "新对话" })[0]);
		await waitFor(() => expect(window.location.search).toBe(""));
	});
});
