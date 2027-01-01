// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UserPage } from "@web/pages/user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 回归测试：/user 的页签必须能在**不触发页面导航**的前提下切换。
 * 同时覆盖收藏页多收藏夹列表、面包屑与进入收藏夹查看游戏的流程。
 */

const mockGetGameFavoriteFolders = vi.fn();
const mockGetUserGameFavorites = vi.fn();
const mockRemoveGameFromFavoriteFolder = vi.fn();

vi.mock("@web/server/topics", () => ({
	getUserFavorites: vi.fn(async () => ({
		topics: [],
		total: 0,
		totalPages: 0,
	})),
	getUserLikes: vi.fn(async () => ({ topics: [], total: 0, totalPages: 0 })),
}));

vi.mock("@web/server/game", () => ({
	getGameFavoriteFolders: (...args: unknown[]) =>
		mockGetGameFavoriteFolders(...args),
	getUserGameFavorites: (...args: unknown[]) =>
		mockGetUserGameFavorites(...args),
	removeGameFromFavoriteFolder: (...args: unknown[]) =>
		mockRemoveGameFromFavoriteFolder(...args),
}));

vi.mock("@web/server/auth/auth-client", () => ({
	authClient: { useSession: () => ({ data: undefined, refetch: () => {} }) },
}));

vi.mock("@web/server/auth/auth.functions", () => ({
	getSession: vi.fn(async () => null),
	listAccounts: vi.fn(async () => ({ data: [], error: null })),
}));

vi.mock("@web/lib/nav", () => ({
	Link: ({ children, ...rest }: { children?: React.ReactNode }) => (
		<a {...rest}>{children}</a>
	),
	useRouter: () => ({}),
	redirect: () => {
		throw new Error("redirect in render");
	},
}));

vi.mock("@web/components/user/ProfileMenu/AvatarEditor", () => ({
	default: () => <div data-testid="avatar-editor" />,
}));

vi.mock("@web/components/user/ProfileMenu/ProfileTab", () => ({
	default: () => <div>panel-profile</div>,
}));

vi.mock("@web/components/user/ProfileMenu/SecurityTab", () => ({
	default: () => <div>panel-security</div>,
}));

const EMPTY_LIST = { topics: [], total: 0, totalPages: 0 };

function renderPage(
	search: { tab: string; page: number; favType?: string; folderId?: number } = {
		tab: "profile",
		page: 1,
	},
) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<UserPage
				session={
					{
						user: {
							id: "u1",
							name: "小忧忧",
							email: "u1@example.com",
							image: null,
						},
					} as never
				}
				accounts={[] as never}
				favorites={EMPTY_LIST as never}
				likes={EMPTY_LIST as never}
				search={search as never}
			/>
		</QueryClientProvider>,
	);
}

describe("/user 页签", () => {
	beforeEach(() => {
		window.history.replaceState(null, "", "/user?tab=profile");
		mockGetGameFavoriteFolders.mockResolvedValue({
			folders: [],
			totalGames: 0,
		});
		mockGetUserGameFavorites.mockResolvedValue({
			games: [],
			total: 0,
			page: 1,
			limit: 12,
			totalPages: 0,
			folder: null,
		});
		mockRemoveGameFromFavoriteFolder.mockResolvedValue({
			removed: true,
			folderId: 1,
			gameId: "v17",
		});
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("点「安全」立即切到安全设置面板，并把 tab 写进地址栏", () => {
		renderPage();
		expect(screen.getByText("panel-profile")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "安全" }));

		expect(screen.getByText("panel-security")).toBeTruthy();
		expect(screen.queryByText("panel-profile")).toBeNull();
		expect(new URLSearchParams(window.location.search).get("tab")).toBe(
			"security",
		);
	});

	it("切回「个人资料」时把默认 tab 从地址栏剥掉", () => {
		window.history.replaceState(null, "", "/user?tab=security");
		renderPage({ tab: "security", page: 1 });

		fireEvent.click(screen.getByRole("tab", { name: "个人资料" }));

		expect(screen.getByText("panel-profile")).toBeTruthy();
		expect(new URLSearchParams(window.location.search).has("tab")).toBe(false);
	});

	it("进入「收藏」→「游戏」优先展示收藏夹列表并支持面包屑返回", async () => {
		mockGetGameFavoriteFolders.mockResolvedValue({
			folders: [
				{
					id: 1,
					name: "默认收藏夹",
					isDefault: true,
					count: 1,
					coverUrl: null,
					createdAt: null,
				},
			],
			totalGames: 1,
		});
		mockGetUserGameFavorites.mockResolvedValue({
			games: [
				{
					id: "v17",
					olang: "ja",
					titles: [{ lang: "zh-Hans", title: "测试作品", official: true }],
					images: null,
				},
			],
			total: 1,
			page: 1,
			limit: 12,
			totalPages: 1,
			folder: { id: 1, name: "默认收藏夹", isDefault: true },
		});

		window.history.replaceState(null, "", "/user?tab=favorites");
		renderPage({ tab: "favorites", page: 1 });

		expect(screen.getByText("还没有收藏任何帖子")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: /游戏/ }));

		expect(await screen.findByText("默认收藏夹")).toBeTruthy();
		expect(new URLSearchParams(window.location.search).get("favType")).toBe(
			"games",
		);

		fireEvent.click(screen.getByText("默认收藏夹"));
		expect(await screen.findByText("测试作品")).toBeTruthy();
		expect(new URLSearchParams(window.location.search).get("folderId")).toBe(
			"1",
		);

		// 点击面包屑返回收藏夹列表
		fireEvent.click(screen.getByRole("button", { name: "游戏收藏夹" }));
		expect(new URLSearchParams(window.location.search).has("folderId")).toBe(
			false,
		);
	});
});
