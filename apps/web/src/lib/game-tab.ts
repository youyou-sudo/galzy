/**
 * 条目页（`/:id` 及其页签）的页签判定 —— 纯函数、**不依赖任何 UI 模块**。
 *
 * 单独成文件的原因：页签判定过去住在 `components/home/game/GameTabs.tsx` 里，
 * 而布局壳（`game-layout-page.tsx`）、pending 态（`game-detail-pending.tsx`）都要用它
 * 决定「下载提示 / 页内广告要不要渲染」。判定逻辑本身只是字符串处理，拆到 lib 后
 * 三处共用同一份实现（单一事实来源，见 GameTabs 的 re-export），以后新增页签只改这里。
 */

/** `/:id/<segment>` 中属于页签的第二段；其余（含 `/:id` 本身）归默认的下载页签 */
const TAB_SEGMENTS = new Set([
	"characters",
	"walkthrough",
	"comment",
	"translate",
	"relations",
]);

/**
 * 由 pathname 推断当前页签：/<id>/<segment> 的第二段属于页签段就用它，
 * 否则（含 /<id> 本身，以及 walkthrough 下嵌套的 /:walkthroughId）归到默认的下载页签。
 * 详情页 pending 态（game-detail-pending.tsx）复用同一判定，避免两处逻辑漂移：
 * 以后新增页签只改这里，pending 的内容区骨架不会掉回文件列表。
 */
export function gameTabOf(pathname: string): string {
	const segment = pathname.split("/").filter(Boolean)[1];
	return segment && TAB_SEGMENTS.has(segment) ? segment : "download";
}
