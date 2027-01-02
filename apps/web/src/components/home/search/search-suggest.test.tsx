// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigateMock = vi.fn();

vi.mock("@web/lib/nav", () => ({
	useNavigate: () => navigateMock,
	useSearch: () => ({}),
}));

import SearchInput from "./Search";

describe("SearchInput 搜索关键词预测与 AI 搜索跳转", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		navigateMock.mockReset();
		fetchMock.mockReset();
		window.localStorage.clear();
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("点击搜索框后展示变暗遮罩、热门关键词、热门游戏与底部冻结 AI 搜索", async () => {
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({
				q: "",
				hotKeywords: ["柚子社", "纯爱"],
				games: [{ id: "v19073", title: "千恋万花", subtitle: "千恋＊万花" }],
				tags: [],
				producers: [],
			}),
		});

		render(<SearchInput />);
		const input = screen.getByRole("combobox");
		fireEvent.focus(input);

		expect(screen.getByTestId("search-backdrop")).toBeTruthy();
		expect(screen.getByTestId("search-suggest-panel")).toBeTruthy();
		expect(screen.getByTestId("search-suggest-scroll")).toBeTruthy();
		expect(screen.getByTestId("search-suggest-ai")).toBeTruthy();

		await waitFor(() => {
			expect(screen.getByText("大家都在搜")).toBeTruthy();
			expect(screen.getByText("游戏")).toBeTruthy();
			expect(screen.getByText("千恋万花")).toBeTruthy();
			expect(screen.getByText("柚子社")).toBeTruthy();
		});

		// 点击遮罩关闭面板并移除变暗背景
		fireEvent.mouseDown(screen.getByTestId("search-backdrop"));
		expect(screen.queryByTestId("search-backdrop")).toBeNull();
		expect(screen.queryByTestId("search-suggest-panel")).toBeNull();
	});

	it("输入关键词后顶部冻结显示 搜索 [关键词]，底部 AI 搜索跳转 /chat 新开对话发送", async () => {
		fetchMock.mockImplementation(async (url: string) => {
			if (url.includes("q=%E5%8D%83%E6%81%8B")) {
				return {
					ok: true,
					json: async () => ({
						q: "千恋",
						hotKeywords: ["千恋万花汉化"],
						games: [
							{ id: "v19073", title: "千恋万花", subtitle: "千恋＊万花" },
						],
						tags: [{ id: "g1", name: "纯爱" }],
						producers: [{ id: "p98", name: "ゆずソフト" }],
					}),
				};
			}
			return {
				ok: true,
				json: async () => ({
					q: "",
					hotKeywords: [],
					games: [],
					tags: [],
					producers: [],
				}),
			};
		});

		render(<SearchInput />);
		const input = screen.getByRole("combobox");
		fireEvent.focus(input);
		fireEvent.change(input, { target: { value: "千恋" } });

		const topBar = screen.getByTestId("search-suggest-top");
		expect(topBar.textContent).toContain("搜索");
		expect(topBar.textContent).toContain("[千恋]");

		await waitFor(() => {
			expect(screen.getByText("游戏")).toBeTruthy();
			expect(screen.getByText("标签")).toBeTruthy();
			expect(screen.getByText("社团")).toBeTruthy();
		});

		// 点击底部冻结的 AI 搜索 → 跳转 /chat?q=千恋&new=1
		const aiButton = screen
			.getByTestId("search-suggest-ai")
			.querySelector("button");
		expect(aiButton).toBeTruthy();
		fireEvent.click(aiButton!);

		expect(navigateMock).toHaveBeenCalledWith({
			to: "/chat",
			search: { q: "千恋", new: "1" },
		});
	});
});
