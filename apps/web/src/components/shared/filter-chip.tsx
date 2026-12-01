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
import { ChevronDownIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * 全站唯一的筛选下拉：一枚紧凑的 Select 触发器（当前值 + 箭头），展开后是
 * 同款圆角菜单，选中项右侧带对勾。
 *
 * 外观对齐 `ui/select` 的 sm 触发器（也是 newapi-index 里排序下拉的写法）：
 * 实线描边、h-8、rounded-lg、px-2.5、text-sm；未选中时值文案用 placeholder 的
 * 灰色（原来的「全部状态 / 全部类型」就是这个位置）。
 *
 * 不铺主色底：accent 是从品牌蓝派生的极淡蓝，铺上之后凡是「默认就有值」的筛选
 * （排序、默认状态）整排都是淡蓝底，既像禁用又抢视线。
 *
 * 后台列表工具条（DataTableToolbar）、任务筛选条、公开页的排序/语言全部复用这一份；
 * 需要多选或气泡式高级筛选的控件（任务队列多选）仍用 DropdownMenu/Popover，但触发器
 * 必须用这里的 {@link filterTriggerClassName}。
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
	/** 这个筛选维度的名称，如「状态」「排序」；未选中时拼成「全部{label}」 */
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
	 * 清空这一个维度的筛选。传入后触发器右侧出现独立的「×」按钮，
	 * 用户不必为去掉一个条件再点开下拉去找「全部」。
	 */
	onClear?: () => void;
	/** 触发器开头的图标（默认没有；语言这类需要标识的维度才用） */
	icon?: ReactNode;
	/** 触发器附加类名（如固定宽度） */
	triggerClassName?: string;
	/** 菜单附加类名（如更宽的下拉） */
	contentClassName?: string;
};

/** 单选（value: string）或多选（value: string[]）。 */
export type Filter = FilterBase &
	(
		| { multi?: false; value: string; onChange: (value: string) => void }
		| { multi: true; value: string[]; onChange: (value: string[]) => void }
	);

/** 触发器上要显示的「当前值」文案；null 表示这个维度未生效。 */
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
 * 筛选触发器的统一外观：与 `ui/select` 的 sm 触发器同一套材质。
 * `unset` 时文字走 placeholder 灰，和 Select 未选中时的视觉一致。
 *
 * 不走 FilterChip（如任务队列多选、高级筛选气泡）的控件也用这个，
 * 保证同一排控件是同一种材质。
 */
export function filterTriggerClassName(unset: boolean, extra?: string) {
	return cn(
		"gap-1.5 h-8 w-fit rounded-lg border border-input bg-background px-2.5 text-sm font-normal",
		"hover:bg-muted/60",
		unset && "text-muted-foreground",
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
	const shown = current ?? filter.allLabel ?? `全部${filter.label}`;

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

	const itemClassName = "py-1.5 pl-2";

	const menu = (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="outline"
						size="sm"
						className={cn(
							filterTriggerClassName(!active, filter.triggerClassName),
							className,
						)}
					/>
				}
			>
				{filter.icon}
				<span className="truncate max-w-48">{shown}</span>
				<ChevronDownIcon className="size-3.5 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				className={cn("w-52", filter.contentClassName)}
			>
				{/* GroupLabel 必须在 Menu.Group 内，否则 Base UI 抛 MenuGroupContext is missing */}
				<DropdownMenuGroup>
					<DropdownMenuLabel>{filter.label}</DropdownMenuLabel>
					{filter.multi ? (
						<>
							{filter.options.map((option) => (
								<DropdownMenuCheckboxItem
									key={option.value}
									className={itemClassName}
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
								<DropdownMenuRadioItem
									className={itemClassName}
									value="__all__"
								>
									{filter.allLabel ?? `全部${filter.label}`}
								</DropdownMenuRadioItem>
							)}
							{filter.options.map((option) => (
								<DropdownMenuRadioItem
									key={option.value}
									className={itemClassName}
									value={option.value}
								>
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
