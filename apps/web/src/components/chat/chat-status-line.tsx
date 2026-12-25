import { cn } from "@web/lib/utils";
import { CheckIcon, ChevronDownIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import type { ChatToolStep } from "./chat-types";

type Props = {
	lines: ChatToolStep[];
	active: boolean;
};

function stepText(step: ChatToolStep, index: number): string {
	if (step.label?.trim()) return step.label.trim();
	if (step.query?.trim()) return `检索：${step.query.trim()}`;
	if (step.tool?.trim()) return `执行 ${step.tool.trim()}`;
	return `步骤 ${index + 1}`;
}

/**
 * 步骤运行状态栏（13px / 18px 紧凑扫读档，与 15px 回答正文形成清晰字号与行高层级，不加冗余分隔线）：
 * - 运行中：旋转指示器 + 当前并行步骤描述；
 * - 完成后：`✓ 喵喵一共查了 N 步 ⌄` 可折叠展开步骤明细。
 */
export function ChatStatusLine({ lines, active }: Props) {
	const [open, setOpen] = useState(false);

	if (lines.length === 0) return null;

	const last = lines[lines.length - 1];
	const activeLabel = last
		? stepText(last, lines.length - 1)
		: "喵喵正在翻找资料喵…";

	return (
		<div className="mb-1.5 w-full">
			<button
				type="button"
				onClick={() => setOpen((prev) => !prev)}
				aria-expanded={open}
				className="inline-flex gap-1.5 items-center py-0.5 text-[13px] leading-[18px] tabular-nums text-muted-foreground transition-colors hover:text-foreground"
			>
				{active ? (
					<>
						<Loader2Icon className="size-3.5 animate-spin shrink-0" />
						<span className="truncate max-w-[70vw] sm:max-w-xl">
							{lines.length > 1
								? `喵喵正在同时翻 ${lines.length} 份资料（${activeLabel}）`
								: activeLabel}
						</span>
					</>
				) : (
					<>
						<CheckIcon className="size-3.5 shrink-0 text-muted-foreground" />
						<span>喵喵一共查了 {lines.length} 步</span>
					</>
				)}
				<ChevronDownIcon
					className={cn(
						"size-3.5 shrink-0 transition-transform duration-150",
						open && "rotate-180",
					)}
				/>
			</button>

			{open ? (
				<ol className="flex flex-col gap-1 pl-5 mt-1.5 text-[13px] leading-[18px] tabular-nums list-decimal text-muted-foreground">
					{lines.map((step, idx) => (
						<li key={step.id ?? `${idx}-${step.query ?? step.label ?? ""}`}>
							{stepText(step, idx)}
						</li>
					))}
				</ol>
			) : null}
		</div>
	);
}
