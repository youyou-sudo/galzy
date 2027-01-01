// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameFavoriteButton } from "./game-favorite-button";

const mockGetGameFavoriteStatus = vi.fn();
const mockGetGameFavoriteFolders = vi.fn();
const mockCreateGameFavoriteFolder = vi.fn();
const mockToggleGameFavorite = vi.fn();
const mockUseAuthSession = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock("@web/server/game", () => ({
	getGameFavoriteStatus: (...args: unknown[]) =>
		mockGetGameFavoriteStatus(...args),
	getGameFavoriteFolders: (...args: unknown[]) =>
		mockGetGameFavoriteFolders(...args),
	createGameFavoriteFolder: (...args: unknown[]) =>
		mockCreateGameFavoriteFolder(...args),
	toggleGameFavorite: (...args: unknown[]) => mockToggleGameFavorite(...args),
}));

vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => mockUseAuthSession(),
}));

vi.mock("sonner", () => ({
	toast: {
		success: (...args: unknown[]) => mockToastSuccess(...args),
		error: (...args: unknown[]) => mockToastError(...args),
	},
}));

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

function renderButton(
	gameId = "v17",
	initialStatus = {
		gameId,
		favorited: false,
		favoriteCount: 3,
		folderIds: [] as number[],
	},
) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	client.setQueryData(["gameFavoriteStatus", gameId], initialStatus);
	mockGetGameFavoriteStatus.mockResolvedValue(initialStatus);
	mockGetGameFavoriteFolders.mockResolvedValue({
		folders: [
			{
				id: 1,
				name: "默认收藏夹",
				isDefault: true,
				count: 2,
				coverUrl: null,
				createdAt: null,
			},
			{
				id: 2,
				name: "想玩的",
				isDefault: false,
				count: 1,
				coverUrl: null,
				createdAt: null,
			},
		],
		totalGames: 2,
	});
	return render(
		<QueryClientProvider client={client}>
			<GameFavoriteButton gameId={gameId} />
		</QueryClientProvider>,
	);
}

describe("GameFavoriteButton 多收藏夹模态框", () => {
	it("点击收藏弹出模态框并默认勾选「默认收藏夹」，确认后乐观更新", async () => {
		mockUseAuthSession.mockReturnValue({
			data: { user: { id: "u1" } },
			isPending: false,
		});

		let resolveToggle!: (value: {
			gameId: string;
			favorited: boolean;
			favoriteCount: number;
			folderIds: number[];
		}) => void;
		mockToggleGameFavorite.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveToggle = resolve;
				}),
		);

		renderButton("v17");
		const btn = screen.getByRole("button", { name: /收藏/ });
		fireEvent.click(btn);

		const defaultCheckbox = await screen.findByRole("checkbox", {
			name: /默认收藏夹/,
		});
		expect(defaultCheckbox.getAttribute("aria-checked")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "确认" }));

		// 接口尚未返回，UI 已立即乐观更新
		await vi.waitFor(() => {
			expect(btn.getAttribute("aria-pressed")).toBe("true");
			expect(btn.textContent).toContain("已收藏");
			expect(btn.textContent).toContain("4");
		});
		expect(mockToggleGameFavorite).toHaveBeenCalledWith({
			data: { id: "v17", folderIds: [1] },
		});

		resolveToggle({
			gameId: "v17",
			favorited: true,
			favoriteCount: 4,
			folderIds: [1],
		});
		await vi.waitFor(() => {
			expect(mockToastSuccess).toHaveBeenCalled();
		});
	});

	it("支持点击底部「新建收藏夹」后在确认时创建并收藏", async () => {
		mockUseAuthSession.mockReturnValue({
			data: { user: { id: "u1" } },
			isPending: false,
		});
		mockCreateGameFavoriteFolder.mockResolvedValueOnce({
			id: 9,
			name: "纯爱神作",
			isDefault: false,
			count: 0,
			coverUrl: null,
			createdAt: null,
		});
		mockToggleGameFavorite.mockResolvedValueOnce({
			gameId: "v17",
			favorited: true,
			favoriteCount: 4,
			folderIds: [1, 9],
		});

		renderButton("v17");
		fireEvent.click(screen.getByRole("button", { name: /收藏/ }));

		await screen.findByRole("checkbox", { name: /默认收藏夹/ });
		fireEvent.click(screen.getByRole("button", { name: /新建收藏夹/ }));

		const input = screen.getByPlaceholderText("输入新收藏夹名称…");
		fireEvent.change(input, { target: { value: "纯爱神作" } });
		fireEvent.click(screen.getByRole("button", { name: "确认" }));

		await vi.waitFor(() => {
			expect(mockCreateGameFavoriteFolder).toHaveBeenCalledWith({
				data: { name: "纯爱神作" },
			});
			expect(mockToggleGameFavorite).toHaveBeenCalledWith({
				data: { id: "v17", folderIds: [1, 9] },
			});
			expect(mockToastSuccess).toHaveBeenCalled();
		});
	});

	it("接口失败时回滚到收藏前的状态并提示错误", async () => {
		mockUseAuthSession.mockReturnValue({
			data: { user: { id: "u1" } },
			isPending: false,
		});
		mockToggleGameFavorite.mockRejectedValueOnce(new Error("network error"));

		renderButton("v17");
		const btn = screen.getByRole("button", { name: /收藏/ });
		fireEvent.click(btn);

		await screen.findByRole("checkbox", { name: /默认收藏夹/ });
		fireEvent.click(screen.getByRole("button", { name: "确认" }));

		await vi.waitFor(() => {
			expect(mockToastError).toHaveBeenCalled();
			expect(btn.getAttribute("aria-pressed")).toBe("false");
			expect(btn.textContent).toContain("3");
		});
	});
});
