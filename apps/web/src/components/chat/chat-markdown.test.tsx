// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMarkdown } from "./chat-markdown";

afterEach(cleanup);

vi.mock("@web/lib/nav", () => ({
	Link: ({ to, children, ...props }: { to: string; children?: React.ReactNode }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

describe("ChatMarkdown 安全渲染（V4.6）", () => {
	it("不渲染 script/img，javascript: 链接不生成可点 href", () => {
		const { container } = render(
			<ChatMarkdown>
				{'<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n[危险](javascript:alert(1))\n\n[站外](https://example.com/a)'}
			</ChatMarkdown>,
		);
		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("img")).toBeNull();
		const links = [...container.querySelectorAll("a")];
		expect(links.some((a) => (a.getAttribute("href") ?? "").startsWith("javascript"))).toBe(false);
		const external = links.find((a) => a.getAttribute("href") === "https://example.com/a");
		expect(external?.getAttribute("target")).toBe("_blank");
		expect(external?.getAttribute("rel")).toContain("noopener");
		expect(external?.getAttribute("rel")).toContain("nofollow");
	});

	it("站内链接走站内路由（无 target=_blank）", () => {
		const { container } = render(<ChatMarkdown>{'[游戏](/v1234)'}</ChatMarkdown>);
		const link = container.querySelector("a");
		expect(link?.getAttribute("href")).toBe("/v1234");
		expect(link?.getAttribute("target")).toBeNull();
	});
});
