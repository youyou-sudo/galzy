/**
 * 移动端可视视口（Visual Viewport）与软键盘几何计算工具。
 *
 * 同时兼容两类移动浏览器软键盘行为：
 * 1. `resizes-visual`（iOS Safari、现代 Android Chrome）：布局视口不变，
 *    `visualViewport.height` 缩小且/或 `visualViewport.offsetTop` 偏移。
 * 2. `resizes-content`（部分 Android WebView）：`innerHeight` 与 `visualViewport.height`
 *    同步缩小，需结合未聚焦输入态记录的 `baselineHeight` 判断软键盘是否弹出。
 */

export type VisualViewportMetrics = {
	/** 可视视口相对布局视口顶部的偏移（px） */
	offsetTop: number;
	/** 可视视口高度（px） */
	height: number;
	/** 可视视口底边（输入法上沿）在 `position: fixed` 坐标系中的 Y 坐标（px） */
	visualBottom: number;
	/** 软键盘是否处于弹出态 */
	keyboardOpen: boolean;
};

const NON_TEXT_INPUT_TYPES = new Set([
	"button",
	"checkbox",
	"color",
	"file",
	"hidden",
	"image",
	"radio",
	"range",
	"reset",
	"submit",
]);

export function isEditableElement(el: Element | null): boolean {
	if (!el || !(el instanceof HTMLElement)) return false;
	if (el.tagName === "TEXTAREA") return true;
	if (el.tagName === "INPUT") {
		const type = ((el as HTMLInputElement).type || "text").toLowerCase();
		return !NON_TEXT_INPUT_TYPES.has(type);
	}
	return Boolean(el.isContentEditable);
}

export function computeVisualViewportMetrics(params: {
	innerHeight: number;
	clientHeight: number;
	baselineHeight: number;
	visualHeight: number | null;
	visualOffsetTop: number;
	editableFocused: boolean;
}): VisualViewportMetrics {
	const layoutHeight = Math.max(params.innerHeight, params.clientHeight, 0);
	const height =
		params.visualHeight !== null && params.visualHeight > 0
			? params.visualHeight
			: layoutHeight;
	const offsetTop = Math.max(0, params.visualOffsetTop);
	const visualBottom = Math.round(offsetTop + height);

	const shrunkVsLayout = height > 0 && height < layoutHeight - 80;
	const shiftedVisual = offsetTop > 1;
	const shrunkVsBaseline =
		params.editableFocused &&
		params.baselineHeight > 0 &&
		height > 0 &&
		height < params.baselineHeight - 100;

	return {
		offsetTop: Math.round(offsetTop),
		height: Math.round(height),
		visualBottom,
		keyboardOpen: shrunkVsLayout || shiftedVisual || shrunkVsBaseline,
	};
}
