// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { PublicUserPage } from "@web/pages/user/$userId";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetPublicUserLikes = vi.fn();
const mockGetPublicUserTopicFavorites = vi.fn();
const mockGetPublicUserGameFolders = vi.fn();
const mockGetPublicUserGameFavorites = vi.fn();

vi.mock("@web/server/users", () => ({
	getPublicUserProfile: vi.fn(),
	getPublicUserLikes: (...args: unknown[]) => mockGetPublicUserLikes(...args),
	getPublicUserTopicFavorites: (...args: unknown[]) =>
		mockGetPublicUserTopicFavorites(...args),
	getPublicUserGameFolders: (...args: unknown[]) =>
		mockGetPublicUserGameFolders(...args),
	getPublicUserGameFavorites: (...args: unknown[]) =>
		mockGetPublicUserGameFavorites(...args),
}));

vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: null, isPending: false }),
}));

vi.mock("@web/lib/nav", () => ({
	Link: ({ children, ...rest }: { children?: React.ReactNode }) => (
		<a {...rest}>{children}</a>
	),
	useRouter: () => ({}),
}));

vi.mock("@web/components/user/ProfileMenu/AvatarEditor", () => ({
	default: () => <div data-testid="avatar-readonly" />,
}));

describe("/user/$userId 公开浏览页", () => {
	beforeEach(() => {
		window.history.replaceState(
			null,
			"",
			"/user/u2?tab=favorites&favType=games&folderId=7",
		);
		mockGetPublicUserLikes.mockResolvedValue({
			topics: [],
			total: 0,
			totalPages: 0,
		});
		mockGetPublicUserTopicFavorites.mockResolvedValue({
			topics: [],
			total: 0,
			totalPages: 0,
		});
		mockGetPublicUserGameFolders.mockResolvedValue({
			folders: [
				{
					id: 7,
					name: "年度必玩",
					isDefault: false,
					count: 1,
					coverUrl: null,
					createdAt: null,
				},
			],
			totalGames: 1,
		});
		mockGetPublicUserGameFavorites.mockResolvedValue({
			games: [
				{
					id: "v42",
					olang: "ja",
					titles: [{ lang: "zh-Hans", title: "纯爱神作", official: true }],
					images: null,
					favoritedAt: null,
				},
			],
			total: 1,
			page: 1,
			limit: 12,
			totalPages: 1,
			folder: { id: 7, name: "年度必玩", isDefault: false },
		});
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("只展示收藏与喜欢，不暴露个人资料/安全/个性设置，并直达分享的收藏夹", async () => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		render(
			<QueryClientProvider client={client}>
				<PublicUserPage
					profile={{
						id: "u2",
						name: "绫波",
						image: null,
						createdAt: "2026-01-01T00:00:00.000Z",
						stats: {
							likesCount: 2,
							topicFavoritesCount: 1,
							gameFavoritesCount: 1,
						},
					}}
					gameFolders={{
						folders: [
							{
								id: 7,
								name: "年度必玩",
								isDefault: false,
								count: 1,
								coverUrl: null,
								createdAt: null,
							},
						],
						totalGames: 1,
					}}
					gameFavorites={{
						games: [
							{
								id: "v42",
								olang: "ja",
								titles: [
									{ lang: "zh-Hans", title: "纯爱神作", official: true },
								],
								images: null,
								favoritedAt: null,
							},
						],
						total: 1,
						page: 1,
						limit: 12,
						totalPages: 1,
						folder: { id: 7, name: "年度必玩", isDefault: false },
					}}
					search={{
						tab: "favorites",
						favType: "games",
						folderId: 7,
						page: 1,
					}}
				/>
			</QueryClientProvider>,
		);

		expect(await screen.findByText("纯爱神作")).toBeTruthy();
		// 仅展示收藏与喜欢
		expect(screen.getByRole("tab", { name: /收藏/ })).toBeTruthy();
		expect(screen.getByRole("tab", { name: /喜欢/ })).toBeTruthy();
		// 不展示私密管理页签
		expect(screen.queryByRole("tab", { name: "个人资料" })).toBeNull();
		expect(screen.queryByRole("tab", { name: "安全" })).toBeNull();
		expect(screen.queryByRole("tab", { name: "个性设置" })).toBeNull();
		// 分享按钮可见，但不可重命名/删除
		expect(screen.getByRole("button", { name: "分享" })).toBeTruthy();
		expect(screen.queryByText("重命名")).toBeNull();
		expect(screen.queryByText("删除")).toBeNull();
	});

	it("兼容 Eden Treaty 返回的 Date 类型 createdAt，并支持收藏夹切换写入历史与 popstate 返回", async () => {
		window.history.replaceState(
			null,
			"",
			"/user/u2?tab=favorites&favType=games",
		);
		const pushSpy = vi.spyOn(window.history, "pushState");
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		render(
			<QueryClientProvider client={client}>
				<PublicUserPage
					profile={{
						id: "u2",
						name: "绫波",
						image: null,
						createdAt: new Date(
							"2026-01-01T00:00:00.000Z",
						) as unknown as string,
						stats: {
							likesCount: 0,
							topicFavoritesCount: 0,
							gameFavoritesCount: 1,
						},
					}}
					gameFolders={{
						folders: [
							{
								id: 7,
								name: "年度必玩",
								isDefault: false,
								count: 1,
								coverUrl: null,
								createdAt: null,
							},
						],
						totalGames: 1,
					}}
					search={{
						tab: "favorites",
						favType: "games",
						folderId: undefined,
						page: 1,
					}}
				/>
			</QueryClientProvider>,
		);

		// Date 类型 createdAt 正常格式化展示
		expect(screen.getByText("加入于 2026-01-01")).toBeTruthy();

		// 点击进入收藏夹 → pushState 写入历史记录
		const folderBtn = await screen.findByText("年度必玩");
		fireEvent.click(folderBtn.closest("button")!);

		await waitFor(() => {
			expect(window.location.search).toContain("folderId=7");
			expect(pushSpy).toHaveBeenCalled();
		});

		// 模拟浏览器后退（URL 回到无 folderId 并触发 popstate）
		window.history.replaceState(
			null,
			"",
			"/user/u2?tab=favorites&favType=games",
		);
		fireEvent(window, new PopStateEvent("popstate"));

		await waitFor(() => {
			expect(screen.queryByRole("button", { name: "分享" })).toBeNull();
		});
		pushSpy.mockRestore();
	});
});
