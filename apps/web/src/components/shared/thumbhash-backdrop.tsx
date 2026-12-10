import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";

/**
 * 缩略图（thumbhash）占位底：真图解码前铺一张 ~32px 的小图防白块。
 *
 * 关键契约是「真图一就绪就必须消失」，而不只是被真图盖住：kungal 的角色立绘
 * 是带透明通道的 PNG，真图铺上去以后，下面那张占位小图会从透明区域透出来，
 * 看着就像「图片加载完了占位图没隐藏」。所以用透明度收掉，而不是靠层级遮挡。
 *
 * 位置：调用方用 `absolute inset-0`（或自行传 className）把它铺满图位，
 * 真图排在它后面的 DOM 顺序上，避免额外 z-index。
 */
export function ThumbhashBackdrop({
	src,
	visible,
	className,
	style,
}: {
	/** thumbhash 解码出的 dataURL；未就绪时传空，组件自己什么都不渲染 */
	src?: string | null;
	/** 真图是否还没就绪（true = 占位仍要可见） */
	visible: boolean;
	className?: string;
	style?: CSSProperties;
}) {
	if (!src) return null;

	return (
		<img
			alt=""
			aria-hidden="true"
			className={className}
			decoding="async"
			src={src}
			style={{
				...style,
				opacity: visible ? 1 : 0,
				transition: "opacity 320ms ease-out",
				pointerEvents: "none",
			}}
		/>
	);
}

/**
 * 真图加载状态：`onLoad` + 「挂载那一刻位图已经解码完」两条路。
 *
 * 后者是必须的：SSR 出来的 HTML 里真图 `<img>` 已经在文档里，等 React 挂载/
 * 水合完成时，浏览器可能早就把位图下载解码好了 —— 这时 `load` 事件不会再派发，
 * 只有 `onLoad` 的话占位底会一直留在真图下面（透明 PNG 就从透明处透出来，
 * 看着像「图加载完了占位没隐藏」）。挂载时读一次 `complete` 就补上这条。
 */
export function useImageLoadedState(src: string | undefined | null): {
	ref: RefObject<HTMLImageElement | null>;
	loaded: boolean;
	onLoad: () => void;
} {
	const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
	const ref = useRef<HTMLImageElement | null>(null);
	const current = src ?? null;

	useEffect(() => {
		if (!current) return;
		const image = ref.current;
		if (!image) return;
		if (image.complete && image.naturalWidth > 0) setLoadedSrc(current);
	}, [current]);

	return {
		ref,
		loaded: current !== null && loadedSrc === current,
		onLoad: () => setLoadedSrc(current),
	};
}
