import { Button } from "@web/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@web/components/ui/dropdown-menu";
import { cn } from "@web/lib/utils";
import { ChevronDownIcon, FilterIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * 全站唯一的筛选 chip：一个「筛选图标 + 名称（| 当前值）+ 下拉箭头」的按钮，
 * 展开的菜单里是同一批选项。
 *
 * 后台列表工具条（DataTableToolbar）、任务筛选条、公开页的排序筛选全部复用这一份，
 * 不要再各自拼 Button/Select：外观只有这一套 —— 未生效时虚线描边，生效后实线 +
 * 常规文字色（不铺主色底，避免默认就是一片淡蓝），尺寸固定 h-8 / rounded-xl。
 */

export type FilterOption = {
	value: string;
	label: string;
	/** 可选：数量徽标（如「运行中 3」） */
	count?: number;
	icon?: ReactNode;
};

type FilterBase = {
	/** 用于 key 与无障碍名称 */
	id: string;
	/** chip 上显示的名称，如「状态」「排序」 */
	label: string;
	options: FilterOption[];
	/** 「全部」选项的展示文案，默认「全部{label}」 */
	allLabel?: string;
	/**
	 * 不渲染「全部」选项。排序 / 方向这类必须始终选一个的场景用它，
	 * 避免菜单里出现一个点了会清空排序的「全部排序」。
	 */
	hideAll?: boolean;
	/**
	 * 清空这一个维度的筛选。传入后 chip 右侧出现独立的「×」按钮，
	 * 用户不必为去掉一个条件再点开下拉去找「全部」。
	 */
	onClear?: () => void;
	/** chip 左侧图标，默认漏斗（FilterIcon）。 */
	icon?: ReactNode;
	/** 触发器附加类名（如固定宽度） */
	triggerClassName?: string;
};

/** 单选（value: string）或多选（value: string[]）。 */
export type Filter = FilterBase &
	(
		| { multi?: false; value: string; onChange: (value: string) => void }
		| { multi: true; value: string[]; onChange: (value: string[]) => void }
	);

/** chip 上要显示的「当前值」文案；null 表示这个维度未生效。 */
export function activeFilterLabel(filter: Filter): string | null {
	const selected = filter.multi
		? filter.value.length === 1
			? filter.value[0]
			: filter.value.length > 1
				? "__multi__"
				: ""
		: filter.value;
	if (!selected) return null;
	if (selected === "__multi__" && filter.multi) {
		return `${filter.value.length} 项`;
	}
	return (
		filter.options.find((option) => option.value === selected)?.label ??
		selected
	);
}

/**
 * 筛选触发器的统一外观：未生效时虚线描边，生效后实线 + 常规文字色。
 *
 * 刻意不铺 `bg-accent`：accent 是从品牌蓝派生出的极淡蓝（styles.css），
 * 铺上之后只要是「默认就有值」的筛选（排序、默认状态）整排都是淡蓝底，
 * 既像被禁用又抢视线。需要区分生效与否时靠描边虚实与文字色即可。
 *
 * 不走 FilterChip（如自定义下拉/气泡）的筛选控件也应该用它，保证同一排控件
 * 是同一种材质。
 */
export function filterTriggerClassName(active: boolean, extra?: string) {
	return cn(
		"gap-1.5 h-8 rounded-xl border-dashed font-normal",
		active && "border-solid text-foreground",
		extra,
	);
}

export function FilterChip({
	filter,
	className,
}: {
	filter: Filter;
	className?: string;
}) {
	const current = activeFilterLabel(filter);
	const active = current != null;
	const showClear = !!filter.onClear;
	const showAll = !filter.hideAll;

	const toggleOption = (value: string, isSelected: boolean) => {
		if (filter.multi) {
			const next = isSelected
				? filter.value.filter((item) => item !== value)
				: [...filter.value, value];
			filter.onChange(next);
			return;
		}
		filter.onChange(isSelected ? value : "");
	};

	const isSelected = (value: string) =>
		filter.multi ? filter.value.includes(value) : filter.value === value;

	const menu = (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="outline"
						size="sm"
						className={cn(
							filterTriggerClassName(active, filter.triggerClassName),
							className,
						)}
					/>
				}
			>
				{filter.icon ?? <FilterIcon className="size-3.5 opacity-60" />}
				{filter.label}
				{active && (
					<>
						<span className="w-px h-3.5 bg-border" />
						<span className="font-medium text-foreground">{current}</span>
					</>
				)}
				<ChevronDownIcon className="size-3 opacity-50" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-52">
				{/* GroupLabel 必须在 Menu.Group 内，否则 Base UI 抛 MenuGroupContext is missing */}
				<DropdownMenuGroup>
					<DropdownMenuLabel>{filter.label}</DropdownMenuLabel>
					{filter.multi ? (
						<>
							{filter.options.map((option) => (
								<DropdownMenuCheckboxItem
									key={option.value}
									checked={isSelected(option.value)}
									onCheckedChange={(checked) =>
										toggleOption(option.value, checked === true)
									}
								>
									{option.icon}
									<span className="flex-1 truncate">{option.label}</span>
									{typeof option.count === "number" && (
										<span className="text-xs tabular-nums text-muted-foreground">
											{option.count}
										</span>
									)}
								</DropdownMenuCheckboxItem>
							))}
						</>
					) : (
						<DropdownMenuRadioGroup
							value={filter.value}
							onValueChange={(value) =>
								filter.onChange(value === "__all__" ? "" : value)
							}
						>
							{showAll && (
								<DropdownMenuRadioItem value="__all__">
									{filter.allLabel ?? `全部${filter.label}`}
								</DropdownMenuRadioItem>
							)}
							{filter.options.map((option) => (
								<DropdownMenuRadioItem key={option.value} value={option.value}>
									{option.icon}
									<span className="flex-1 truncate">{option.label}</span>
									{typeof option.count === "number" && (
										<span className="text-xs tabular-nums text-muted-foreground">
											{option.count}
										</span>
									)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					)}
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);

	if (!showClear) return menu;

	// 「×」与下拉按钮是兄弟节点：button 内再套 button 是无效 HTML，
	// 且读屏会把「清空」念成筛选开关的一部分。
	return (
		<div className="inline-flex items-center">
			{menu}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				aria-label={`移除筛选：${filter.label}`}
				title={`移除筛选：${filter.label}`}
				onClick={(event) => {
					event.stopPropagation();
					filter.onClear?.();
				}}
				className="-ml-1 size-7 shrink-0 text-muted-foreground hover:text-foreground"
			>
				<XIcon className="size-3.5" />
			</Button>
		</div>
	);
}
