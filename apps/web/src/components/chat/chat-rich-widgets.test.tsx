// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatAssistantMessage } from "./chat-assistant-message";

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

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		error: vi.fn(),
		success: vi.fn(),
	}),
}));

const mockDwAcConst = vi.fn(async () => ({
	success: true,
	raw_url: "https://cdn.example.com/signed/clannad.7z",
}));

vi.mock("@web/server/game", () => ({
	dwAcConst: (...args: unknown[]) => mockDwAcConst(...(args as [])),
}));

afterEach(cleanup);

describe("ChatAssistantMessage 富交互卡片与步骤折叠栏", () => {
	it("渲染「共运行 N 步」折叠栏，并在首段导语后插入热门标签周榜卡片", () => {
		render(
			<ChatAssistantMessage
				question="热门标签有哪些"
				onRetry={() => {}}
				item={{
					id: "a1",
					role: "assistant",
					status: "done",
					text: "本周热门标签榜如下：\n\n排名靠前的标签主要是 角色扮演游戏(RPG)、拔作 和 3D作品 等。",
					statusLines: [
						{
							id: "s1",
							tool: "get_tag_rankings",
							label: "查询热门标签（周榜）",
						},
					],
					sources: [],
					tagRanking: {
						kind: "tag_ranking",
						title: "热门标签",
						period: "week",
						periodLabel: "周榜",
						items: [
							{ rank: 1, id: "g1", name: "战略模拟游戏(SLG)", views: 41200 },
							{ rank: 2, id: "g2", name: "角色扮演游戏(RPG)", views: 39046 },
						],
					},
				}}
			/>,
		);

		const stepBtn = screen.getByRole("button", { name: /喵喵一共查了 1 步/ });
		expect(stepBtn).toBeTruthy();
		fireEvent.click(stepBtn);
		expect(screen.getByText("查询热门标签（周榜）")).toBeTruthy();

		expect(screen.getByText("热门标签")).toBeTruthy();
		expect(screen.getByText("周榜")).toBeTruthy();
		expect(screen.getByText("39,046")).toBeTruthy();
		const tagLinks = screen.getAllByRole("link", {
			name: /角色扮演游戏\(RPG\)/,
		});
		expect(tagLinks.length).toBe(2);
		for (const link of tagLinks) {
			expect(link.getAttribute("href")).toBe("/tags/g2");
		}
	});

	it("渲染可视化文件下载卡片，点击下载按钮请求签名直链并打开下载", async () => {
		const openSpy = vi
			.spyOn(window, "open")
			.mockImplementation(() => null as unknown as Window);

		render(
			<ChatAssistantMessage
				question="CLANNAD 下载"
				onRetry={() => {}}
				item={{
					id: "a2",
					role: "assistant",
					status: "done",
					text: "已为你找到 [CLANNAD](/v4) 的可下载资源：\n\n直接点击下方按钮即可下载。",
					statusLines: [
						{
							id: "s2",
							tool: "get_game_downloads",
							label: "获取下载文件：CLANNAD",
						},
					],
					sources: [],
					downloads: {
						kind: "game_downloads",
						title: "资源下载",
						games: [
							{
								gameId: "v4",
								title: "CLANNAD",
								url: "/v4",
								files: [
									{
										hash: "abc123",
										name: "CLANNAD_HD_CN.7z",
										path: "/Games/[vndb-v4]/CLANNAD_HD_CN.7z",
										size: 1024 * 1024 * 512,
										sizeText: "512.0MB",
									},
								],
							},
						],
					},
				}}
			/>,
		);

		expect(screen.getByText("资源下载")).toBeTruthy();
		expect(screen.getByText("CLANNAD_HD_CN.7z")).toBeTruthy();
		expect(screen.getByText("512.0MB")).toBeTruthy();

		const downloadBtn = screen.getByRole("button", { name: /下载/ });
		fireEvent.click(downloadBtn);

		await vi.waitFor(() => {
			expect(mockDwAcConst).toHaveBeenCalledWith({
				data: {
					path: "/Games/[vndb-v4]/CLANNAD_HD_CN.7z",
					game_id: "v4",
				},
			});
			expect(openSpy).toHaveBeenCalledWith(
				"https://cdn.example.com/signed/clannad.7z",
				"_blank",
				"noopener,noreferrer",
			);
		});

		openSpy.mockRestore();
	});
});
