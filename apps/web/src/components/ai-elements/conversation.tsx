"use client";

import { Button } from "@web/components/ui/button";
import { cn } from "@web/lib/utils";
import type { UIMessage } from "ai";
import { ArrowDownIcon, DownloadIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useCallback, useEffect } from "react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";

export type ConversationProps = ComponentProps<typeof StickToBottom>;

/**
 * 保护聊天列表滚动锚点：
 * - `use-stick-to-bottom` 默认只观察内容区（contentRef）尺寸变化，不观察滚动视口（scrollRef）。
 * - 移动端软键盘弹出/收起或输入框聚焦导致容器高度变化时，若用户在底部则保持贴底，
 *   若用户在翻看历史消息则禁止 scrollTop 被意外重置到 0（开头）。
 */
function ConversationScrollAnchorGuard() {
	const { scrollRef, scrollToBottom, state } = useStickToBottomContext();

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;

		let wasAtBottom = true;
		let savedScrollTop = el.scrollTop;
		let lastClientHeight = el.clientHeight;
		let adjusting = false;
		let focusRestoreRaf = 0;

		const isNearBottomNow = () => {
			const remaining = el.scrollHeight - el.clientHeight - el.scrollTop;
			return remaining <= 72;
		};

		const snapToBottom = () => {
			adjusting = true;
			const target = Math.max(0, el.scrollHeight - el.clientHeight);
			el.scrollTop = target;
			savedScrollTop = el.scrollTop;
			wasAtBottom = true;
			void scrollToBottom("instant");
			requestAnimationFrame(() => {
				adjusting = false;
			});
		};

		const onScroll = () => {
			if (adjusting) return;
			savedScrollTop = el.scrollTop;
			wasAtBottom = isNearBottomNow();
		};

		const syncOnResize = () => {
			const nextClientHeight = el.clientHeight;
			const heightChanged = nextClientHeight !== lastClientHeight;
			lastClientHeight = nextClientHeight;
			if (!heightChanged) return;

			if (wasAtBottom || (state.isAtBottom && !state.escapedFromLock)) {
				snapToBottom();
				return;
			}

			const maxScroll = Math.max(0, el.scrollHeight - nextClientHeight);
			if (el.scrollTop === 0 && savedScrollTop > 0) {
				adjusting = true;
				el.scrollTop = Math.min(savedScrollTop, maxScroll);
				savedScrollTop = el.scrollTop;
				requestAnimationFrame(() => {
					adjusting = false;
				});
			}
		};

		const onFocusIn = (event: FocusEvent) => {
			const target = event.target as HTMLElement | null;
			if (!target) return;
			const tag = target.tagName;
			if (tag !== "TEXTAREA" && tag !== "INPUT") return;

			const preFocusTop = el.scrollTop;
			const preFocusAtBottom = wasAtBottom || isNearBottomNow();
			if (focusRestoreRaf) cancelAnimationFrame(focusRestoreRaf);
			focusRestoreRaf = requestAnimationFrame(() => {
				focusRestoreRaf = 0;
				if (preFocusAtBottom) {
					const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
					if (maxScroll - el.scrollTop > 4) {
						snapToBottom();
					}
				} else if (el.scrollTop === 0 && preFocusTop > 0) {
					adjusting = true;
					el.scrollTop = Math.min(
						preFocusTop,
						Math.max(0, el.scrollHeight - el.clientHeight),
					);
					savedScrollTop = el.scrollTop;
					requestAnimationFrame(() => {
						adjusting = false;
					});
				}
			});
		};

		el.addEventListener("scroll", onScroll, { passive: true });
		document.addEventListener("focusin", onFocusIn, true);

		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver === "function") {
			observer = new ResizeObserver(syncOnResize);
			observer.observe(el);
		}

		return () => {
			if (focusRestoreRaf) cancelAnimationFrame(focusRestoreRaf);
			el.removeEventListener("scroll", onScroll);
			document.removeEventListener("focusin", onFocusIn, true);
			observer?.disconnect();
		};
	}, [scrollRef, scrollToBottom, state]);

	return null;
}

export const Conversation = ({
	className,
	children,
	...props
}: ConversationProps) => (
	<StickToBottom
		className={cn("relative flex-1 overflow-y-hidden", className)}
		initial="instant"
		resize="smooth"
		role="log"
		{...props}
	>
		{(context) => (
			<>
				<ConversationScrollAnchorGuard />
				{typeof children === "function" ? children(context) : children}
			</>
		)}
	</StickToBottom>
);

export type ConversationContentProps = ComponentProps<
	typeof StickToBottom.Content
>;

export const ConversationContent = ({
	className,
	scrollClassName,
	...props
}: ConversationContentProps) => (
	<StickToBottom.Content
		className={cn("flex flex-col gap-8 p-4", className)}
		scrollClassName={cn("[overflow-anchor:none]", scrollClassName)}
		{...props}
	/>
);

export type ConversationEmptyStateProps = ComponentProps<"div"> & {
	title?: string;
	description?: string;
	icon?: React.ReactNode;
};

export const ConversationEmptyState = ({
	className,
	title = "No messages yet",
	description = "Start a conversation to see messages here",
	icon,
	children,
	...props
}: ConversationEmptyStateProps) => (
	<div
		className={cn(
			"flex size-full flex-col items-center justify-center gap-3 p-8 text-center",
			className,
		)}
		{...props}
	>
		{children ?? (
			<>
				{icon && <div className="text-muted-foreground">{icon}</div>}
				<div className="space-y-1">
					<h3 className="font-medium text-sm">{title}</h3>
					{description && (
						<p className="text-muted-foreground text-sm">{description}</p>
					)}
				</div>
			</>
		)}
	</div>
);

export type ConversationScrollButtonProps = ComponentProps<typeof Button>;

export const ConversationScrollButton = ({
	className,
	...props
}: ConversationScrollButtonProps) => {
	const { isAtBottom, scrollToBottom } = useStickToBottomContext();

	const handleScrollToBottom = useCallback(() => {
		scrollToBottom();
	}, [scrollToBottom]);

	return (
		!isAtBottom && (
			<Button
				className={cn(
					"absolute bottom-4 left-[50%] translate-x-[-50%] rounded-full dark:bg-background dark:hover:bg-muted",
					className,
				)}
				onClick={handleScrollToBottom}
				size="icon"
				type="button"
				variant="outline"
				{...props}
			>
				<ArrowDownIcon className="size-4" />
				<span className="sr-only">回到底部</span>
			</Button>
		)
	);
};

const getMessageText = (message: UIMessage): string =>
	message.parts
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("");

export type ConversationDownloadProps = Omit<
	ComponentProps<typeof Button>,
	"onClick"
> & {
	messages: UIMessage[];
	filename?: string;
	formatMessage?: (message: UIMessage, index: number) => string;
};

const defaultFormatMessage = (message: UIMessage): string => {
	const roleLabel =
		message.role.charAt(0).toUpperCase() + message.role.slice(1);
	return `**${roleLabel}:** ${getMessageText(message)}`;
};

export const messagesToMarkdown = (
	messages: UIMessage[],
	formatMessage: (
		message: UIMessage,
		index: number,
	) => string = defaultFormatMessage,
): string => messages.map((msg, i) => formatMessage(msg, i)).join("\n\n");

export const ConversationDownload = ({
	messages,
	filename = "conversation.md",
	formatMessage = defaultFormatMessage,
	className,
	children,
	...props
}: ConversationDownloadProps) => {
	const handleDownload = useCallback(() => {
		const markdown = messagesToMarkdown(messages, formatMessage);
		const blob = new Blob([markdown], { type: "text/markdown" });
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = filename;
		document.body.append(link);
		link.click();
		link.remove();
		URL.revokeObjectURL(url);
	}, [messages, filename, formatMessage]);

	return (
		<Button
			className={cn(
				"absolute top-4 right-4 rounded-full dark:bg-background dark:hover:bg-muted",
				className,
			)}
			onClick={handleDownload}
			size="icon"
			type="button"
			variant="outline"
			{...props}
		>
			{children ?? <DownloadIcon className="size-4" />}
		</Button>
	);
};
