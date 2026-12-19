import { preferredTitleFrom } from "@web/lib/game-title";
import { Link } from "@web/lib/nav";
import { Image } from "@unpic/react";
import { Star } from "lucide-react";
import { useState } from "react";
import type { ChatSourceItem } from "./chat-types";

function yearOf(releasedFirst: string | null): string | null {
	if (!releasedFirst) return null;
	const year = releasedFirst.slice(0, 4);
	return /^\d{4}$/.test(year) ? year : null;
}

function SourceCover({ item }: { item: ChatSourceItem }) {
	const [failed, setFailed] = useState(false);
	if (!item.coverUrl || failed) {
		return (
			<div className="flex justify-center items-center w-16 h-[88px] text-xs bg-muted rounded-md text-muted-foreground">
				暂无封面
			</div>
		);
	}
	return (
		<div className="overflow-hidden w-16 h-[88px] bg-muted rounded-md">
			<Image
				src={item.coverUrl}
				alt=""
				width={64}
				height={88}
				className="object-cover w-full h-full"
				onError={() => setFailed(true)}
			/>
		</div>
	);
}

/** 来源卡片区（§6.5）：桌面 2 列网格，移动端横向滚动；同一 id 只展示一次。 */
export function ChatSources({ items }: { items: ChatSourceItem[] }) {
	if (items.length === 0) return null;
	return (
		<section className="mt-3" aria-label="来源">
			<h4 className="mb-2 text-xs font-medium text-muted-foreground">
				来源（{items.length}）
			</h4>
			<div className="flex gap-3 pb-1 overflow-x-auto snap-x snap-mandatory md:grid md:grid-cols-2 md:overflow-visible">
				{items.map((item) => {
					const title =
						preferredTitleFrom(item.titles_obj, item.olang) || item.id;
					const year = yearOf(item.releasedFirst);
					const subtitle = [
						item.rating != null ? `评分 ${item.rating.toFixed(1)}` : null,
						year,
					]
						.filter(Boolean)
						.join(" · ");
					return (
						<Link
							key={item.id}
							to={item.url}
							className="flex gap-3 items-center p-2 w-[62vw] md:w-auto min-w-[62vw] md:min-w-0 shrink-0 snap-start rounded-xl border border-border bg-card transition-colors outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							<SourceCover item={item} />
							<div className="min-w-0">
								<div className="text-sm font-medium line-clamp-2">
									{title}
								</div>
								{subtitle ? (
									<div className="flex gap-1 items-center mt-1 text-xs text-muted-foreground">
										<Star className="size-3" />
										{subtitle}
									</div>
								) : null}
							</div>
						</Link>
					);
				})}
			</div>
		</section>
	);
}
