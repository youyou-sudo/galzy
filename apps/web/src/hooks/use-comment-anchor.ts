import { SPOTLIGHT_SHOW_MS } from "@web/components/shared/spotlight-frame";
import {
	ANCHOR_FOLLOW_MS,
	type AnchorScroll,
	scrollElementToTop,
} from "@web/lib/anchor-scroll";
import { useEffect, useRef, useState } from "react";

/**
 * 评论锚点：`#comment-<评论 id>` → 缓慢滚到那条评论 + 淡入高亮框。
 *
 * 两套评论渲染（游戏评论页 `components/cmments/index.tsx`、帖子详情页
 * `pages/topics/$topicId/index.tsx`）各调用一次本 hook，行为一致：
 * - 读地址栏 hash，命中 `#comment-<id>` 才动；`hashchange` 也监听，页内再点
 *   一条评论链接（原生 hash 跳转不经过路由）同样能定位；
 * - 目标元素可能还没渲染（帖子页评论是客户端 useQuery，先出骨架），所以等它
 *   出现：MutationObserver 优先，老 WebView 退化成低频轮询，两者都有
 *   ANCHOR_WAIT_TIMEOUT_MS 上限，超时安静放弃——绝不抛错、绝不死循环；
 * - 元素就位后 `scrollElementToTop` 缓慢滚过去（让位固定顶栏）；浏览器原生
 *   hash 跳转已经把元素放到位时，anchor-scroll 首帧判定「已到位」直接跳过空
 *   动画，但高亮框照常显示；
 * - 高亮框复用「下载」按钮那份 `@web/components/shared/spotlight-frame`；
 * - 卸载 / hash 变化 / 重新定位时取消上一段滚动动画，不让两段动画抢滚动；
 * - 同一 hash 重复触发（React 重渲染）不重播：记「hash + 元素」组合。
 *
 * SSR 安全：不碰 window/document 直到 effect 里。
 */

/** 评论锚点 id 的前缀：DOM 上是 `id="comment-<评论 id>"`，链接上是 `#comment-<id>`。 */
export const COMMENT_ANCHOR_PREFIX = "comment-";

/**
 * 等目标元素出现的上限。
 * 帖子页的评论是客户端拉的，所以要等；但「评论不在当前分页 / limit 内」这种情况
 * 永远等不到，超时就安静放弃（不抛错、不无限重试）。
 */
export const ANCHOR_WAIT_TIMEOUT_MS = 5_000;

/** 没有 MutationObserver 的老 WebView 上的轮询间隔。 */
const ANCHOR_POLL_MS = 100;

/** 评论 id → DOM id（两处渲染与 permalink 共用，避免前缀写在不同地方漂移）。 */
export function commentAnchorId(id: string): string {
	return `${COMMENT_ANCHOR_PREFIX}${id}`;
}

/**
 * `#comment-<id>` → 评论 id。
 * 不是评论锚点、空 id、非法百分号转义时返回 null（只静默忽略，不抛错）。
 */
export function parseCommentAnchor(hash: string): string | null {
	const raw = hash.startsWith("#") ? hash.slice(1) : hash;
	if (!raw.startsWith(COMMENT_ANCHOR_PREFIX)) return null;
	const encoded = raw.slice(COMMENT_ANCHOR_PREFIX.length);
	if (!encoded) return null;
	try {
		return decodeURIComponent(encoded);
	} catch {
		// 非法转义串：当作「没有锚点」，不能让地址栏把页面打崩
		return null;
	}
}

/**
 * 等 `#id` 的元素出现，出现就回调一次；返回「放弃等待」的清理函数。
 * MutationObserver 不可用时用低频轮询；两者都受 ANCHOR_WAIT_TIMEOUT_MS 兜底。
 */
function waitForElement(
	id: string,
	onFound: (element: HTMLElement) => void,
	{ timeoutMs = ANCHOR_WAIT_TIMEOUT_MS, pollMs = ANCHOR_POLL_MS } = {},
): () => void {
	let observer: MutationObserver | null = null;
	let poll: ReturnType<typeof setInterval> | undefined;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;

	const stop = () => {
		if (stopped) return;
		stopped = true;
		observer?.disconnect();
		observer = null;
		if (poll !== undefined) clearInterval(poll);
		if (deadline !== undefined) clearTimeout(deadline);
		poll = undefined;
		deadline = undefined;
	};

	const check = () => {
		if (stopped) return;
		const element = document.getElementById(id);
		if (!element) return;
		stop();
		onFound(element);
	};

	if (typeof MutationObserver !== "undefined" && document.body) {
		observer = new MutationObserver(check);
		observer.observe(document.body, { childList: true, subtree: true });
	} else {
		// 老 WebView 没有 MutationObserver：退化成低频轮询，上限同样由 deadline 兜住
		poll = setInterval(check, pollMs);
	}
	// 超时安静放弃：评论可能不在当前分页里，抛错或无限等待都不合适
	deadline = setTimeout(stop, timeoutMs);

	return stop;
}

export type CommentAnchor = {
	/** 被锚定的评论元素（没有锚点 / 还没渲染出来 / 已放弃时为 null） */
	target: HTMLElement | null;
	/** 高亮框是否可见（命中后亮 SPOTLIGHT_SHOW_MS 再淡出） */
	shown: boolean;
};

export function useCommentAnchor(): CommentAnchor {
	const [target, setTarget] = useState<HTMLElement | null>(null);
	const [shown, setShown] = useState(false);
	/** 已定位过的「hash + 元素」组合：React 重渲染 / 同 hash 反复触发不重播 */
	const handledRef = useRef<{ hash: string; element: HTMLElement } | null>(
		null,
	);

	useEffect(() => {
		let disposed = false;
		let stopWaiting: (() => void) | null = null;
		let hideTimer: ReturnType<typeof setTimeout> | undefined;
		let cancelScroll: AnchorScroll | null = null;

		const clearHideTimer = () => {
			if (hideTimer === undefined) return;
			clearTimeout(hideTimer);
			hideTimer = undefined;
		};

		const cancelRunningScroll = () => {
			cancelScroll?.();
			cancelScroll = null;
		};

		/** 缓慢滚过去 + 淡入高亮框，SPOTLIGHT_SHOW_MS 后自动淡出 */
		const apply = (hash: string, element: HTMLElement) => {
			const handled = handledRef.current;
			if (handled && handled.hash === hash && handled.element === element) {
				return;
			}
			handledRef.current = { hash, element };
			// 上一段还在播就停掉，别让两段动画抢滚动
			cancelRunningScroll();
			setTarget(element);
			// 跟随窗口必须覆盖图片晚到的 settle 窗口，但不晚于高亮生命周期之后太久：
			// 动画结束后图片到达会把上方内容撑开（布局位移），窗口内把锚点带回原位。
			cancelScroll = scrollElementToTop(element, {
				followMs: ANCHOR_FOLLOW_MS,
			});
			clearHideTimer();
			setShown(true);
			hideTimer = setTimeout(() => {
				hideTimer = undefined;
				setShown(false);
			}, SPOTLIGHT_SHOW_MS);
		};

		const anchor = () => {
			if (disposed) return;
			stopWaiting?.();
			stopWaiting = null;

			const hash = window.location.hash;
			const id = parseCommentAnchor(hash);
			if (!id) {
				// 不是评论锚点：把上一次的高亮收掉，别留在屏幕上
				clearHideTimer();
				setShown(false);
				return;
			}

			const anchorId = commentAnchorId(id);
			const existing = document.getElementById(anchorId);
			if (existing) {
				apply(hash, existing);
				return;
			}
			// 目标还没渲染出来：等它出现，等不到就放弃
			stopWaiting = waitForElement(anchorId, (element) => {
				stopWaiting = null;
				if (disposed) return;
				apply(hash, element);
			});
		};

		// effect 只在客户端跑：到这里 window/document 才安全（SSR 期间不碰）
		anchor();
		// 页内再跳一条评论走的是原生 hash 跳转（furin 对同路径 + hash 的点击不拦截），
		// 只能靠 hashchange 收到
		window.addEventListener("hashchange", anchor);

		return () => {
			disposed = true;
			window.removeEventListener("hashchange", anchor);
			stopWaiting?.();
			stopWaiting = null;
			clearHideTimer();
			cancelRunningScroll();
		};
	}, []);

	return { target, shown };
}
