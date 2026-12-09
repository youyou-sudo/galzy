import { isGameRouteId } from "@web/lib/game-id";

/**
 * 条目页（`/:id` 及其页签）的页签判定 —— 纯函数、**不依赖任何 UI 模块**。
 *
 * 单独成文件的原因：根布局（`pages/__root.tsx`）也要判断「当前页面该不该出广告」，
 * 而页签判定过去住在 `components/home/game/GameTabs.tsx` 里。根布局是全站公共
 * chunk，若从那里 import 组件文件，会把 Tabs/图标/锚点滚动等 UI 依赖一起拖进
 * 首屏 bundle。判定逻辑本身只是字符串处理，拆到 lib 后根布局与页签组件共用同一
 * 份实现（单一事实来源，见 GameTabs 的 re-export）。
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

/** 去掉 query / hash，只留路径段（调用方可能传 href 而不只是 pathname） */
function pathOnly(pathname: string): string {
	return pathname.split(/[?#]/)[0] ?? "";
}

/**
 * 是否是条目页（`/:id`、`/:id/characters`、`/:id/walkthrough/<id>` …）。
 *
 * 判据是「第一段能当路由 id」而不是「第一段看起来不像已知路由」：`/games`、
 * `/search`、`/tags/xxx`、`/topics/…` 等顶层路由的首段都不是 `vNNN` / `kgX`，
 * 因此不会被误判成条目页（反过来写黑名单迟早漏掉新增的顶层路由）。
 */
export function isGamePagePath(pathname: string): boolean {
	const firstSegment = pathOnly(pathname).split("/").find(Boolean);
	return firstSegment !== undefined && isGameRouteId(firstSegment);
}

/**
 * 当前页面是否显示广告（顶部横幅 / 页内广告块共用这一个判据）。
 *
 * 条目页的广告**只属于下载页签**：详情、攻略、讨论、统计、系列这些页签里没有
 * 可下载的文件，机场推荐（「如无法下载 / 速度慢…」）与下载提示在那些页面上
 * 纯属噪音，也会把阅读攻略/讨论的版面挤走。非条目页（首页、列表、搜索、标签…）
 * 的广告位保持原样，不受此判据影响。
 */
export function showsGameAds(pathname: string): boolean {
	const path = pathOnly(pathname);
	if (!isGamePagePath(path)) return true;
	return gameTabOf(path) === "download";
}
