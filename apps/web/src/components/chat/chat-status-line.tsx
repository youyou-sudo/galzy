import { Loader2, Search } from "lucide-react";

type Props = {
	lines: Array<{ query?: string; index?: string }>;
	active: boolean;
};

/** 检索进度提示（§6.1）：进行中显示当前 query，多次检索合并为「已检索 n 次」，结束后收起。 */
export function ChatStatusLine({ lines, active }: Props) {
	if (lines.length === 0) return null;
	if (!active) {
		return (
			<p className="mb-1 text-xs text-muted-foreground">
				已检索 {lines.length} 次
			</p>
		);
	}
	const last = lines[lines.length - 1];
	const label =
		lines.length > 1
			? `正在检索（第 ${lines.length} 次）${last?.query ? `：${last.query}` : "…"}`
			: `正在检索${last?.query ? `：${last.query}` : "…"}`;
	return (
		<p className="flex gap-1.5 items-center mb-1 text-xs text-muted-foreground">
			{active && !lines.length ? (
				<Loader2 className="size-3 animate-spin" />
			) : (
				<Search className="size-3" />
			)}
			{label}
		</p>
	);
}
