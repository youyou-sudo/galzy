import { BBCodeRenderer } from "@web/components/bbcode";
import {
	type AnchorScroll,
	scrollElementToTop,
} from "@web/lib/anchor-scroll";
import { useLocation } from "@web/lib/nav";
import { useEffect } from "react";

/**
 * 游戏简介完整版：落在条目页「详情」页签（/:id/characters）的角色列表上方。
 *
 * 概览卡只露截断预览，点「查看更多」跳到这里 —— 所以完整版需要一个可定位的
 * 锚点（`#game-description`）。定位走 `@web/lib/anchor-scroll` 的缓慢滚动，
 * 与攻略页签切页时锚定页签栏、评论锚点跳到 `#comment-<id>` 是同一份手感：
 * 约 0.7s 缓入缓出滚过去，而不是被浏览器原生 hash 跳转瞬间甩过去。
 *
 * 跨页签跳转时元素在 pushState 那一刻还不存在，原生 hash 跳转扑空，正好由
 * 这里的 effect 接管慢滚；同页 hash 变化靠 `hashchange` 补上。已经在目标
 * 位置时 anchor-scroll 首帧判定到位直接跳过，不会演一遍空动画。
 */
export const GAME_DESCRIPTION_ANCHOR_ID = "game-description";

/**
 * 详情页各分区的标题样式：游戏简介 / 登场角色共用同一档字号，
 * 两个区块在同一列里并排，标题大小不能各说各话。
 */
export const gameSectionTitleClass =
	"text-sm font-semibold tracking-wide text-foreground/85";

type GameDescriptionSource = {
	vn?: { description?: string | null } | null;
	otherData?: { description?: string | null } | null;
} | null;

/** 简介正文来源：站内整理版（otherData）优先，没有再回退 VNDB 原文。 */
export function gameDescriptionText(game: GameDescriptionSource): string {
	return game?.otherData?.description || game?.vn?.description || "";
}

/** 正在播的那段慢滚：新的一段开始前先停掉，避免两段动画抢同一个滚动 */
let activeScroll: AnchorScroll | null = null;

/**
 * 缓慢滚到简介锚点。锚点还没渲染（不在「详情」页签）时返回 false ——
 * 那种情况交给正常导航，跨页抵达后由 GameDescription 的 effect 接着慢滚。
 */
export function scrollToGameDescription(): boolean {
	if (typeof document === "undefined") return false;
	const element = document.getElementById(GAME_DESCRIPTION_ANCHOR_ID);
	if (!element) return false;
	activeScroll?.();
	activeScroll = scrollElementToTop(element);
	return true;
}

export function cancelGameDescriptionScroll(): void {
	activeScroll?.();
	activeScroll = null;
}

/**
 * 「查看更多」的点击处理。
 *
 * 已经在「详情」页签时（简介锚点在 DOM 里），furin 不会拦截「同路径 + hash」
 * 的点击，浏览器会自己执行原生 hash 跳转 —— 那一跳是瞬间的，用户从上方滑
 * 回概览卡再点一次就会看到画面闪过去。所以这里拦掉默认行为、改由我们慢滚，
 * 顺手用 replaceState 把锚点写回地址栏（它不触发原生跳转，也不会触发
 * hashchange，动画不会被自己打断）。
 *
 * 不在本页时什么都不做，让 Link 正常导航。
 */
export function handleGameDescriptionLinkClick(event: {
	preventDefault: () => void;
}): void {
	if (!scrollToGameDescription()) return;
	event.preventDefault();
	if (typeof window === "undefined") return;
	const { pathname, search } = window.location;
	const target = `${pathname}${search}#${GAME_DESCRIPTION_ANCHOR_ID}`;
	if (window.location.hash === `#${GAME_DESCRIPTION_ANCHOR_ID}`) return;
	window.history.replaceState(window.history.state, "", target);
}

/** 地址栏 hash 命中简介锚点时，缓慢滚到简介区；卸载/重滚时取消上一段动画。 */
function useGameDescriptionAnchor() {
	// 地址信号用 nav 的 useLocation（patch 过 pushState）：站内切页签时地址栏先
	// 提交、furin 路由后提交，href 每次切页都会变；只靠 hashchange 会漏掉
	// 「已在详情页又点一次查看更多」这种 hash 没变的路径。
	const { href } = useLocation();

	useEffect(() => {
		const scrollToDescription = () => {
			if (window.location.hash !== `#${GAME_DESCRIPTION_ANCHOR_ID}`) return;
			// 锚点还没渲染出来（本组件还没挂）时什么都不做，等它挂上再说
			scrollToGameDescription();
		};

		scrollToDescription();
		// 页内 hash 变化（例如手改地址栏 / 外部链接）：只能靠 hashchange 收到
		window.addEventListener("hashchange", scrollToDescription);
		return () => {
			window.removeEventListener("hashchange", scrollToDescription);
			cancelGameDescriptionScroll();
		};
	}, [href]);
}

export function GameDescription({
	description,
}: {
	description?: string | null;
}) {
	useGameDescriptionAnchor();

	if (!description) return null;

	// 撑满内容卡内部宽度：不再用 max-w-3xl 限宽，否则长行会提前折行
	return (
		<section id={GAME_DESCRIPTION_ANCHOR_ID} className="w-full min-w-0">
			<h2 className={gameSectionTitleClass}>游戏简介</h2>
			<div className="mt-1.5 text-sm leading-relaxed text-foreground/85">
				<BBCodeRenderer text={description} />
			</div>
		</section>
	);
}
