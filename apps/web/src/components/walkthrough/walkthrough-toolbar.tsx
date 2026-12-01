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
 * 语言三档切换：与全站筛选下拉同一套 chip（shared/filter-chip）。
 *
 * 之前这里是 ui/select 给 shadcn 表单用的默认外观（带边框、圆角 10），
 * 放在这排工具条里和左边的「视图切换」药丸组不是一套东西。现在改用
 * 全站统一的筛选 chip：尺寸 h-8 / rounded-xl，图标换成语言图标，
 * 视觉与后台列表的筛选、公开页的排序筛选完全一致。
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
