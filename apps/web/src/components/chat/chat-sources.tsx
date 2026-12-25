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

function getCardMeta(item: ChatSourceItem): {
	primary: string;
	secondary?: string;
} {
	if (item.updatedAt) {
		const rel = relativeTime(item.updatedAt);
		if (rel) return { primary: rel };
	}
	const rating = item.rating != null ? `评分 ${item.rating.toFixed(1)}` : null;
	const date = item.releasedFirst ? item.releasedFirst.slice(0, 10) : null;
	if (rating && date) return { primary: rating, secondary: date };
	if (rating) return { primary: rating };
	if (date) return { primary: date };
	return { primary: "站内收录" };
}

function horizontalFadeMask(
	canLeft: boolean,
	canRight: boolean,
): string | undefined {
	if (canLeft && canRight) {
		return "linear-gradient(to right, transparent 0, black 40px, black calc(100% - 40px), transparent 100%)";
	}
	if (canRight) {
		return "linear-gradient(to right, black 0, black calc(100% - 40px), transparent 100%)";
	}
	if (canLeft) {
		return "linear-gradient(to right, transparent 0, black 40px, black 100%)";
	}
	return undefined;
}

function SourceCover({ item, title }: { item: ChatSourceItem; title: string }) {
	const [failed, setFailed] = useState(false);
	if (!item.coverUrl || failed) {
		return (
			<div className="flex justify-center items-center w-full aspect-[9/13] text-xs bg-muted/50 text-muted-foreground">
				暂无封面
			</div>
		);
	}
	return (
		<div className="overflow-hidden relative w-full aspect-[9/13] bg-muted/40">
			<Image
				src={item.coverUrl}
				alt={title}
				width={192}
				height={277}
				className="object-cover w-full h-full transition duration-500 ease-out group-hover/source-card:scale-105"
				onError={() => setFailed(true)}
			/>
		</div>
	);
}

/**
 * 横向作品封面卡片轮播：
 * 尺寸与站内 GameCard 一致（桌面 192px 宽、9/13 竖版封面），底部保留评分与发售日，
 * 横向可滚动时在对应边缘通过 CSS mask-image 施加自适应深浅色与壁纸背景的渐变遮罩。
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
		const observer =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(onResize)
				: null;
		observer?.observe(el);
		return () => {
			window.removeEventListener("resize", onResize);
			observer?.disconnect();
		};
	}, [items.length, updateScrollButtons]);

	if (items.length === 0) return null;

	const scrollByOffset = (dir: -1 | 1) => {
		const el = scrollerRef.current;
		if (!el) return;
		const step = Math.max(204, Math.floor(el.clientWidth * 0.72));
		el.scrollBy({ left: dir * step, behavior: "smooth" });
	};

	const maskImage = horizontalFadeMask(canLeft, canRight);

	return (
		<section
			aria-label={`相关作品（${items.length}）`}
			data-chat-sources
			className="relative my-2 w-full not-prose group/carousel"
		>
			<div
				ref={scrollerRef}
				onScroll={updateScrollButtons}
				data-fade-left={canLeft ? "true" : undefined}
				data-fade-right={canRight ? "true" : undefined}
				style={
					maskImage ? { maskImage, WebkitMaskImage: maskImage } : undefined
				}
				className="flex overflow-x-auto gap-3 pb-1 scroll-smooth snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			>
				{items.map((item) => {
					const title =
						preferredTitleFrom(item.titles_obj, item.olang) || item.id;
					const meta = getCardMeta(item);
					return (
						<Link
							key={item.id}
							to={item.url}
							title={title}
							className="group/source-card flex overflow-hidden flex-col w-[148px] sm:w-[192px] shrink-0 snap-start rounded-xl border border-border/60 bg-card/60 text-foreground no-underline transition-colors outline-none hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-ring/60"
						>
							<SourceCover item={item} title={title} />
							<div className="flex flex-col flex-1 gap-1.5 justify-between px-2.5 py-2 bg-card/85">
								<div className="text-xs sm:text-sm font-medium truncate text-foreground/85 transition-colors duration-200 group-hover/source-card:text-primary">
									{title}
								</div>
								<div className="flex gap-1.5 justify-between items-center text-[11px] tabular-nums text-muted-foreground">
									<span className="flex gap-1 items-center min-w-0 truncate">
										<LayoutGridIcon className="size-3 opacity-70 shrink-0" />
										<span className="truncate">{meta.primary}</span>
									</span>
									{meta.secondary ? (
										<span className="shrink-0">{meta.secondary}</span>
									) : null}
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

			{canRight ? (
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
