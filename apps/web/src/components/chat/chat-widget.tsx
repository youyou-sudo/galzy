import { useSelector } from "@tanstack/react-store";
import { useNavigate, usePathname } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { replyCardStore } from "@web/stores/reply-edit-input";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatSurface } from "./chat-surface";

export const CHAT_WIDGET_PANEL_ID = "chat-widget-panel";

/** 与评论栏 DESKTOP_MEDIA (`min-width: 768px`) 保持一致。 */
const MOBILE_MEDIA = "(max-width: 767px)";

/**
 * 悬浮 AI 问答入口的显示范围（chat-page-spec §13.3.1）：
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

function isMobileViewport(): boolean {
	if (typeof window === "undefined") return false;
	if (typeof window.matchMedia !== "function") return false;
	return window.matchMedia(MOBILE_MEDIA).matches;
}

function useIsMobile(): boolean {
	const [isMobile, setIsMobile] = useState(isMobileViewport);

	useEffect(() => {
		if (
			typeof window === "undefined" ||
			typeof window.matchMedia !== "function"
		) {
			return;
		}
		const mql = window.matchMedia(MOBILE_MEDIA);
		setIsMobile(mql.matches);
		const onChange = (event: MediaQueryListEvent) => {
			setIsMobile(event.matches);
		};
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, []);

	return isMobile;
}

/**
 * 右下角 AI 问答悬浮入口（chat-page-spec §13.3）。
 *
 * - 电脑端（>= 768px）：点击展开右下角悬浮聊天窗，关闭再开保留对话与输入草稿；全屏带当前会话 id 跳 `/chat?c=<id>`。
 * - 移动端（< 768px）：点击直接跳转到 `/chat` 页面；若处于评论页且底部评论栏可见，图标自动定位在评论窗口上方，不与评论栏同行。
 */
export function ChatWidget() {
	const pathname = usePathname();
	const navigate = useNavigate();
	const hidden = isChatWidgetHidden(pathname);
	const isMobile = useIsMobile();
	const mobileDockHeight = useSelector(
		replyCardStore,
		(s) => s.mobileDockHeight,
	);
	const mobileKeyboardOpen = useSelector(
		replyCardStore,
		(s) => s.mobileKeyboardOpen,
	);

	const [open, setOpen] = useState(false);
	// 首次打开后保持挂载：关闭面板不丢会话与输入草稿（面板本身 hidden）
	const [mounted, setMounted] = useState(false);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const returnFocusRef = useRef(false);

	const handleTriggerClick = useCallback(() => {
		if (isMobile || isMobileViewport()) {
			void navigate({ to: "/chat" });
			return;
		}
		setMounted(true);
		setOpen(true);
	}, [isMobile, navigate]);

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

	// 视口缩到移动端时自动收起桌面悬浮面板
	useEffect(() => {
		if (isMobile && open) {
			setOpen(false);
		}
	}, [isMobile, open]);

	// 打开后把焦点移进面板输入框；关闭后把焦点还给触发按钮。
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
		const preferred = panel.querySelector<HTMLElement>(
			"[data-chat-composer] textarea:not(:disabled)",
		);
		const fallback = panel.querySelector<HTMLElement>(
			"[data-chat-widget-close]",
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

	const onPanelKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		closePanel();
	};

	if (hidden) return null;

	const aboveCommentDock = isMobile && mobileDockHeight > 0;
	const hideTriggerForKeyboard = isMobile && mobileKeyboardOpen;
	const triggerStyle = aboveCommentDock
		? {
				bottom: `calc(1rem + env(safe-area-inset-bottom) + ${mobileDockHeight + 12}px)`,
			}
		: undefined;

	return (
		<>
			{!open && !hideTriggerForKeyboard ? (
				<button
					ref={triggerRef}
					type="button"
					aria-label="AI 问答"
					aria-expanded={isMobile ? undefined : false}
					aria-controls={isMobile ? undefined : CHAT_WIDGET_PANEL_ID}
					data-above-comment-dock={aboveCommentDock ? "true" : undefined}
					style={triggerStyle}
					onClick={handleTriggerClick}
					className={cn(
						"inline-flex fixed z-40 justify-center items-center rounded-full shadow-sm backdrop-blur-md transition-[bottom,transform,background-color,color] duration-200 size-10 bg-popover/80 text-foreground/90 ring-1 ring-border/70 hover:bg-popover/95 hover:text-foreground hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
						aboveCommentDock
							? "right-3"
							: "right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))]",
					)}
				>
					<span
						aria-hidden="true"
						className="text-[13px] font-bold tracking-tight leading-none select-none"
					>
						AI
					</span>
				</button>
			) : null}

			{!isMobile && mounted ? (
				<div
					ref={panelRef}
					id={CHAT_WIDGET_PANEL_ID}
					role="dialog"
					aria-label="AI 问答"
					hidden={!open}
					onKeyDownCapture={onPanelKeyDownCapture}
					className={cn(
						"fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex-col overflow-hidden w-[400px] h-[600px] max-h-[calc(100dvh-32px)] max-w-[calc(100vw-32px)] rounded-2xl bg-background text-foreground shadow-2xl ring-1 ring-border/60",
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
