// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { UserPage } from "@web/pages/user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 回归测试：/user 的页签必须能在**不触发页面导航**的前提下切换。
 * 同时覆盖：
 * - 个性设置页签与 R18 开关
 * - 收藏页多收藏夹列表、面包屑与进入收藏夹后标题动态变更 + 三点菜单（分享/重命名/删除）
 */

const mockGetGameFavoriteFolders = vi.fn();
const mockGetUserGameFavorites = vi.fn();
const mockRemoveGameFromFavoriteFolder = vi.fn();
const mockRenameGameFavoriteFolder = vi.fn();
const mockDeleteGameFavoriteFolder = vi.fn();
const mockGetUserPreferences = vi.fn();
const mockUpdateUserPreferences = vi.fn();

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
	renameGameFavoriteFolder: (...args: unknown[]) =>
		mockRenameGameFavoriteFolder(...args),
	deleteGameFavoriteFolder: (...args: unknown[]) =>
		mockDeleteGameFavoriteFolder(...args),
}));

vi.mock("@web/server/users", () => ({
	getUserPreferences: (...args: unknown[]) => mockGetUserPreferences(...args),
	updateUserPreferences: (...args: unknown[]) =>
		mockUpdateUserPreferences(...args),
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
				preferences={{ showR18: false }}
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
		mockRenameGameFavoriteFolder.mockResolvedValue({
			id: 2,
			name: "改名后的收藏夹",
			isDefault: false,
			createdAt: null,
		});
		mockDeleteGameFavoriteFolder.mockResolvedValue({
			deleted: true,
			folderId: 2,
		});
		mockGetUserPreferences.mockResolvedValue({ showR18: false });
		mockUpdateUserPreferences.mockResolvedValue({ showR18: true });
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

	it("点「个性设置」展示账户级 R18 开关并持久化保存", async () => {
		renderPage();

		fireEvent.click(screen.getByRole("tab", { name: "个性设置" }));
		expect(new URLSearchParams(window.location.search).get("tab")).toBe(
			"preferences",
		);

		const toggle = await screen.findByRole("switch", {
			name: "R18 内容显示开关",
		});
		expect(toggle.getAttribute("aria-checked")).toBe("false");

		fireEvent.click(toggle);
		await waitFor(() => {
			expect(mockUpdateUserPreferences).toHaveBeenCalledWith({
				data: { showR18: true },
			});
		});
		expect(toggle.getAttribute("aria-checked")).toBe("true");
	});

	it("切回「个人资料」时把默认 tab 从地址栏剥掉", () => {
		window.history.replaceState(null, "", "/user?tab=security");
		renderPage({ tab: "security", page: 1 });

		fireEvent.click(screen.getByRole("tab", { name: "个人资料" }));

		expect(screen.getByText("panel-profile")).toBeTruthy();
		expect(new URLSearchParams(window.location.search).has("tab")).toBe(false);
	});

	it("进入收藏夹后标题动态变为收藏夹名，并展示三点菜单（分享/重命名/删除）", async () => {
		const writeText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});

		mockGetGameFavoriteFolders.mockResolvedValue({
			folders: [
				{
					id: 2,
					name: "神作合集",
					isDefault: false,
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
			folder: { id: 2, name: "神作合集", isDefault: false },
		});

		window.history.replaceState(null, "", "/user?tab=favorites");
		renderPage({ tab: "favorites", page: 1 });

		expect(screen.getAllByText("我的收藏").length).toBeGreaterThan(0);

		fireEvent.click(screen.getByRole("tab", { name: /游戏/ }));
		expect(await screen.findByText("神作合集")).toBeTruthy();

		fireEvent.click(screen.getByText("神作合集"));
		expect(await screen.findByText("测试作品")).toBeTruthy();
		expect(new URLSearchParams(window.location.search).get("folderId")).toBe(
			"2",
		);

		// 标题栏不再显示「我的收藏」，而是动态显示当前收藏夹名
		expect(screen.queryByText("我的收藏")).toBeNull();
		expect(screen.getByRole("button", { name: "收藏夹更多操作" })).toBeTruthy();

		// 点击三点菜单并点「分享」，电脑端直接复制用户公开收藏夹链接
		fireEvent.click(screen.getByRole("button", { name: "收藏夹更多操作" }));
		expect(await screen.findByText("分享")).toBeTruthy();
		expect(screen.getByText("重命名")).toBeTruthy();
		expect(screen.getByText("删除")).toBeTruthy();

		fireEvent.click(screen.getByText("分享"));
		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith(
				`${window.location.origin}/user/u1?tab=favorites&favType=games&folderId=2`,
			);
		});

		// 点击面包屑返回收藏夹列表，标题恢复「我的收藏」
		fireEvent.click(screen.getByRole("button", { name: "游戏收藏夹" }));
		expect(new URLSearchParams(window.location.search).has("folderId")).toBe(
			false,
		);
		expect(screen.getAllByText("我的收藏").length).toBeGreaterThan(0);
	});
});
