import { Link } from "@web/lib/nav";
import type { ChatTagRankingWidget } from "./chat-types";

/**
 * 热门标签排行榜卡片（周榜 / 月榜 / 总榜）：
 * 对应截图设计 —— 顶部「热门标签  周榜」，行内左侧序号 + 标签名，右侧等宽千分位计数，
 * 列表超出高度可内部滚动并在底部呈现柔和渐隐过渡。
 */
export function ChatTagRankingCard({
	widget,
}: {
	widget: ChatTagRankingWidget;
}) {
	if (!widget.items || widget.items.length === 0) return null;

	const scrollable = widget.items.length > 7;

	return (
		<div
			data-chat-tag-ranking
			className="overflow-hidden relative my-2 w-full rounded-xl border border-border/60 bg-card/40 not-prose"
		>
			<div className="flex gap-2 items-baseline px-4 py-3 border-b border-border/50">
				<span className="text-sm font-semibold text-foreground">
					{widget.title}
				</span>
				<span className="text-xs text-muted-foreground">
					{widget.periodLabel}
				</span>
			</div>

			<div className="overflow-y-auto relative max-h-[304px] divide-y divide-border/40">
				{widget.items.map((item) => (
					<Link
						key={item.id}
						to={`/tags/${item.id}`}
						className="flex gap-3 justify-between items-center px-4 py-2.5 text-sm no-underline transition-colors hover:bg-muted/35"
					>
						<div className="flex gap-3 items-center min-w-0">
							<span className="w-5 font-mono text-xs text-right shrink-0 tabular-nums text-muted-foreground">
								{item.rank}
							</span>
							<span className="font-medium truncate text-foreground">
								{item.name}
							</span>
						</div>
						<span className="font-mono text-xs shrink-0 tabular-nums text-muted-foreground">
							{item.views.toLocaleString("en-US")}
						</span>
					</Link>
				))}
			</div>

			{scrollable ? (
				<div
					aria-hidden="true"
					className="inset-x-0 bottom-0 h-8 bg-gradient-to-t to-transparent pointer-events-none absolute from-background/85"
				/>
			) : null}
		</div>
	);
}
