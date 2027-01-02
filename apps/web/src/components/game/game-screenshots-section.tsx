import { useSelector } from "@tanstack/react-store";
import { gameSectionTitleClass } from "@web/components/game/game-description";
import { useThumbHashDataUrl } from "@web/lib/image";
import { cn } from "@web/lib/utils";
import type { getGameScreenshots } from "@web/server/game";
import { r18Store } from "@web/stores/r18Store";
import { EyeOff, X } from "lucide-react";
import {
	type MutableRefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { PhotoSlider } from "react-photo-view";

type GameScreenshotsResult = NonNullable<
	Awaited<ReturnType<typeof getGameScreenshots>>
>;
export type GameScreenshotItem = GameScreenshotsResult["screenshots"][number];

/** 灯箱垫在历史栈里的同 URL 条目标记（与 GameCoverLightbox 保持一致）。 */
const LIGHTBOX_HISTORY_MARKER = "__galzyScreenshotLightbox";

function pushLightboxHistoryEntry(): boolean {
	try {
		const state = {
			...window.history.state,
			[LIGHTBOX_HISTORY_MARKER]: true,
		};
		History.prototype.pushState.call(
			window.history,
			state,
			"",
			window.location.href,
		);
		return true;
	} catch {
		return false;
	}
}

function ScreenshotThumb({
	alt,
	index,
	isHidden,
	item,
	onClick,
	registerOriginRef,
}: {
	alt: string;
	index: number;
	isHidden: boolean;
	item: GameScreenshotItem;
	onClick: (index: number) => void;
	registerOriginRef: (index: number, el: HTMLElement | null) => void;
}) {
	const [loaded, setLoaded] = useState(false);
	const thumbhashUrl = useThumbHashDataUrl(item.thumbhash);

	return (
		<button
			aria-label={isHidden ? `显示第 ${index + 1} 张 R18 截图` : `查看 ${alt}`}
			className="group overflow-hidden relative aspect-video w-full bg-muted/40 rounded-xl ring-1 cursor-zoom-in ring-border/60 outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:ring-ring/60"
			onClick={() => onClick(index)}
			ref={(el) => registerOriginRef(index, el)}
			type="button"
		>
			{thumbhashUrl && !loaded ? (
				<img
					alt=""
					aria-hidden="true"
					className={cn(
						"absolute inset-0 w-full h-full object-cover",
						isHidden && "blur-xl scale-110",
					)}
					src={thumbhashUrl}
				/>
			) : null}
			<img
				alt={alt}
				className={cn(
					"relative w-full h-full object-cover transition-transform duration-300 group-hover:scale-105",
					isHidden && "blur-xl scale-110 group-hover:scale-110",
				)}
				decoding="async"
				height={item.thumbnailHeight ?? item.height ?? undefined}
				loading="lazy"
				onLoad={() => setLoaded(true)}
				src={item.thumbnailUrl}
				width={item.thumbnailWidth ?? item.width ?? undefined}
			/>
			{isHidden ? (
				<span className="absolute inset-0 z-10 flex flex-col gap-1 justify-center items-center bg-black/35 text-white/95">
					<EyeOff aria-hidden="true" className="size-4" />
					<span className="px-2 py-0.5 text-[11px] font-medium bg-black/55 rounded-full backdrop-blur-sm">
						R18 · 点击查看
					</span>
				</span>
			) : null}
		</button>
	);
}

function LightboxThumbStrip({
	activeIndex,
	isItemHidden,
	onSelect,
	screenshots,
}: {
	activeIndex: number;
	isItemHidden: (item: GameScreenshotItem) => boolean;
	onSelect: (index: number) => void;
	screenshots: GameScreenshotItem[];
}) {
	const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

	useEffect(() => {
		const activeEl = itemRefs.current[activeIndex];
		activeEl?.scrollIntoView({
			behavior: "smooth",
			block: "nearest",
			inline: "center",
		});
	}, [activeIndex]);

	return (
		<div
			aria-label="截图缩略图列表"
			className="galzy-lightbox__thumbs"
			onClick={(event) => event.stopPropagation()}
			onKeyDown={(event) => event.stopPropagation()}
			role="tablist"
		>
			{screenshots.map((item, i) => {
				const active = i === activeIndex;
				const hidden = isItemHidden(item);
				return (
					<button
						aria-label={`切换到第 ${i + 1} 张截图`}
						aria-selected={active}
						className={cn(
							"galzy-lightbox__thumb",
							active && "galzy-lightbox__thumb--active",
						)}
						key={item.id}
						onClick={(event) => {
							event.stopPropagation();
							onSelect(i);
						}}
						ref={(el) => {
							itemRefs.current[i] = el;
						}}
						role="tab"
						type="button"
					>
						<img
							alt=""
							className={cn(hidden && "galzy-lightbox__thumb-img--blur")}
							decoding="async"
							loading="lazy"
							src={item.thumbnailUrl}
						/>
					</button>
				);
			})}
		</div>
	);
}

/**
 * 游戏截图区块 + 多图灯箱。
 *
 * 交互沿用 GameCoverLightbox（react-photo-view）：
 * - 点击缩略图从原位展开原图，Esc / 下滑 / 点背景 / 手机侧滑返回关闭
 * - 键盘左右方向键、移动端左右滑动切换
 * - 桌面端鼠标移到左右边缘时显现切换按钮
 * - 底部毛玻璃缩略图条支持点击直达任意截图并自动居中高亮
 */
export function GameScreenshotsSection({
	gameTitle,
	screenshots,
}: {
	gameTitle?: string;
	screenshots: GameScreenshotItem[];
}) {
	const showR18 = useSelector(r18Store, (state) => state.showR18);
	const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
	const [visible, setVisible] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);

	const visibleRef = useRef(visible);
	visibleRef.current = visible;
	const historyEntryRef = useRef(false);
	const historyBackPendingRef = useRef(false);
	const closeButtonRef = useRef<HTMLButtonElement | null>(null);
	const previousFocusRef = useRef<HTMLElement | null>(null);
	const originRefsMap = useRef<
		Map<number, MutableRefObject<HTMLElement | null>>
	>(new Map());

	const getOriginRef = useCallback((index: number) => {
		let ref = originRefsMap.current.get(index);
		if (!ref) {
			ref = { current: null };
			originRefsMap.current.set(index, ref);
		}
		return ref;
	}, []);

	const registerOriginRef = useCallback(
		(index: number, el: HTMLElement | null) => {
			getOriginRef(index).current = el;
		},
		[getOriginRef],
	);

	const isItemHidden = useCallback(
		(item: GameScreenshotItem) =>
			!showR18 && item.sexual >= 1 && !revealedIds.has(item.id),
		[revealedIds, showR18],
	);

	const images = useMemo(
		() =>
			screenshots.map((item, idx) => ({
				key: item.id,
				src: item.url,
				originRef: getOriginRef(idx),
			})),
		[getOriginRef, screenshots],
	);

	const openAt = useCallback(
		(index: number) => {
			const item = screenshots[index];
			if (!item) return;
			if (isItemHidden(item)) {
				setRevealedIds((prev) => {
					const next = new Set(prev);
					next.add(item.id);
					return next;
				});
				return;
			}
			if (visibleRef.current || historyBackPendingRef.current) return;
			setActiveIndex(index);
			if (window.history.state?.[LIGHTBOX_HISTORY_MARKER] === true) {
				historyEntryRef.current = true;
			} else {
				historyEntryRef.current = pushLightboxHistoryEntry();
			}
			setVisible(true);
		},
		[isItemHidden, screenshots],
	);

	const close = useCallback(() => {
		if (!visibleRef.current) return;
		setVisible(false);
		if (historyEntryRef.current) {
			historyEntryRef.current = false;
			historyBackPendingRef.current = true;
			window.history.back();
		}
	}, []);

	useEffect(() => {
		const onPopState = () => {
			if (historyBackPendingRef.current) {
				historyBackPendingRef.current = false;
				return;
			}
			if (!visibleRef.current) return;
			historyEntryRef.current = false;
			setVisible(false);
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, []);

	useEffect(() => {
		if (!visible) return;
		previousFocusRef.current =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;

		let frame = 0;
		let attempts = 0;
		const applyA11y = () => {
			const portal = document.querySelector<HTMLElement>(".galzy-lightbox");
			if (portal) {
				portal.setAttribute(
					"aria-label",
					`${gameTitle ? `${gameTitle} ` : ""}游戏截图预览`,
				);
				portal.setAttribute("aria-modal", "true");
			}
			const closeButton = closeButtonRef.current;
			if (closeButton) {
				closeButton.focus();
				return;
			}
			if (attempts++ < 20) frame = requestAnimationFrame(applyA11y);
		};
		frame = requestAnimationFrame(applyA11y);

		return () => {
			cancelAnimationFrame(frame);
			previousFocusRef.current?.focus?.();
			previousFocusRef.current = null;
		};
	}, [gameTitle, visible]);

	if (screenshots.length === 0) return null;

	const isSingle = screenshots.length === 1;

	return (
		<section className="space-y-3">
			<h2 className={gameSectionTitleClass}>
				游戏截图
				<span className="ml-1.5 text-xs font-normal text-muted-foreground">
					{screenshots.length}
				</span>
			</h2>
			<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
				{screenshots.map((item, idx) => (
					<ScreenshotThumb
						alt={
							item.caption ||
							`${gameTitle ? `${gameTitle} ` : ""}游戏截图 ${idx + 1}`
						}
						index={idx}
						isHidden={isItemHidden(item)}
						item={item}
						key={item.id}
						onClick={openAt}
						registerOriginRef={registerOriginRef}
					/>
				))}
			</div>
			<PhotoSlider
				className={cn(
					"galzy-lightbox",
					isSingle && "galzy-lightbox--single",
				)}
				easing={() => "cubic-bezier(0.32, 0.72, 0, 1)"}
				images={images}
				index={activeIndex}
				loop={!isSingle}
				maskClosable
				maskOpacity={0.94}
				onClose={close}
				onIndexChange={setActiveIndex}
				overlayRender={
					isSingle
						? undefined
						: ({ index, onIndexChange }) => (
								<LightboxThumbStrip
									activeIndex={index}
									isItemHidden={isItemHidden}
									onSelect={onIndexChange}
									screenshots={screenshots}
								/>
							)
				}
				pullClosable
				speed={() => 340}
				toolbarRender={() => (
					<button
						aria-label="关闭大图"
						className="galzy-lightbox__close"
						onClick={close}
						ref={closeButtonRef}
						type="button"
					>
						<X aria-hidden="true" className="size-4.5" strokeWidth={2.25} />
					</button>
				)}
				visible={visible}
			/>
		</section>
	);
}
