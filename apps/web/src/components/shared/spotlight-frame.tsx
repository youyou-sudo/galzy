import { cn } from "@web/lib/utils";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * 高亮框（spotlight）：在某个元素周围淡入一个半透明框，展示 2 秒后淡出。
 *
 * 这是从「下载」按钮点亮文件列表（`components/home/game/download-spotlight.tsx`）
 * 抽出来的**共用**实现：评论锚点定位（`hooks/use-comment-anchor.ts`）用同一份
 * 视觉与动画，两处只负责传「目标元素或选择器」和 `shown` 状态。
 *
 * 实现要点（与抽出来之前完全一致）：
 * - 框**常驻 DOM**、只切 `opacity`：淡入淡出都是一条 CSS transition，
 *   不需要「等动画播完再卸载」的相位机，也不依赖动画库的 fill-mode；
 * - `pointer-events: none`，永远不拦截点击与悬停；
 * - portal 到 `document.body` + **文档坐标**（rect + scrollY/scrollX），
 *   滚动时自动跟随，不需要 scroll 监听；
 * - 只在「显示中」才挂 ResizeObserver / resize 监听，跟随目标尺寸变化；
 * - 用 `useLayoutEffect` 测量：paint 前完成，淡入第一帧位置就是对的。
 */

/** 高亮框的视觉：两处共用同一份 class，改一次两边一起变。 */
export const SPOTLIGHT_CLASS =
	"pointer-events-none absolute z-30 rounded-2xl bg-primary/[0.05] ring-2 ring-primary/70 transition-opacity duration-200 ease-out motion-reduce:transition-none";

/** 高亮框展示时长：到点自动淡出。 */
export const SPOTLIGHT_SHOW_MS = 2_000;

/** 高亮框相对目标外扩的像素：形成「括号」而不是贴着内容。 */
export const SPOTLIGHT_OUTSET = 6;

/** 高亮目标：元素本身，或一个选择器（每次测量时重查，列表可能整体被替换）。 */
export type SpotlightTarget = Element | string | null | undefined;

type SpotlightRect = {
	top: number;
	left: number;
	width: number;
	height: number;
};

function resolveTarget(target: SpotlightTarget): Element | null {
	if (!target) return null;
	if (typeof target === "string") {
		return document.querySelector<Element>(target);
	}
	// 目标已从文档移除（列表重渲染 / 评论被删）时不再量它，保留上一次的位置
	return target.isConnected ? target : null;
}

export function SpotlightFrame({
	target,
	shown,
	outset = SPOTLIGHT_OUTSET,
	className,
	attributes,
}: {
	/** 高亮目标：元素，或选择器字符串 */
	target: SpotlightTarget;
	/** 是否可见：只切 opacity，节点常驻 */
	shown: boolean;
	/** 向外扩的像素 */
	outset?: number;
	className?: string;
	/** 额外透传的 data-* 属性（单测与调试据此认出是哪一处的高亮框） */
	attributes?: Record<`data-${string}`, string | undefined>;
}) {
	/** 仅在客户端挂 portal，避免 SSR 访问 document */
	const [mounted, setMounted] = useState(false);
	const [rect, setRect] = useState<SpotlightRect | null>(null);

	useEffect(() => {
		setMounted(true);
	}, []);

	// 显示期间测量：存**文档坐标**，配合 portal + absolute，滚动时无需重算。
	// 用 layout effect：在 paint 前完成测量，淡入的第一帧位置就是对的。
	useLayoutEffect(() => {
		if (!shown) return; // 隐藏时保留上次 rect，淡出期间位置不跳
		const element = resolveTarget(target);
		if (!element) return;

		let last: SpotlightRect | null = null;
		const measure = () => {
			const current = resolveTarget(target);
			if (!current) return;
			const r = current.getBoundingClientRect();
			const next: SpotlightRect = {
				top: r.top + window.scrollY - outset,
				left: r.left + window.scrollX - outset,
				width: r.width + outset * 2,
				height: r.height + outset * 2,
			};
			// 逐帧重测（下方 rAF 循环）时只在真位移时更新，避免每帧 re-render
			if (
				last &&
				Math.abs(next.top - last.top) < 0.5 &&
				Math.abs(next.left - last.left) < 0.5 &&
				Math.abs(next.width - last.width) < 0.5 &&
				Math.abs(next.height - last.height) < 0.5
			) {
				return;
			}
			last = next;
			setRect(next);
		};
		measure();

		// 目标内容变化（文件树展开/收起、评论数据到达）都会改变高度，跟着更新。
		// 老 WebView 可能没有 ResizeObserver：缺失时退化为「显示那一刻测一次」，
		// 不能让异常从 layout effect 抛出（会连累整棵详情页子树）。
		const observer =
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver(measure);
		observer?.observe(element);
		// 目标**上方**内容变化（字体切换、顶栏广告图到达）会让整块位移但不改自身尺寸，
		// 顺带观察根元素高度变化，尽量把这类位移也跟上。
		observer?.observe(document.documentElement);
		window.addEventListener("resize", measure);
		// 逐帧重测：上方图片到达只改目标的**文档坐标**、不改其尺寸，
		// ResizeObserver（只看尺寸）与根元素观察会漏掉这类位移。
		// 仅在显示期间跑；measure 内部有 0.5px 去重，无位移不产生渲染。
		let raf = 0;
		let cancelled = false;
		const loop = () => {
			if (cancelled) return;
			measure();
			raf = window.requestAnimationFrame(loop);
		};
		raf = window.requestAnimationFrame(loop);
		return () => {
			cancelled = true;
			if (raf) window.cancelAnimationFrame(raf);
			observer?.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [shown, target, outset]);

	if (!mounted) return null;

	return createPortal(
		// z-30：盖在正文卡片之上、顶栏(50)与弹窗(50)之下；
		// pointer-events-none：绝不拦截下面的点击/悬停
		<div
			aria-hidden="true"
			{...attributes}
			className={cn(SPOTLIGHT_CLASS, className)}
			style={{
				top: rect?.top ?? 0,
				left: rect?.left ?? 0,
				width: rect?.width ?? 0,
				height: rect?.height ?? 0,
				opacity: shown ? 1 : 0,
			}}
		/>,
		document.body,
	);
}
