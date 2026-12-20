// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatSources } from "./chat-sources";

vi.mock("@web/lib/nav", () => ({
	Link: ({ to, children, ...props }: { to: string; children?: React.ReactNode }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

afterEach(cleanup);

describe("ChatSources（AI Elements Sources + 站内 Link）", () => {
	it("来源卡片使用归一化 7 字段，站内链接走 /{id}", () => {
		render(
			<ChatSources
				items={[
					{
						id: "v1234",
						titles_obj: [{ lang: "zh-Hans", title: "中文名" }],
						olang: "ja",
						coverUrl: null,
						rating: 8.2,
						releasedFirst: "2019-05-31",
						url: "/v1234",
					},
				]}
			/>,
		);
		expect(screen.getByText("来源（1）")).toBeTruthy();
		const link = screen.getByRole("link", { name: /中文名/ });
		expect(link.getAttribute("href")).toBe("/v1234");
		expect(link.getAttribute("target")).toBeNull();
		expect(screen.getByText(/评分 8\.2/)).toBeTruthy();
		expect(screen.getByText(/2019/)).toBeTruthy();
	});
});
