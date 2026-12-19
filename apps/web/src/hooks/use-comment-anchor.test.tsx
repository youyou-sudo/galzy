// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { SPOTLIGHT_SHOW_MS } from "@web/components/shared/spotlight-frame";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ANCHOR_WAIT_TIMEOUT_MS,
	commentAnchorId,
	parseCommentAnchor,
	useCommentAnchor,
} from "./use-comment-anchor";

/**
 * 缓慢滚动交给 @web/lib/anchor-scroll 自己演（曲线另有单测），
 * 这里只断言「该不该滚、滚到哪个元素、什么时候取消」。
 */
const anchorSpy = vi.hoisted(() => ({
	targets: [] as Element[],
	cancel: vi.fn(),
}));

vi.mock("@web/lib/anchor-scroll", () => ({
	ANCHOR_FOLLOW_MS: 6_000,
	scrollElementToTop: (el: Element) => {
		anchorSpy.targets.push(el);
		return anchorSpy.cancel;
	},
}));

/** 只记录「有没有被断开」的 MutationObserver 替身（时序确定，不依赖实现细节） */
class ObserverStub {
	disconnected = false;
	observe() {}
	takeRecords() {
		return [];
	}
	disconnect() {
		this.disconnected = true;
	}
}

/** 造一条「已经在页面上」的评论（jsdom 没有布局，只需要 id 能查到） */
function mountComment(id: string) {
	const el = document.createElement("div");
	el.id = commentAnchorId(id);
	el.textContent = `评论 ${id}`;
	document.body.appendChild(el);
	return el;
}

function setHash(hash: string) {
	const url = hash === "" ? window.location.pathname : hash;
	window.history.replaceState(null, "", url);
}

/** 页内再跳一条评论走的是原生 hash 跳转（成功后才 dispatch hashchange） */
function fireHashChange() {
	act(() => {
		window.dispatchEvent(new Event("hashchange"));
	});
}

/** MutationObserver 回调在微任务里跑：让出一轮宏任务，确保已经在 act 内跑完 */
async function flushDom() {
	await act(async () => {
		await new Promise((resolve) => {
			setTimeout(resolve, 0);
		});
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	anchorSpy.targets.length = 0;
	anchorSpy.cancel.mockClear();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	setHash("");
	document.body.innerHTML = "";
});

describe("commentAnchorId / parseCommentAnchor", () => {
	it("id 前缀统一是 comment-", () => {
		expect(commentAnchorId("abc-1")).toBe("comment-abc-1");
	});

	it("解析 #comment-<id>", () => {
		expect(parseCommentAnchor("#comment-abc-1")).toBe("abc-1");
		// 不带 # 也认（有些地方传的是 location.hash 之外的串）
		expect(parseCommentAnchor("comment-abc-1")).toBe("abc-1");
	});

	it("不是评论锚点 / 空 id / 非法转义：返回 null，不抛错", () => {
		expect(parseCommentAnchor("")).toBeNull();
		expect(parseCommentAnchor("#")).toBeNull();
		expect(parseCommentAnchor("#comments")).toBeNull();
		expect(parseCommentAnchor("#comment-")).toBeNull();
		expect(parseCommentAnchor("#comment-%E0%A4%A")).toBeNull();
	});

	it("百分号转义解码回原 id", () => {
		expect(parseCommentAnchor("#comment-a%20b")).toBe("a b");
	});
});

describe("useCommentAnchor", () => {
	it("命中原生锚点：缓慢滚过去，高亮 2 秒后淡出", () => {
		const el = mountComment("c1");
		setHash("#comment-c1");

		const { result } = renderHook(() => useCommentAnchor());

		expect(anchorSpy.targets).toEqual([el]);
		expect(result.current.target).toBe(el);
		expect(result.current.shown).toBe(true);

		act(() => {
			vi.advanceTimersByTime(SPOTLIGHT_SHOW_MS - 1);
		});
		expect(result.current.shown).toBe(true);

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(result.current.shown).toBe(false);
		// 高亮收起后仍然记得目标：淡出期间位置不跳
		expect(result.current.target).toBe(el);
	});

	it("没有评论锚点的 hash：什么都不做", () => {
		mountComment("c1");
		setHash("#top");

		const { result } = renderHook(() => useCommentAnchor());

		expect(anchorSpy.targets).toHaveLength(0);
		expect(result.current.shown).toBe(false);
		expect(result.current.target).toBeNull();
	});

	it("目标还没渲染（帖子页评论在客户端才到）：出现后再定位", async () => {
		vi.useRealTimers();
		setHash("#comment-late");

		const { result } = renderHook(() => useCommentAnchor());
		expect(anchorSpy.targets).toHaveLength(0);
		expect(result.current.shown).toBe(false);

		const el = mountComment("late");
		await flushDom();

		expect(anchorSpy.targets).toEqual([el]);
		expect(result.current.shown).toBe(true);
	});

	it("一直等不到（评论不在当前分页）：到上限就断开观察、安静放弃", () => {
		const observers: ObserverStub[] = [];
		vi.stubGlobal(
			"MutationObserver",
			class extends ObserverStub {
				constructor() {
					super();
					observers.push(this);
				}
			},
		);
		setHash("#comment-missing");

		const { result } = renderHook(() => useCommentAnchor());
		expect(observers).toHaveLength(1);
		expect(observers[0]?.disconnected).toBe(false);

		act(() => {
			vi.advanceTimersByTime(ANCHOR_WAIT_TIMEOUT_MS);
		});

		// 超时后断开：之后目标再出现也不会触发定位（不会无限重试）
		expect(observers[0]?.disconnected).toBe(true);
		expect(anchorSpy.targets).toHaveLength(0);
		expect(result.current.shown).toBe(false);
		expect(result.current.target).toBeNull();
	});

	it("同一 hash 重复触发（重渲染 / 假 hashchange）不重播", () => {
		const el = mountComment("c1");
		setHash("#comment-c1");

		const { rerender } = renderHook(() => useCommentAnchor());
		rerender();
		rerender();
		fireHashChange();

		expect(anchorSpy.targets).toEqual([el]);
	});

	it("hash 换到另一条评论：定位新目标，并取消上一段滚动动画", () => {
		const first = mountComment("c1");
		const second = mountComment("c2");
		setHash("#comment-c1");

		const { result } = renderHook(() => useCommentAnchor());
		expect(anchorSpy.targets).toEqual([first]);

		setHash("#comment-c2");
		fireHashChange();

		expect(anchorSpy.targets).toEqual([first, second]);
		expect(anchorSpy.cancel).toHaveBeenCalledTimes(1);
		expect(result.current.target).toBe(second);
	});

	it("hash 被清空：收起高亮框", () => {
		mountComment("c1");
		setHash("#comment-c1");

		const { result } = renderHook(() => useCommentAnchor());
		expect(result.current.shown).toBe(true);

		setHash("");
		fireHashChange();

		expect(result.current.shown).toBe(false);
		// 清空后这 2 秒的计时也要停掉，别让淡出计时器在后台再触发一次
		act(() => {
			vi.advanceTimersByTime(SPOTLIGHT_SHOW_MS);
		});
		expect(result.current.shown).toBe(false);
	});

	it("卸载时取消还在播的定位动画", () => {
		mountComment("c1");
		setHash("#comment-c1");

		const { unmount } = renderHook(() => useCommentAnchor());
		unmount();

		expect(anchorSpy.cancel).toHaveBeenCalledTimes(1);
	});

	it("没有 MutationObserver 的老 WebView：退化为轮询也能等到目标", () => {
		vi.stubGlobal("MutationObserver", undefined);
		setHash("#comment-poll");

		const { result } = renderHook(() => useCommentAnchor());
		expect(anchorSpy.targets).toHaveLength(0);

		const el = mountComment("poll");
		act(() => {
			vi.advanceTimersByTime(200);
		});

		expect(anchorSpy.targets).toEqual([el]);
		expect(result.current.shown).toBe(true);
	});
});
