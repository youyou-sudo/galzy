import { commentAnchorId } from "@web/hooks/use-comment-anchor";
import { cn } from "@web/lib/utils";
import { toast } from "sonner";

/**
 * 单条评论（一级评论与任意层级的回复）的「链接」入口。
 *
 * 为什么单独一个组件、不塞进 `CommentActions`：那个组件只在
 * `isCommentEditable` 为真（本人 + 12 小时内）时渲染，未登录/过期评论就
 * 拿不到自己的锚点链接了；而锚点链接对每一条评论都要有。
 *
 * 点击复制**绝对 URL**（当前 origin + pathname + search + `#comment-<id>`），
 * 保留 query 是刻意的：分页/筛选不同，评论所在的列表也可能不同。
 */

/** 与邻近的「回复 / 编辑 / 删除」按钮同一套排版（两处评论渲染共用）。 */
export const PERMALINK_CLASS =
	"text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

type UrlLocation = { origin: string; pathname: string; search: string };

/** 评论的绝对 URL：`<origin><pathname><search>#comment-<id>` */
export function commentPermalinkUrl(id: string, location: UrlLocation): string {
	return `${location.origin}${location.pathname}${location.search}#${commentAnchorId(id)}`;
}

/**
 * 复制文本：优先 Clipboard API（需要安全上下文），失败/不可用时退到
 * `textarea + execCommand("copy")`（http 或老 WebView 下仍可用）；
 * 全都不行就返回 false —— 调用方只提示失败，绝不抛错。
 */
async function copyText(text: string): Promise<boolean> {
	const clipboard =
		typeof navigator === "undefined" ? undefined : navigator.clipboard;
	if (clipboard && typeof clipboard.writeText === "function") {
		try {
			await clipboard.writeText(text);
			return true;
		} catch {
			// 权限被拒 / 非安全上下文：落到下面的降级路径
		}
	}
	return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
	if (
		typeof document === "undefined" ||
		typeof document.execCommand !== "function"
	) {
		return false;
	}
	const area = document.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	// 放到视口外且不可见：复制时页面不跳动、不闪一下
	area.style.position = "fixed";
	area.style.top = "-9999px";
	area.style.opacity = "0";
	document.body.appendChild(area);
	try {
		area.select();
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		area.remove();
	}
}

export function CommentPermalink({
	id,
	className,
}: {
	/** 评论 id（与容器上的 `comment-<id>` 锚点对应） */
	id: string;
	className?: string;
}) {
	const handleCopy = async () => {
		if (typeof window === "undefined") return;
		const url = commentPermalinkUrl(id, window.location);
		if (await copyText(url)) {
			toast.success("评论链接已复制喵～");
			return;
		}
		toast.error("复制失败喵～可以手动复制地址栏里的链接");
	};

	return (
		<button
			type="button"
			className={cn(PERMALINK_CLASS, className)}
			aria-label="复制这条评论的链接"
			title="复制这条评论的链接"
			onClick={() => {
				void handleCopy();
			}}
		>
			链接
		</button>
	);
}
