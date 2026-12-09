import {
	SPOTLIGHT_SHOW_MS,
	SpotlightFrame,
} from "@web/components/shared/spotlight-frame";
import { Button } from "@web/components/ui/button";
import {
	type AnchorScroll,
	scrollElementToCenter,
} from "@web/lib/anchor-scroll";
import { useNavigate } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 「下载」定位按钮 + 文件列表高亮框。
 *
 * 交互（按需求）：
 * - 按钮**在所有页签下都常驻**（下载 / 攻略 / 讨论 / 统计 / 系列）；
 * - 在**下载页签**点击 → 文件列表周围淡入一个大的半透明框，显示 2 秒后自动淡出；
 * - 在**其它页签**点击 → 先切回下载页签，切回来之后再淡入并计时；
 * - 不响应 hover；
 * - 2 秒内按 Esc 或点列表/按钮之外的空白处，可提前淡出。
 *
 * 实现要点：
 * - 高亮框本身是共用的 `@web/components/shared/spotlight-frame`（评论锚点跳转
 *   也用同一份，视觉/动画不会两处漂移）；这里只负责「什么时候亮」；
 * - 定位滚动复用 `@web/lib/anchor-scroll` 的缓慢缓动（与攻略页签锚定同一套），
 *   不是原生 `scrollIntoView({ behavior: "smooth" })` 的浏览器时长。
 */

/** 文件列表容器上的锚点属性（挂在页面 tab 内容的外层 div 上） */
export const DOWNLOAD_TARGET_ATTR = "data-download-target";

/** 高亮框展示时长：到点自动淡出。 */
export const SHOW_MS = SPOTLIGHT_SHOW_MS;

const TARGET_SELECTOR = `[${DOWNLOAD_TARGET_ATTR}]`;

function findTarget(): HTMLElement | null {
	return document.querySelector<HTMLElement>(TARGET_SELECTOR);
}

export function DownloadSpotlight({
	gameId,
	isDownloadTab,
	className,
}: {
	gameId: string;
	/** 当前是否在下载页签：不在时点击先切回下载页签再高亮 */
	isDownloadTab: boolean;
	className?: string;
}) {
	const navigate = useNavigate();
	/** 当前是否可见（opacity 由它驱动，元素本身常驻） */
	const [shown, setShown] = useState(false);
	/** 点击时不在下载页签：等切回来再高亮 */
	const [pendingShow, setPendingShow] = useState(false);

	const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	);
	const clearHideTimer = useCallback(() => {
		if (hideTimerRef.current === undefined) return;
		clearTimeout(hideTimerRef.current);
		hideTimerRef.current = undefined;
	}, []);

	/** 缓慢定位动画的取消函数：再点一次 / 收起 / 卸载时停掉，别让上一段继续拽滚动 */
	const scrollCancelRef = useRef<AnchorScroll | null>(null);
	const cancelScroll = useCallback(() => {
		scrollCancelRef.current?.();
		scrollCancelRef.current = null;
	}, []);

	useEffect(() => {
		return () => {
			clearHideTimer();
			cancelScroll();
		};
	}, [clearHideTimer, cancelScroll]);

	// 收起（到点淡出 / Esc / 点空白）时停掉定位动画：已经不看了就别再拽滚动
	useEffect(() => {
		if (shown) return;
		cancelScroll();
	}, [shown, cancelScroll]);

	/** 显示 2 秒：连点会刷新计时，并把列表滚进视口 */
	const show = useCallback(() => {
		clearHideTimer();
		setShown(true);
		hideTimerRef.current = setTimeout(() => {
			hideTimerRef.current = undefined;
			setShown(false);
		}, SHOW_MS);

		const target = findTarget();
		if (!target) return;
		const r = target.getBoundingClientRect();
		// 列表已在视口内就别滚，避免页面无谓跳动
		if (r.top >= 0 && r.bottom <= window.innerHeight) return;
		cancelScroll();
		scrollCancelRef.current = scrollElementToCenter(target);
	}, [clearHideTimer, cancelScroll]);

	// 从别的页签点进来：等切回下载页签后再高亮（此时列表 DOM 已就位）
	useEffect(() => {
		if (!pendingShow || !isDownloadTab) return;
		setPendingShow(false);
		show();
	}, [pendingShow, isDownloadTab, show]);

	// 离开下载页签：高亮框只对文件列表有意义，立刻收起
	useEffect(() => {
		if (isDownloadTab) return;
		clearHideTimer();
		setShown(false);
	}, [isDownloadTab, clearHideTimer]);

	// 显示期间：Esc / 点列表与按钮之外的空白处 → 提前淡出
	useEffect(() => {
		if (!shown) return;
		const hide = () => {
			clearHideTimer();
			setShown(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") hide();
		};
		const onPointerDown = (event: PointerEvent) => {
			const el = event.target as Element | null;
			if (!el) return;
			// 点按钮：交给按钮自己的 onClick（否则「刚点亮又被这里关掉」）
			if (el.closest?.("[data-download-button]")) return;
			// 点列表内部：用户正在操作文件列表，不打扰
			if (findTarget()?.contains(el)) return;
			hide();
		};
		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("pointerdown", onPointerDown, true);
		};
	}, [shown, clearHideTimer]);

	const handleClick = () => {
		if (isDownloadTab) {
			show();
			return;
		}
		// 不在下载页签：先切回去，等 isDownloadTab 变 true 再由上面的 effect 高亮
		setPendingShow(true);
		void navigate({ to: "/:id", params: { id: gameId } });
	};

	return (
		<>
			<Button
				type="button"
				variant="default"
				data-download-button=""
				title="定位到文件列表"
				onClick={handleClick}
				className={cn("w-full gap-1.5", className)}
			>
				<Download aria-hidden="true" />
				下载
			</Button>
			<SpotlightFrame
				target={TARGET_SELECTOR}
				shown={shown}
				attributes={{
					"data-download-spotlight": "",
					"data-shown": shown ? "" : undefined,
				}}
			/>
		</>
	);
}
