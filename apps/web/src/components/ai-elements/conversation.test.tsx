// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversation, ConversationContent } from "./conversation";

type ObserverEntry = {
	target: Element;
	callback: ResizeObserverCallback;
};

const observerEntries: ObserverEntry[] = [];
const originalResizeObserver = globalThis.ResizeObserver;
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;

function triggerResize(target: Element) {
	for (const entry of observerEntries) {
		if (entry.target === target) {
			entry.callback([], {} as ResizeObserver);
		}
	}
}

beforeEach(() => {
	observerEntries.length = 0;
	globalThis.ResizeObserver = class {
		private callback: ResizeObserverCallback;
		constructor(callback: ResizeObserverCallback) {
			this.callback = callback;
		}
		observe(target: Element) {
			observerEntries.push({ target, callback: this.callback });
		}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
	globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
		cb(0);
		return 1;
	}) as typeof requestAnimationFrame;
	globalThis.cancelAnimationFrame = vi.fn();
});

afterEach(() => {
	cleanup();
	globalThis.ResizeObserver = originalResizeObserver;
	globalThis.requestAnimationFrame = originalRaf;
	globalThis.cancelAnimationFrame = originalCancelRaf;
});

function setScrollGeometry(
	el: HTMLElement,
	dims: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
	Object.defineProperty(el, "scrollHeight", {
		configurable: true,
		value: dims.scrollHeight,
	});
	Object.defineProperty(el, "clientHeight", {
		configurable: true,
		value: dims.clientHeight,
	});
	el.scrollTop = dims.scrollTop;
}

describe("Conversation 滚动锚点保护", () => {
	it("用户在底部时，软键盘导致滚动容器高度缩小仍保持贴底而不回到开头", () => {
		const { container } = render(
			<div className="flex flex-col h-[600px]">
				<Conversation>
					<ConversationContent>
						<p>历史消息 1</p>
						<p>历史消息 2</p>
					</ConversationContent>
				</Conversation>
				<textarea aria-label="输入问题" />
			</div>,
		);

		const scrollEl = container.querySelector(
			"[role='log'] > div",
		) as HTMLElement;
		expect(scrollEl).toBeTruthy();

		// 初始处于底部（未溢出：scrollHeight 500 <= clientHeight 600，scrollTop = 0）
		setScrollGeometry(scrollEl, {
			scrollHeight: 500,
			clientHeight: 600,
			scrollTop: 0,
		});
		fireEvent.scroll(scrollEl);

		// 软键盘弹出导致 clientHeight 缩小到 280，scrollTop 被留在 0
		setScrollGeometry(scrollEl, {
			scrollHeight: 500,
			clientHeight: 280,
			scrollTop: 0,
		});
		act(() => {
			triggerResize(scrollEl);
		});

		expect(scrollEl.scrollTop).toBe(220);
	});

	it("用户在翻看历史消息时点击输入框，即使浏览器尝试将 scrollTop 重置为 0 也会恢复原位置", () => {
		const { container, getByLabelText } = render(
			<div className="flex flex-col h-[600px]">
				<Conversation>
					<ConversationContent>
						<p>历史消息 1</p>
						<p>历史消息 2</p>
					</ConversationContent>
				</Conversation>
				<textarea aria-label="输入问题" />
			</div>,
		);

		const scrollEl = container.querySelector(
			"[role='log'] > div",
		) as HTMLElement;
		const textarea = getByLabelText("输入问题");

		// 用户停在历史中间位置（scrollTop = 320，距离底部 680px）
		setScrollGeometry(scrollEl, {
			scrollHeight: 1600,
			clientHeight: 600,
			scrollTop: 320,
		});
		fireEvent.scroll(scrollEl);

		// 模拟聚焦输入框后下一帧浏览器把 scrollTop 重置为 0
		const queued: FrameRequestCallback[] = [];
		globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
			queued.push(cb);
			return queued.length;
		}) as typeof requestAnimationFrame;

		fireEvent.focusIn(textarea);
		scrollEl.scrollTop = 0;

		act(() => {
			for (const cb of queued.splice(0)) cb(0);
		});

		expect(scrollEl.scrollTop).toBe(320);
	});
});
