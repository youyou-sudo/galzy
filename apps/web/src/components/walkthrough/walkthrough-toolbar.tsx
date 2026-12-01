import { FilterChip } from "@web/components/shared/filter-chip";
import { cn } from "@web/lib/utils";
import { Languages } from "lucide-react";
import {
	isWalkthroughLang,
	WALKTHROUGH_LANG_LABELS,
	WALKTHROUGH_LANGS,
	WALKTHROUGH_VIEW_LABELS,
	WALKTHROUGH_VIEWS,
	type WalkthroughLang,
	type WalkthroughView,
} from "./types";

/** 分段控件（视图切换用）：整页只有一种「选项卡」的视觉语言 */
const groupClass =
	"inline-flex gap-0.5 p-0.5 bg-muted/40 rounded-xl ring-1 ring-border/60";

const itemClass = (active: boolean) =>
	cn(
		"px-2.5 h-8 text-sm font-medium rounded-lg transition-colors duration-200 sm:px-3",
		"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
		active
			? "text-foreground bg-muted/60"
			: "text-muted-foreground hover:text-foreground hover:bg-muted/60",
	);

/** 语言三档的下拉选项：顺序 = 界面顺序（中文 → 原文 → 双语） */
const LANG_ITEMS = WALKTHROUGH_LANGS.map((value) => ({
	value,
	label: WALKTHROUGH_LANG_LABELS[value],
}));

/**
 * 视图 / 语言切换（同一行，左视图、右语言）。
 *
 * 视图不再用大卡片：一屏里「角色路线卡 + 视图卡 + 段落目录」三排大块太吵，
 * 而且视图切换只是三个互斥选项，用与语言同一套药丸选项卡更轻、也更省高度。
 *
 * 两个选择都写进地址栏（view / lang），所以刷新与分享能还原同一个视图；
 * 切换本身是纯客户端状态，不触发 furin 页面取数（详见 use-shallow-search）。
 */
export function WalkthroughToolbar({
	view,
	lang,
	onViewChange,
	onLangChange,
}: {
	view: WalkthroughView;
	lang: WalkthroughLang;
	onViewChange: (view: WalkthroughView) => void;
	onLangChange: (lang: WalkthroughLang) => void;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-2">
			<div className="flex flex-wrap items-center gap-2">
				{/* 成组的分段按钮用 fieldset + 隐藏 legend：读屏会先报「视图切换」，
				    再逐个报「按角色，已按下」——纯 div + role=group 在部分读屏里会被略过 */}
				<fieldset className={cn(groupClass, "m-0 min-w-0 border-0")}>
					<legend className="sr-only">视图切换</legend>
					{WALKTHROUGH_VIEWS.map((item) => (
						<button
							aria-pressed={view === item}
							className={itemClass(view === item)}
							key={item}
							onClick={() => onViewChange(item)}
							type="button"
						>
							{WALKTHROUGH_VIEW_LABELS[item]}
						</button>
					))}
				</fieldset>
			</div>
			<WalkthroughLangSwitch lang={lang} onLangChange={onLangChange} />
		</div>
	);
}

/**
 * 语言三档切换：与全站筛选下拉同一个触发器（shared/filter-chip）。
 *
 * 触发器对齐站点 Select 的 sm 样式：实线描边、h-8、rounded-lg、px-2.5，
 * 内容只有当前档 + 箭头（语言图标保留，避免「中文」单看不知道是什么开关）。
 * 展开后是同款圆角菜单，选中项右侧带对勾。
 */
export function WalkthroughLangSwitch({
	lang,
	onLangChange,
}: {
	lang: WalkthroughLang;
	onLangChange: (lang: WalkthroughLang) => void;
}) {
	return (
		<FilterChip
			filter={{
				id: "lang",
				label: "语言",
				value: lang,
				hideAll: true,
				icon: <Languages aria-hidden className="size-3.5 opacity-60" />,
				options: LANG_ITEMS,
				onChange: (next) => {
					if (isWalkthroughLang(next)) onLangChange(next);
				},
			}}
		/>
	);
}
