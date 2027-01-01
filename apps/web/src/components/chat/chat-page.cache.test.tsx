// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { chatQueryKeys } from "./chat-query-keys";

const auth = vi.hoisted(() => ({
	session: { user: { id: "u1" } } as { user?: { id: string } } | null,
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

function createTestQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				retry: false,
			},
		},
	});
}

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
	auth.session = { user: { id: "u1" } };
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
	globalThis.fetch = vi.fn(async () => new Response("ok")) as unknown as typeof fetch;
});

afterEach(() => {
	cleanup();
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
	window.history.replaceState({}, "", "/");
});

describe("ChatPage TanStack Query 会话缓存", () => {
	it("切换已加载过的会话时直接命中缓存，不出现加载骨架且不重复请求", async () => {
		const queryClient = createTestQueryClient();
		const { container } = render(
			<QueryClientProvider client={queryClient}>
				<ChatPage />
			</QueryClientProvider>,
		);

		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByText("校园日常"));
		await waitFor(() => expect(screen.getByText("回答B")).toBeTruthy());
		expect(bff.get).toHaveBeenCalledTimes(2);

		// 切回已缓存的会话 A：立即渲染，无 animate-pulse 骨架且不额外请求
		fireEvent.click(screen.getByText("时间循环"));
		expect(screen.getByText("回答A")).toBeTruthy();
		expect(container.querySelector(".animate-pulse")).toBeNull();
		expect(bff.get).toHaveBeenCalledTimes(2);
	});

	it("离开聊天页再返回（模拟点进游戏详情后返回）直接从缓存恢复侧栏与消息，无加载态", async () => {
		const queryClient = createTestQueryClient();
		const first = render(
			<QueryClientProvider client={queryClient}>
				<ChatPage />
			</QueryClientProvider>,
		);

		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		expect(window.location.search).toBe("?c=conv-aaaa");
		expect(bff.list).toHaveBeenCalledTimes(1);
		expect(bff.get).toHaveBeenCalledTimes(1);

		// 卸载聊天页（模拟 SPA 跳转游戏详情页）
		first.unmount();

		// 重新挂载聊天页（返回 /chat?c=conv-aaaa）：首帧直接展示侧栏与消息，无加载态
		const second = render(
			<QueryClientProvider client={queryClient}>
				<ChatPage />
			</QueryClientProvider>,
		);

		expect(screen.getAllByText("时间循环").length).toBeGreaterThanOrEqual(1);
		expect(screen.getByText("校园日常")).toBeTruthy();
		expect(screen.getByText("回答A")).toBeTruthy();
		expect(second.container.querySelector(".animate-pulse")).toBeNull();

		// 仍在 staleTime 内，不重复触发网络请求
		await waitFor(() => expect(bff.list).toHaveBeenCalledTimes(1));
		expect(bff.get).toHaveBeenCalledTimes(1);
	});

	it("列表 metadata 更新时间变新时：先秒开旧缓存（无加载态），再后台静默刷新最新消息", async () => {
		const queryClient = createTestQueryClient();
		const { container } = render(
			<QueryClientProvider client={queryClient}>
				<ChatPage />
			</QueryClientProvider>,
		);

		await waitFor(() => expect(screen.getByText("回答A")).toBeTruthy());
		fireEvent.click(screen.getByText("校园日常"));
		await waitFor(() => expect(screen.getByText("回答B")).toBeTruthy());

		// 模拟远端 convA 有新消息（列表里的 updatedAt 变新）
		const updatedConvA = {
			...convA,
			updatedAt: "2026-01-05T00:00:00.000Z",
		};
		queryClient.setQueryData(chatQueryKeys.conversations("u1"), [
			updatedConvA,
			convB,
		]);
		let resolveRefresh!: (value: unknown) => void;
		bff.get.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveRefresh = resolve;
				}),
		);

		// 切回 /chat?c=conv-aaaa 重新挂载，验证秒开旧缓存 + 后台静默刷新
		cleanup();
		window.history.replaceState({}, "", "/chat?c=conv-aaaa");
		const remount = render(
			<QueryClientProvider client={queryClient}>
				<ChatPage />
			</QueryClientProvider>,
		);

		// 立即看到缓存中的旧回答 A，且无加载骨架
		expect(screen.getByText("回答A")).toBeTruthy();
		expect(remount.container.querySelector(".animate-pulse")).toBeNull();
		expect(container).toBeTruthy();

		// 等待后台静默刷新真正发起请求
		await waitFor(() => expect(typeof resolveRefresh).toBe("function"));

		// 后台请求返回后静默更新为新内容
		resolveRefresh({
			conversation: updatedConvA,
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
					content: "回答A-最新",
					createdAt: "2026-01-05T00:00:00.000Z",
					finishReason: "stop",
					sources: null,
				},
			],
			hasMore: false,
		});

		await waitFor(() => expect(screen.getByText("回答A-最新")).toBeTruthy());
	});
});
