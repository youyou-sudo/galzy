import { Image } from "@unpic/react";
import { preferredTitleFrom } from "@web/lib/game-title";
import { Link } from "@web/lib/nav";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	LayoutGridIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { relativeTime } from "./chat-history-store";
import type { ChatSourceItem } from "./chat-types";

function formatCardMeta(item: ChatSourceItem): string {
	if (item.updatedAt) {
		const rel = relativeTime(item.updatedAt);
		if (rel) return rel;
	}
	const parts: string[] = [];
	if (item.rating != null) {
		parts.push(`评分 ${item.rating.toFixed(1)}`);
	}
	if (item.releasedFirst) {
		parts.push(item.releasedFirst.slice(0, 10));
	}
	if (parts.length > 0) return parts.join(" · ");
	return "站内收录";
}

function SourceCover({ item, title }: { item: ChatSourceItem; title: string }) {
	const [failed, setFailed] = useState(false);
	if (!item.coverUrl || failed) {
		return (
			<div className="flex justify-center items-center w-full h-[136px] text-xs bg-muted/50 text-muted-foreground">
				暂无封面
			</div>
		);
	}
	return (
		<div className="overflow-hidden relative w-full h-[136px] bg-muted/40">
			{/* 氛围模糊底图：填充竖版/横版封面两侧留白 */}
			<img
				src={item.coverUrl}
				alt=""
				aria-hidden="true"
				loading="lazy"
				decoding="async"
				className="object-cover absolute inset-0 w-full h-full opacity-55 blur-xl scale-125 pointer-events-none select-none"
			/>
			<Image
				src={item.coverUrl}
				alt={title}
				width={210}
				height={136}
				className="object-contain relative z-10 w-full h-full"
				onError={() => setFailed(true)}
			/>
		</div>
	);
}

/**
 * 横向作品封面卡片轮播：
 * 对应截图设计 —— 顶部带氛围模糊背景的完整封面、下方作品标题与右下角元数据徽标，
 * 超出宽度时左右侧浮现圆形滚动按钮。
 */
export function ChatSources({ items }: { items: ChatSourceItem[] }) {
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const [canLeft, setCanLeft] = useState(false);
	const [canRight, setCanRight] = useState(false);

	const updateScrollButtons = useCallback(() => {
		const el = scrollerRef.current;
		if (!el) return;
		setCanLeft(el.scrollLeft > 4);
		setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
	}, []);

	useEffect(() => {
		updateScrollButtons();
		const el = scrollerRef.current;
		if (!el) return;
		const onResize = () => updateScrollButtons();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [items.length, updateScrollButtons]);

	if (items.length === 0) return null;

	const scrollByOffset = (dir: -1 | 1) => {
		const el = scrollerRef.current;
		if (!el) return;
		const step = Math.max(220, Math.floor(el.clientWidth * 0.72));
		el.scrollBy({ left: dir * step, behavior: "smooth" });
	};

	return (
		<section
			aria-label={`相关作品（${items.length}）`}
			data-chat-sources
			className="relative my-2 w-full not-prose group/carousel"
		>
			<div
				ref={scrollerRef}
				onScroll={updateScrollButtons}
				className="flex overflow-x-auto gap-3 pb-1 scroll-smooth snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			>
				{items.map((item) => {
					const title =
						preferredTitleFrom(item.titles_obj, item.olang) || item.id;
					const metaText = formatCardMeta(item);
					return (
						<Link
							key={item.id}
							to={item.url}
							title={title}
							className="flex overflow-hidden flex-col w-[192px] sm:w-[208px] shrink-0 snap-start rounded-xl border border-border/60 bg-card/60 text-foreground no-underline transition-colors outline-none hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							<SourceCover item={item} title={title} />
							<div className="flex flex-col flex-1 gap-3 justify-between p-3 bg-card/85">
								<div className="text-xs font-medium truncate text-foreground">
									{title}
								</div>
								<div className="flex gap-1 justify-end items-center text-[11px] text-muted-foreground">
									<LayoutGridIcon className="size-3 opacity-70 shrink-0" />
									<span className="truncate">{metaText}</span>
								</div>
							</div>
						</Link>
					);
				})}
			</div>

			{canLeft ? (
				<button
					type="button"
					aria-label="向左滚动作品卡片"
					onClick={() => scrollByOffset(-1)}
					className="flex absolute left-2 top-1/2 z-20 justify-center items-center rounded-full ring-1 shadow-md backdrop-blur-sm transition -translate-y-1/2 size-8 bg-background/85 text-foreground ring-border/70 hover:bg-background"
				>
					<ChevronLeftIcon className="size-4" />
				</button>
			) : null}

			{canRight || items.length > 4 ? (
				<button
					type="button"
					aria-label="向右滚动作品卡片"
					onClick={() => scrollByOffset(1)}
					className="flex absolute right-2 top-1/2 z-20 justify-center items-center rounded-full ring-1 shadow-md backdrop-blur-sm transition -translate-y-1/2 size-8 bg-background/85 text-foreground ring-border/70 hover:bg-background"
				>
					<ChevronRightIcon className="size-4" />
				</button>
			) : null}
		</section>
	);
}
