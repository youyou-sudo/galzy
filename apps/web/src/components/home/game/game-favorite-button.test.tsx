// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameFavoriteButton } from "./game-favorite-button";

const mockGetGameFavoriteStatus = vi.fn();
const mockToggleGameFavorite = vi.fn();
const mockUseAuthSession = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock("@web/server/game", () => ({
	getGameFavoriteStatus: (...args: unknown[]) =>
		mockGetGameFavoriteStatus(...args),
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

function renderButton(gameId = "v17") {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	client.setQueryData(["gameFavoriteStatus", gameId], {
		gameId,
		favorited: false,
		favoriteCount: 3,
	});
	return render(
		<QueryClientProvider client={client}>
			<GameFavoriteButton gameId={gameId} />
		</QueryClientProvider>,
	);
}

describe("GameFavoriteButton 乐观更新", () => {
	it("点击收藏后立即乐观翻转为已收藏与 +1，接口返回后收敛", async () => {
		mockUseAuthSession.mockReturnValue({
			data: { user: { id: "u1" } },
			isPending: false,
		});

		let resolveToggle!: (value: {
			gameId: string;
			favorited: boolean;
			favoriteCount: number;
		}) => void;
		mockToggleGameFavorite.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveToggle = resolve;
				}),
		);

		renderButton("v17");
		const btn = screen.getByRole("button", { name: /收藏/ });
		expect(btn.getAttribute("aria-pressed")).toBe("false");
		expect(btn.textContent).toContain("3");

		fireEvent.click(btn);

		// 接口尚未返回，UI 已立即乐观更新
		expect(btn.getAttribute("aria-pressed")).toBe("true");
		expect(btn.textContent).toContain("已收藏");
		expect(btn.textContent).toContain("4");

		resolveToggle({ gameId: "v17", favorited: true, favoriteCount: 4 });
		await vi.waitFor(() => {
			expect(mockToastSuccess).toHaveBeenCalled();
		});
		expect(btn.getAttribute("aria-pressed")).toBe("true");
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
		// 先乐观更新
		expect(btn.getAttribute("aria-pressed")).toBe("true");

		// 失败后自动回滚
		await vi.waitFor(() => {
			expect(mockToastError).toHaveBeenCalled();
			expect(btn.getAttribute("aria-pressed")).toBe("false");
			expect(btn.textContent).toContain("3");
		});
	});
});
