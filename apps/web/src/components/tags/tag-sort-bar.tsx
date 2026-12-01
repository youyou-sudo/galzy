import {
	FilterChip,
	type FilterOption,
} from "@web/components/shared/filter-chip";
import { useNavigate } from "@web/lib/nav";
import { formatCount } from "@web/lib";
import type { TagOrderKey, TagSortKey } from "@web/server/tags";

/**
 * 排序筛选的「依据」维度。顺序即下拉里的顺序；标签库这边「热度」同时给出
 * 三种口径：累计收录游戏数（count）、累计浏览量（views），以及按时间窗切分
 * 的本周 / 本月热门（hotWeek / hotMonth，数据源为窗口内标签浏览量）。
 */
export const TAG_SORT_ITEMS: ReadonlyArray<{ key: TagSortKey; label: string }> =
	[
		{ key: "hotWeek", label: "本周热门" },
		{ key: "hotMonth", label: "本月热门" },
		{ key: "views", label: "总浏览量" },
		{ key: "count", label: "收录数量" },
		{ key: "name", label: "名称" },
	];

/**
 * 「正序 / 倒序」指的是**榜单自然顺序**及其反向，而不是「从小到大」：
 * 热榜的自然顺序是第一名在前（数值从大到小），名称的自然顺序是 A→Z。
 * 因此正序对应的底层方向随依据而变 —— 数值指标用 desc、名称用 asc。
 *
 * URL / API 里的 order 始终是物理方向（desc 降序、asc 升序），映射只发生在
 * 这一层，接口本身不需要知道「正序」这个概念。
 */
const naturalOrder = (sort: TagSortKey): TagOrderKey =>
	sort === "name" ? "asc" : "desc";

const reverseOrder = (order: TagOrderKey): TagOrderKey =>
	order === "asc" ? "desc" : "asc";

/** 换依据时把「正序 / 倒序」的语义平移过去，标签文字不跟着反转 */
const remapOrder = (
	from: TagSortKey,
	order: TagOrderKey,
	to: TagSortKey,
): TagOrderKey => {
	if (from === to) return order;
	const wasNatural = order === naturalOrder(from);
	return wasNatural ? naturalOrder(to) : reverseOrder(naturalOrder(to));
};

/**
 * 排序 chip 的选项：与 games 列表共用 shared/filter-chip，外观即后台列表的
 * 筛选 chip（filter 图标 + 名称 | 当前值 + 下拉）。这里不再用 ui/select ——
 * 全站的下拉筛选只保留一种材质。
 */
const TAG_SORT_OPTIONS: FilterOption[] = TAG_SORT_ITEMS.map(
	({ key, label }) => ({
		value: key,
		label,
	}),
);

type TagMetric = {
	name: string;
	vnCount: number;
	views: number;
	viewsWeek: number;
	viewsMonth: number;
};

/**
 * 行内 tooltip：所有口径都给全 —— 列表尾部固定显示收录数，浏览量只在这里出现，
 * 排序切到「总浏览量」/「本周热门」/「本月热门」时用户仍然能对上号。
 * 三个浏览量都走 formatCount：上万之后原样写会撑长气泡（88.1K 比 88126 好读），
 * 收录数不折算 —— 它是「多少部作品」，和列表尾部那一列必须逐字对齐。
 */
export const tagMetricsTitle = (tag: TagMetric) =>
	`${tag.name}（收录 ${tag.vnCount} · 总浏览 ${formatCount(tag.views)} · 周 ${formatCount(tag.viewsWeek)} · 月 ${formatCount(tag.viewsMonth)}）`;

type TagSortBarProps = { value: TagSortKey; order: TagOrderKey } & (
	| { scope: "hub" }
	| { scope: "category"; categoryKey: string }
);

/**
 * 标签排序筛选条：「排序」chip（本周热门 / 本月热门 / 总浏览量 / 收录数量 /
 * 名称）+「方向」chip（正序 / 倒序），与后台列表工具条、游戏列表是同一个
 * shared/filter-chip 组件。标签库（一次切换对所有分类块生效）与分类页共用。
 *
 * 排序状态进 URL（sort + order）：可分享、可回退，SSR 直出目标顺序，路由
 * loader 也能按这个值预取。两个维度相互独立 —— 换依据时「正序 / 倒序」的
 * 选择保持不变（底层方向按上面的 naturalOrder 平移），换方向不影响依据。
 */
export function TagSortBar(props: TagSortBarProps) {
	const navigate = useNavigate();
	// 默认（总浏览量 + 正序）就是热榜自然顺序：第一名在前
	const orderOptions: FilterOption[] = [
		{ value: naturalOrder(props.value), label: "正序" },
		{ value: reverseOrder(naturalOrder(props.value)), label: "倒序" },
	];

	const go = (next: { sort?: TagSortKey; order?: TagOrderKey }) => {
		const search = {
			sort: next.sort ?? props.value,
			order:
				next.order ??
				(next.sort
					? remapOrder(props.value, props.order, next.sort)
					: props.order),
		};
		if (props.scope === "hub") {
			navigate({
				to: "/tags",
				search,
				replace: true,
				resetScroll: false,
				// 只是同页参数变化，不需要整页 View Transition 过渡
				viewTransition: false,
			});
			return;
		}
		navigate({
			to: "/tags/category/:categoryKey",
			params: { categoryKey: props.categoryKey },
			search,
			replace: true,
			resetScroll: false,
			viewTransition: false,
		});
	};

	return (
		<div className="flex flex-wrap gap-2 items-center">
			<FilterChip
				filter={{
					id: "sort",
					label: "排序",
					value: props.value,
					hideAll: true,
					options: TAG_SORT_OPTIONS,
					onChange: (next) => {
						if (next && next !== props.value) go({ sort: next as TagSortKey });
					},
				}}
			/>
			<FilterChip
				filter={{
					id: "order",
					label: "方向",
					value: props.order,
					hideAll: true,
					options: orderOptions,
					onChange: (next) => {
						if (next && next !== props.order)
							go({ order: next as TagOrderKey });
					},
				}}
			/>
		</div>
	);
}
