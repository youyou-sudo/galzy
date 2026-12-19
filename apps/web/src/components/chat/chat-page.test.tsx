// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ChatPage } from "./chat-page";

const { redirectToLogin } = vi.hoisted(() => ({ redirectToLogin: vi.fn() }));
vi.mock("./chat-auth", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./chat-auth")>();
	return { ...actual, redirectToLogin };
});

let mockSession: { user?: { id: string } } | null = null;
vi.mock("@web/lib/use-auth-session", () => ({
	useAuthSession: () => ({ data: mockSession, isPending: false }),
}));

vi.mock("@web/lib/nav", () => ({
	Link: ({ to, children, ...props }: { to: string; children?: React.ReactNode }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

beforeAll(() => {
	// use-stick-to-bottom（AI Elements Conversation）依赖 ResizeObserver，jsdom 未实现
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
});

afterEach(() => {
	cleanup();
	redirectToLogin.mockReset();
	mockSession = null;
});

describe("ChatPage 未登录行为（D2 / V3.3）", () => {
	it("输入区替换为登录按钮，链接带 return_to=/chat", () => {
		render(<ChatPage />);
		const link = screen.getByRole("link", { name: /登录后提问/ });
		expect(link.getAttribute("href")).toBe("/auth/login?return_to=/chat");
		expect(screen.queryByLabelText("输入问题")).toBeNull();
	});

	it("未登录点击示例问题跳登录页，不发送请求", () => {
		render(<ChatPage />);
		fireEvent.click(
			screen.getByRole("button", {
				name: /有没有类似《CLANNAD》的校园日常向纯爱游戏？/,
			}),
		);
		expect(redirectToLogin).toHaveBeenCalledTimes(1);
	});
});
