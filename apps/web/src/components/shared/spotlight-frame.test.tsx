// @vitest-environment jsdom

import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import {
	DOWNLOAD_TARGET_ATTR,
	DownloadSpotlight,
} from "@web/components/home/game/download-spotlight";
import { useCommentAnchor } from "@web/hooks/use-comment-anchor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	SPOTLIGHT_CLASS,
	SPOTLIGHT_OUTSET,
	SpotlightFrame,
} from "./spotlight-frame";

// 「下载」按钮的组件会用到导航与缓慢滚动：这里只关心高亮框本身，给最小替身
vi.mock("@web/lib/nav", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@web/lib/anchor-scroll", () => ({
	ANCHOR_FOLLOW_MS: 6_000,
	scrollElementToTop: () => () => {},
	scrollElementToCenter: () => () => {},
}));

/** 记录回调、可手动触发的 ResizeObserver 替身 */
class ResizeObserverStub {
	static instances: ResizeObserverStub[] = [];
	callback: ResizeObserverCallback;
	observed: Element[] = [];
	disconnected = false;

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		ResizeObserverStub.instances.push(this);
	}

	observe(element: Element) {
		this.observed.push(element);
	}

	unobserve() {}

	disconnect() {
		this.disconnected = true;
	}

	/** 模拟目标尺寸变化 */
	trigger() {
		this.callback([], this as unknown as ResizeObserver);
	}
}

type Rect = { top: number; left: number; width: number; height: number };

/** jsdom 没有布局：手动给目标一个几何 */
function stubRect(el: Element, rect: Rect) {
	el.getBoundingClientRect = () =>
		({
			...rect,
			right: rect.left + rect.width,
			bottom: rect.top + rect.height,
			x: rect.left,
			y: rect.top,
			toJSON: () => ({}),
		}) as DOMRect;
}

function frame(selector = "[data-spotlight]") {
	return document.querySelector<HTMLElement>(selector);
}

function mountTarget(id?: string) {
	const el = document.createElement("div");
	if (id) el.id = id;
	else el.setAttribute("data-spotlight-target", "");
	document.body.appendChild(el);
	return el;
}

/** 评论锚点的完整链路：hook 找到元素 → 高亮框挂在共享实现上 */
function CommentAnchorProbe() {
	const anchor = useCommentAnchor();
	return (
		<SpotlightFrame
			target={anchor.target}
			shown={anchor.shown}
			attributes={{ "data-comment-spotlight": "" }}
		/>
	);
}

beforeEach(() => {
	ResizeObserverStub.instances = [];
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.history.replaceState(null, "", "/");
	document.body.innerHTML = "";
});

describe("SpotlightFrame", () => {
	it("常驻 DOM，只切 opacity；视觉与 aria 与「下载」那份一致", () => {
		const el = mountTarget();
		stubRect(el, { top: 100, left: 0, width: 100, height: 50 });

		const view = render(
			<SpotlightFrame
				target={el}
				shown={false}
				attributes={{ "data-spotlight": "" }}
			/>,
		);

		const box = frame();
		expect(box).not.toBeNull();
		expect(box?.className).toBe(SPOTLIGHT_CLASS);
		expect(box?.getAttribute("aria-hidden")).toBe("true");
		expect(box?.style.opacity).toBe("0");
		// 未显示不测量、不挂 ResizeObserver
		expect(ResizeObserverStub.instances).toHaveLength(0);

		view.rerender(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "" }}
			/>,
		);
		expect(frame()?.style.opacity).toBe("1");
		expect(ResizeObserverStub.instances).toHaveLength(1);
	});

	it("按文档坐标 + 外扩量定位：滚动时不需要重算", () => {
		Object.defineProperty(window, "scrollY", {
			value: 500,
			configurable: true,
		});
		Object.defineProperty(window, "scrollX", { value: 20, configurable: true });

		const el = mountTarget();
		stubRect(el, { top: 300, left: 40, width: 200, height: 100 });

		render(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "" }}
			/>,
		);

		const box = frame();
		expect(box?.style.top).toBe(`${300 + 500 - SPOTLIGHT_OUTSET}px`);
		expect(box?.style.left).toBe(`${40 + 20 - SPOTLIGHT_OUTSET}px`);
		expect(box?.style.width).toBe(`${200 + SPOTLIGHT_OUTSET * 2}px`);
		expect(box?.style.height).toBe(`${100 + SPOTLIGHT_OUTSET * 2}px`);

		Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
		Object.defineProperty(window, "scrollX", { value: 0, configurable: true });
	});

	it("显示期间跟随目标尺寸变化（ResizeObserver）", () => {
		const el = mountTarget();
		stubRect(el, { top: 100, left: 0, width: 100, height: 50 });

		render(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "" }}
			/>,
		);
		expect(frame()?.style.height).toBe("62px");

		stubRect(el, { top: 100, left: 0, width: 100, height: 200 });
		act(() => {
			ResizeObserverStub.instances[0]?.trigger();
		});

		expect(frame()?.style.height).toBe("212px");
		// 目标自身 + 根元素都要观察（目标上方内容变化时能跟上位移）
		expect(ResizeObserverStub.instances[0]?.observed).toEqual([
			el,
			document.documentElement,
		]);
	});

	it("上方内容推移（尺寸不变）：显示期间逐帧跟上位移", () => {
		let rafCbs: FrameRequestCallback[] = [];
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb) => {
				rafCbs.push(cb);
				return rafCbs.length;
			});
		const cancelSpy = vi
			.spyOn(window, "cancelAnimationFrame")
			.mockImplementation(() => {});
		const tick = (now: number) => {
			const cbs = rafCbs;
			rafCbs = [];
			for (const cb of cbs) cb(now);
		};

		const el = mountTarget();
		stubRect(el, { top: 100, left: 0, width: 100, height: 50 });
		const view = render(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "" }}
			/>, );
		expect(frame()?.style.top).toBe("94px");

		// 上方图片到达：目标被推开 240px，自身尺寸不变（ResizeObserver 不触发）
		stubRect(el, { top: 340, left: 0, width: 100, height: 50 });
		act(() => {
			tick(16);
		});
		expect(frame()?.style.top).toBe("334px");
		expect(frame()?.style.height).toBe("62px");

		// 隐藏后逐帧循环停掉：不残留 rAF
		view.rerender(
			<SpotlightFrame
				target={el}
				shown={false}
				attributes={{ "data-spotlight": "" }}
			/>, );
		act(() => {
			tick(32);
		});
		expect(rafCbs).toHaveLength(0);

		rafSpy.mockRestore();
		cancelSpy.mockRestore();
	});

	it("淡出期间保留上一次的位置，框不会跳", () => {
		const el = mountTarget();
		stubRect(el, { top: 100, left: 0, width: 100, height: 50 });

		const view = render(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "" }}
			/>,
		);
		const measured = frame()?.style.height;

		view.rerender(
			<SpotlightFrame
				target={el}
				shown={false}
				attributes={{ "data-spotlight": "" }}
			/>,
		);

		expect(frame()?.style.opacity).toBe("0");
		expect(frame()?.style.height).toBe(measured);
	});

	it("给选择器时每次测量都重查：列表被整体替换也能跟上", () => {
		const first = mountTarget();
		first.setAttribute("data-spotlight-target", "");
		stubRect(first, { top: 0, left: 0, width: 10, height: 10 });

		render(
			<SpotlightFrame
				target="[data-spotlight-target]"
				shown
				attributes={{ "data-spotlight": "" }}
			/>,
		);
		expect(frame()?.style.height).toBe("22px");

		// 换掉节点（React 重渲染 / 数据到达常见）
		first.remove();
		const second = mountTarget();
		second.setAttribute("data-spotlight-target", "");
		stubRect(second, { top: 0, left: 0, width: 10, height: 110 });

		act(() => {
			ResizeObserverStub.instances[0]?.trigger();
		});

		expect(frame()?.style.height).toBe("122px");
	});

	it("额外透传的 data-* 属性不丢", () => {
		const el = mountTarget();
		render(
			<SpotlightFrame
				target={el}
				shown
				attributes={{ "data-spotlight": "", "data-shown": "" }}
			/>,
		);
		expect(frame()?.getAttribute("data-spotlight")).toBe("");
		expect(frame()?.getAttribute("data-shown")).toBe("");
	});
});

describe("两处高亮框是同一份实现", () => {
	it("「下载」按钮与评论锚点的高亮框 class、aria、透明度规则完全一致", () => {
		// 下载侧：文件列表容器
		const target = document.createElement("div");
		target.setAttribute(DOWNLOAD_TARGET_ATTR, "");
		document.body.appendChild(target);
		stubRect(target, { top: 10, left: 0, width: 100, height: 100 });

		// 评论侧：页面上已经有那条评论，地址栏带锚点
		const comment = mountTarget("comment-c1");
		stubRect(comment, { top: 400, left: 0, width: 300, height: 80 });
		window.history.replaceState(null, "", "/v17/comment#comment-c1");

		render(
			<>
				<DownloadSpotlight gameId="v17" isDownloadTab />
				<CommentAnchorProbe />
			</>,
		);

		const commentBox = document.querySelector<HTMLElement>(
			"[data-comment-spotlight]",
		);
		expect(commentBox?.style.opacity).toBe("1");

		fireEvent.click(screen.getByRole("button", { name: /下载/ }));

		const downloadBox = document.querySelector<HTMLElement>(
			"[data-download-spotlight]",
		);
		expect(downloadBox).not.toBeNull();
		expect(commentBox).not.toBeNull();

		// 同一套 class（含 pointer-events-none / ring / opacity 过渡）
		expect(commentBox?.className).toBe(downloadBox?.className);
		expect(commentBox?.className).toBe(SPOTLIGHT_CLASS);
		expect(commentBox?.getAttribute("aria-hidden")).toBe("true");
		expect(downloadBox?.getAttribute("aria-hidden")).toBe("true");

		// 各自量到自己的目标，外扩量也一致（评论 80 高 / 列表 100 高）
		expect(commentBox?.style.top).toBe(`${400 - SPOTLIGHT_OUTSET}px`);
		expect(commentBox?.style.height).toBe(`${80 + SPOTLIGHT_OUTSET * 2}px`);
		expect(downloadBox?.style.height).toBe(`${100 + SPOTLIGHT_OUTSET * 2}px`);
		expect(downloadBox?.style.opacity).toBe("1");
	});
});
