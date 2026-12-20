import { useNavigate, usePathname } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { MessageCircleIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatSurface } from "./chat-surface";

export const CHAT_WIDGET_PANEL_ID = "chat-widget-panel";

const NARROW_MEDIA = "(max-width: 639px)";

/**
 * 悬浮客服入口的显示范围（chat-page-spec §13.3.1）：
 * `/chat`（含子路径）、后台、登录 / 注册 / 找回密码等账号流程页不显示。
 */
export function isChatWidgetHidden(pathname: string): boolean {
	const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
	if (path === "/chat" || path.startsWith("/chat/")) return true;
	if (path === "/login") return true;
	if (path === "/auth/login") return true;
	if (path.startsWith("/auth/signup")) return true;
	if (path.startsWith("/auth/forgot")) return true;
	if (path === "/admin" || path.startsWith("/admin/")) return true;
	return false;
}

function isNarrowViewport(): boolean {
	if (typeof window === "undefined") return false;
	if (typeof window.matchMedia !== "function") return false;
	return window.matchMedia(NARROW_MEDIA).matches;
}

/**
 * 右下角悬浮客服入口（chat-page-spec §13.3）。
 *
 * - 公开页显示固定按钮，点击展开小聊天框；每次页面加载默认关闭，不持久化打开状态。
 * - 首次打开后保持 ChatSurface 挂载（面板用 `hidden` 收起来），关闭再开保留对话与输入草稿。
 * - 与 `/chat` 共用 `ChatSurface` 的会话 / 流式 / 错误 / 配额逻辑，不复制第二份实现。
 * - 全屏按钮带当前会话 id 跳 `/chat?c=<id>`；跳转前若仍在生成，先走停止路径。
 */
export function ChatWidget() {
	const pathname = usePathname();
	const navigate = useNavigate();
	const hidden = isChatWidgetHidden(pathname);

	const [open, setOpen] = useState(false);
	// 首次打开后保持挂载：关闭面板不丢会话与输入草稿（面板本身 hidden）
	const [mounted, setMounted] = useState(false);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const returnFocusRef = useRef(false);

	const openPanel = useCallback(() => {
		setMounted(true);
		setOpen(true);
	}, []);

	const closePanel = useCallback(() => {
		returnFocusRef.current = true;
		setOpen(false);
	}, []);

	const handleMaximize = useCallback(
		(activeId: string | null) => {
			setOpen(false);
			if (activeId) {
				void navigate({ to: "/chat", search: { c: activeId } });
			} else {
				void navigate({ to: "/chat" });
			}
		},
		[navigate],
	);

	// 打开后把焦点移进面板（桌面优先输入框，窄屏优先关闭按钮）；
	// 关闭后把焦点还给触发按钮。
	useEffect(() => {
		if (!open) {
			if (returnFocusRef.current) {
				returnFocusRef.current = false;
				triggerRef.current?.focus();
			}
			return;
		}
		const panel = panelRef.current;
		if (!panel) return;
		const preferred = isNarrowViewport()
			? panel.querySelector<HTMLElement>("[data-chat-widget-close]")
			: panel.querySelector<HTMLElement>(
					"[data-chat-composer] textarea:not(:disabled)",
				);
		const fallback =
			panel.querySelector<HTMLElement>("[data-chat-widget-close]") ??
			panel.querySelector<HTMLElement>(
				"[data-chat-composer] textarea:not(:disabled)",
			);
		(preferred ?? fallback)?.focus();
	}, [open]);

	// Esc 关闭（面板内由捕获阶段处理，避免触发 composer 的「停止生成」）。
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (panelRef.current?.contains(event.target as Node)) return;
			closePanel();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, closePanel]);

	// 窄屏打开时锁背景滚动。
	useEffect(() => {
		if (!open || !isNarrowViewport()) return;
		const previous = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		return () => {
			document.body.style.overflow = previous;
		};
	}, [open]);

	const onPanelKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		closePanel();
	};

	if (hidden) return null;

	return (
		<>
			{!open ? (
				<button
					ref={triggerRef}
					type="button"
					aria-label="AI 客服"
					aria-expanded={false}
					aria-controls={CHAT_WIDGET_PANEL_ID}
					onClick={openPanel}
					className="inline-flex fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 justify-center items-center rounded-full shadow-lg transition-transform duration-150 size-12 bg-primary text-primary-foreground ring-1 ring-border/60 hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
				>
					<MessageCircleIcon className="size-5" aria-hidden="true" />
				</button>
			) : null}

			{mounted ? (
				<div
					ref={panelRef}
					id={CHAT_WIDGET_PANEL_ID}
					role="dialog"
					aria-label="AI 客服"
					hidden={!open}
					onKeyDownCapture={onPanelKeyDownCapture}
					className={cn(
						"fixed z-40 flex-col overflow-hidden bg-background text-foreground shadow-2xl ring-1 ring-border/60",
						"max-sm:inset-x-0 max-sm:bottom-0 max-sm:h-[calc(100dvh-16px)] max-sm:rounded-t-2xl",
						"sm:right-4 sm:bottom-[calc(1rem+env(safe-area-inset-bottom))] sm:w-[400px] sm:h-[600px] sm:max-h-[calc(100dvh-32px)] sm:max-w-[calc(100vw-32px)] sm:rounded-2xl",
						open ? "flex" : "hidden",
					)}
				>
					<ChatSurface
						variant="widget"
						onClose={closePanel}
						onMaximize={handleMaximize}
					/>
				</div>
			) : null}
		</>
	);
}
