// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommentPermalink, commentPermalinkUrl } from "./comment-permalink";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const MEMBER_URL = "/v17/comment?page=2";

function setUrl(url: string) {
	window.history.replaceState(null, "", url);
}

/** 期望的绝对 URL：origin + pathname + search + #comment-<id> */
function expectedUrl(id: string) {
	return `${window.location.origin}${MEMBER_URL}#comment-${id}`;
}

function stubClipboard(writeText: () => Promise<void>) {
	Object.defineProperty(window.navigator, "clipboard", {
		value: { writeText },
		configurable: true,
	});
}

/** 点一下按钮并等异步的复制流程（clipboard → toast）跑完 */
async function clickPermalink() {
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "复制这条评论的链接" }));
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	setUrl(MEMBER_URL);
});

afterEach(() => {
	cleanup();
	Object.defineProperty(window.navigator, "clipboard", {
		value: undefined,
		configurable: true,
	});
	// execCommand 是 jsdom 里不存在的接口：删掉替身，别渗到别的用例
	Reflect.deleteProperty(document, "execCommand");
	setUrl("/");
});

describe("commentPermalinkUrl", () => {
	it("拼成绝对 URL，锚点是 #comment-<id>", () => {
		expect(
			commentPermalinkUrl("abc-1", {
				origin: "https://galzy.moe",
				pathname: "/v17/comment",
				search: "?page=2",
			}),
		).toBe("https://galzy.moe/v17/comment?page=2#comment-abc-1");
	});

	it("没有 query 时不留多余的 ?", () => {
		expect(
			commentPermalinkUrl("abc-1", {
				origin: "https://galzy.moe",
				pathname: "/topics/42",
				search: "",
			}),
		).toBe("https://galzy.moe/topics/42#comment-abc-1");
	});
});

describe("CommentPermalink", () => {
	it("点击复制当前页面的绝对 URL（带评论锚点），并提示成功", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		stubClipboard(writeText);

		render(<CommentPermalink id="abc-1" />);
		await clickPermalink();

		expect(writeText).toHaveBeenCalledWith(expectedUrl("abc-1"));
		expect(toast.success).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("Clipboard API 失败时降级到 execCommand，仍然提示成功", async () => {
		stubClipboard(() => Promise.reject(new Error("denied")));
		const execCommand = vi.fn(() => true);
		Object.defineProperty(document, "execCommand", {
			value: execCommand,
			configurable: true,
		});

		render(<CommentPermalink id="abc-2" />);
		await clickPermalink();

		expect(execCommand).toHaveBeenCalledWith("copy");
		expect(toast.success).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("剪贴板完全不可用：不抛错，只提示失败", async () => {
		// jsdom 没有 navigator.clipboard，也没有 document.execCommand
		render(<CommentPermalink id="abc-3" />);

		await expect(clickPermalink()).resolves.toBeUndefined();

		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	it("按钮文案与无障碍名：可见「链接」，读屏念完整意图", () => {
		render(<CommentPermalink id="abc-4" />);
		const button = screen.getByRole("button", { name: "复制这条评论的链接" });

		expect(button.textContent).toBe("链接");
		expect(button.getAttribute("title")).toBe("复制这条评论的链接");
		// 与邻近的「回复 / 编辑」按钮同一套排版
		expect(button.className).toContain("text-xs text-muted-foreground");
	});
});
