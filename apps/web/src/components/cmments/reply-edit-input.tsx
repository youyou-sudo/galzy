"use client";

import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { Image } from "@unpic/react";
import { Avatar, AvatarFallback, AvatarImage } from "@web/components/ui/avatar";
import { Button } from "@web/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@web/components/ui/popover";
import { Spinner } from "@web/components/ui/spinner";
import { elysiaErrorF } from "@web/lib";
import {
	computeVisualViewportMetrics,
	isEditableElement,
} from "@web/lib/mobile-viewport";
import { useNavigate, usePathname } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { authClient } from "@web/server/auth/auth-client";
import { createCmments } from "@web/server/comments";
import { replyCardStore, replycardActions } from "@web/stores/reply-edit-input";
import {
	ArrowUp,
	ChevronDown,
	Maximize2,
	MessageCircleQuestionMark,
	MessageSquareHeart,
	Minimize2,
	PawPrint,
	ShieldQuestionMark,
	X,
} from "lucide-react";
import {
	AnimatePresence,
	LayoutGroup,
	motion,
	useReducedMotion,
} from "motion/react";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import * as z from "zod/mini";
import KaomojiPicker from "../EmojiPicker/emoji-picker";

const MAX_LENGTH = 2000;

const commentTypes = [
	{
		label: "讨论",
		value: "comment",
		icon: MessageSquareHeart,
		tintClass: "text-info bg-info/10 hover:bg-info/15",
	},
	{
		label: "提问",
		value: "question",
		icon: ShieldQuestionMark,
		tintClass: "text-warning bg-warning/10 hover:bg-warning/15",
	},
	{
		label: "反馈",
		value: "feedback",
		icon: MessageCircleQuestionMark,
		tintClass: "text-primary bg-primary/10 hover:bg-primary/15",
	},
] as const;

const DESKTOP_MEDIA = "(min-width: 768px)";

function useIsDesktop(): boolean {
	// SSR 与首帧默认按桌面端内联卡片渲染，避免桌面端闪烁底部浮层；客户端挂载后按视口同步。
	const [isDesktop, setIsDesktop] = useState(true);

	useEffect(() => {
		if (
			typeof window === "undefined" ||
			typeof window.matchMedia !== "function"
		) {
			return;
		}
		const mql = window.matchMedia(DESKTOP_MEDIA);
		setIsDesktop(mql.matches);
		const onChange = (event: MediaQueryListEvent) => {
			setIsDesktop(event.matches);
		};
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, []);

	return isDesktop;
}

/** 把被回复评论的正文压成单行纯文本预览，供胶囊里截断展示。 */
export function formatReplySnippet(content?: string): string {
	if (!content) return "";
	return content
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "[图片]")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[`*_~>#]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

type ReplyEidtInputProps = {
	reId?: string;
	targetType: string;
	targetId: string;
	commentscomp: boolean;
	showTypeSelector?: boolean;
};

export const ReplyEidtInput = (props: ReplyEidtInputProps) => {
	const isDesktop = useIsDesktop();
	const isActiveInline = useSelector(
		replyCardStore,
		(s) => Boolean(props.reId) && s.openReId === props.reId,
	);

	// 评论项下的内联回复框：仅在桌面端且当前激活回复目标正是该评论时渲染；
	// 移动端统一使用底部悬浮胶囊处理回复，避免重复渲染与表单开销。
	if (props.reId || !props.commentscomp) {
		if (!isDesktop || !isActiveInline) return null;
		return (
			<ReplyEidtInputInner {...props} isDesktop={true} isInlineReply={true} />
		);
	}

	return (
		<ReplyEidtInputInner
			{...props}
			isDesktop={isDesktop}
			isInlineReply={false}
		/>
	);
};

const ReplyEidtInputInner = ({
	reId,
	targetType,
	targetId,
	showTypeSelector = true,
	isDesktop,
	isInlineReply,
}: ReplyEidtInputProps & {
	isDesktop: boolean;
	isInlineReply: boolean;
}) => {
	const instanceKey =
		isInlineReply && reId
			? `${targetType}-${targetId}-reply-${reId}`
			: `${targetType}-${targetId}`;
	const formId = `reply-form-${instanceKey}`;
	const inputId = `reply-input-${instanceKey}`;
	const composerRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const cursorPosRef = useRef({ start: 0, end: 0 });

	const [isFocused, setIsFocused] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [typePopoverOpen, setTypePopoverOpen] = useState(false);
	const [kaomojiOpen, setKaomojiOpen] = useState(false);
	const [mobileViewportAnchor, setMobileViewportAnchor] = useState<{
		visualBottom: number;
		keyboardOpen: boolean;
	} | null>(null);
	const prefersReducedMotion = useReducedMotion();

	const dockTransition = useMemo(
		() =>
			prefersReducedMotion
				? { duration: 0 }
				: {
						type: "spring" as const,
						stiffness: 420,
						damping: 34,
						mass: 0.8,
					},
		[prefersReducedMotion],
	);

	const openReId = useSelector(replyCardStore, (s) => s.openReId);
	const replyData = useSelector(replyCardStore, (s) =>
		s.openReId ? s.data : null,
	);
	const focusSeq = useSelector(replyCardStore, (s) => s.focusSeq);

	// 桌面端顶部输入框永远是一级评论；仅桌面端内联回复框与移动端底部浮层进入回复态。
	const isReplyMode = isInlineReply ? true : !isDesktop && Boolean(openReId);
	const activeParentId = isInlineReply
		? reId
		: !isDesktop
			? (openReId ?? undefined)
			: undefined;
	const activeReplyData = isReplyMode ? replyData : null;

	// 切换目标条目/帖子或离开评论页时清空残留的回复目标，防止串页回复（仅顶层实例负责）。
	useEffect(() => {
		if (isInlineReply) return;
		replycardActions.close();
		return () => {
			replycardActions.close();
		};
	}, [isInlineReply, targetType, targetId]);

	// 触发回复时自动聚焦：桌面端聚焦该评论下方的内联回复框，移动端聚焦底部悬浮输入框。
	useEffect(() => {
		const shouldFocus = isInlineReply
			? Boolean(reId && openReId === reId)
			: !isDesktop && focusSeq > 0 && Boolean(openReId);
		if (!shouldFocus) return;
		requestAnimationFrame(() => {
			if (
				isInlineReply &&
				typeof composerRef.current?.scrollIntoView === "function"
			) {
				composerRef.current.scrollIntoView({
					behavior: prefersReducedMotion ? "auto" : "smooth",
					block: "nearest",
				});
			}
			const el = textareaRef.current;
			if (!el) return;
			el.focus();
			const len = el.value.length;
			el.setSelectionRange(len, len);
		});
	}, [
		isInlineReply,
		reId,
		focusSeq,
		openReId,
		isDesktop,
		prefersReducedMotion,
	]);

	const syncTextareaHeight = useCallback(
		(
			el: HTMLTextAreaElement | null,
			isExpanded: boolean,
			desktopMode: boolean,
		) => {
			if (!el) return;
			el.style.height = "auto";
			const maxHeight = desktopMode || isExpanded ? 240 : 120;
			const minHeight = desktopMode ? 44 : isExpanded ? 96 : 28;
			const nextHeight = Math.max(
				minHeight,
				Math.min(el.scrollHeight, maxHeight),
			);
			el.style.height = `${nextHeight}px`;
		},
		[],
	);

	useEffect(() => {
		syncTextareaHeight(textareaRef.current, expanded, isDesktop);
	}, [expanded, isDesktop, syncTextareaHeight]);

	const formSchema = useMemo(
		() =>
			showTypeSelector
				? z.object({
						comments: z
							.string()
							.check(
								z.minLength(1, "说点什么喵～"),
								z.maxLength(MAX_LENGTH, "2000 字作文喵喵记不住喵"),
							),
						type: z.enum(
							commentTypes.map((i) => i.value) as [string, ...string[]],
						),
					})
				: z.object({
						comments: z
							.string()
							.check(
								z.minLength(1, "说点什么喵～"),
								z.maxLength(MAX_LENGTH, "2000 字作文喵喵记不住喵"),
							),
					}),
		[showTypeSelector],
	);

	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: createCmments,
		onError: () => {
			toast.error("评论失败喵～");
		},
		onSuccess: () => {
			toast.success("评论成功喵～");
			queryClient.invalidateQueries({
				queryKey: ["comments", targetType, targetId],
			});
			if (isInlineReply || !isDesktop) {
				replycardActions.close();
			}
			form.reset();
			setExpanded(false);
			setIsFocused(false);
			requestAnimationFrame(() => {
				if (textareaRef.current) {
					textareaRef.current.style.height = isDesktop ? "44px" : "28px";
					textareaRef.current.blur();
				}
			});
		},
	});

	const form = useForm({
		defaultValues: {
			comments: "",
			...(showTypeSelector ? { type: commentTypes[0].value } : {}),
		},
		validators: {
			onChange: formSchema,
		},
		onSubmit: async ({ value }) => {
			const trimmed = value.comments.trim();
			if (!trimmed) {
				toast.error("说点什么喵～");
				return;
			}
			mutation.mutate({
				data: {
					type: !activeParentId && showTypeSelector ? value.type : "comment",
					targetType,
					targetId,
					content: value.comments,
					parentId: activeParentId,
					replyToUserId: activeParentId
						? (activeReplyData?.userId ?? undefined)
						: undefined,
				},
			});
		},
	});

	const { data: session, isPending } = useQuery({
		queryKey: ["auth"],
		queryFn: async () => {
			const { data: res, error } = await authClient.getSession();
			elysiaErrorF(error);
			return res;
		},
	});

	const navigate = useNavigate();
	const pathname = usePathname();

	// 移动端评论栏可见时向共享 store 上报高度，供右下角 AI 入口定位在评论框上方避免同行重叠。
	useEffect(() => {
		if (isInlineReply || isDesktop || isPending) {
			if (!isInlineReply) replycardActions.setMobileDockHeight(0);
			return;
		}
		const el = composerRef.current;
		const measure = () => {
			const h = el?.offsetHeight ?? 0;
			replycardActions.setMobileDockHeight(h > 0 ? h : 56);
		};
		measure();
		if (el && typeof ResizeObserver === "function") {
			const observer = new ResizeObserver(measure);
			observer.observe(el);
			return () => {
				observer.disconnect();
				replycardActions.setMobileDockHeight(0);
			};
		}
		return () => {
			replycardActions.setMobileDockHeight(0);
		};
	}, [isInlineReply, isDesktop, isPending, session]);

	// 移动端跟踪 visualViewport：键盘弹出或页面滑动时把评论栏钉在输入法上沿，避免被页面滑动带走或留出过大留白。
	useEffect(() => {
		if (isInlineReply || isDesktop || isPending) {
			setMobileViewportAnchor(null);
			if (!isInlineReply) replycardActions.setMobileKeyboardOpen(false);
			return;
		}
		const html = document.documentElement;
		let baselineHeight = Math.max(window.innerHeight, html.clientHeight);
		const timers = new Set<ReturnType<typeof setTimeout>>();

		const syncViewport = () => {
			const editableFocused = isEditableElement(document.activeElement);
			const vv = window.visualViewport;
			const visualHeight = vv ? vv.height : null;
			if (!editableFocused) {
				baselineHeight = Math.max(
					baselineHeight,
					window.innerHeight,
					html.clientHeight,
					visualHeight ?? 0,
				);
			}
			const metrics = computeVisualViewportMetrics({
				innerHeight: window.innerHeight,
				clientHeight: html.clientHeight,
				baselineHeight,
				visualHeight,
				visualOffsetTop: vv?.offsetTop ?? 0,
				editableFocused,
			});
			replycardActions.setMobileKeyboardOpen(metrics.keyboardOpen);
			setMobileViewportAnchor((prev) => {
				if (
					prev &&
					prev.visualBottom === metrics.visualBottom &&
					prev.keyboardOpen === metrics.keyboardOpen
				) {
					return prev;
				}
				return {
					visualBottom: metrics.visualBottom,
					keyboardOpen: metrics.keyboardOpen,
				};
			});
		};

		const scheduleSync = () => {
			syncViewport();
			for (const delay of [50, 150, 300]) {
				const timer = setTimeout(() => {
					timers.delete(timer);
					syncViewport();
				}, delay);
				timers.add(timer);
			}
		};

		const handleOrientationChange = () => {
			baselineHeight = Math.max(window.innerHeight, html.clientHeight);
			scheduleSync();
		};

		syncViewport();
		const vv = window.visualViewport;
		vv?.addEventListener("resize", syncViewport);
		vv?.addEventListener("scroll", syncViewport);
		window.addEventListener("resize", syncViewport);
		window.addEventListener("scroll", syncViewport, { passive: true });
		window.addEventListener("orientationchange", handleOrientationChange);
		window.addEventListener("focusin", scheduleSync);
		window.addEventListener("focusout", scheduleSync);

		return () => {
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			vv?.removeEventListener("resize", syncViewport);
			vv?.removeEventListener("scroll", syncViewport);
			window.removeEventListener("resize", syncViewport);
			window.removeEventListener("scroll", syncViewport);
			window.removeEventListener("orientationchange", handleOrientationChange);
			window.removeEventListener("focusin", scheduleSync);
			window.removeEventListener("focusout", scheduleSync);
			replycardActions.setMobileKeyboardOpen(false);
		};
	}, [isInlineReply, isDesktop, isPending]);

	// 登录态加载中先不占位，避免底部悬浮层或顶部卡片闪动。
	if (isPending) return null;

	const mobileKeyboardOpen = Boolean(mobileViewportAnchor?.keyboardOpen);
	// 定位说明：移动端通过 Portal 挂到 body，键盘弹出时直接按 visualViewport 底边钉在输入法上方 6px；
	// 未弹出但聚焦时去掉 safe-area 底部留白，避免与输入法之间留出过大空隙；桌面端内联展示在评论区最前方。
	const mobileDockWrapperClass = cn(
		"pointer-events-none fixed inset-x-3 z-30",
		mobileKeyboardOpen
			? ""
			: isFocused
				? "bottom-1.5"
				: "bottom-[calc(1rem+env(safe-area-inset-bottom))]",
	);
	const mobileDockStyle: CSSProperties | undefined =
		!isDesktop && mobileKeyboardOpen && mobileViewportAnchor
			? {
					top: `${Math.max(0, mobileViewportAnchor.visualBottom - 6)}px`,
					bottom: "auto",
					transform: "translate3d(0, -100%, 0)",
				}
			: undefined;

	const renderMobilePortal = (node: ReactNode) =>
		!isDesktop && !isInlineReply && typeof document !== "undefined"
			? createPortal(node, document.body)
			: node;

	const glassSurfaceClass =
		"bg-popover/90 text-foreground backdrop-blur-xl ring-1 ring-border/70 shadow-sm";

	const desktopCardClass =
		"w-full rounded-2xl bg-card/85 text-foreground ring-1 ring-border/70 transition-colors focus-within:ring-primary/50";

	if (!session) {
		if (isInlineReply) return null;
		return renderMobilePortal(
			<div
				ref={composerRef}
				data-mobile-comment-dock={isDesktop ? undefined : "true"}
				data-keyboard-open={
					isDesktop ? undefined : mobileKeyboardOpen ? "true" : "false"
				}
				style={isDesktop ? undefined : mobileDockStyle}
				className={isDesktop ? "mb-5" : mobileDockWrapperClass}
			>
				<div
					className={cn(
						"pointer-events-auto flex items-center gap-3 transition-shadow",
						isDesktop
							? cn(desktopCardClass, "px-4 py-3.5")
							: cn(glassSurfaceClass, "rounded-full py-2 pl-2.5 pr-3"),
					)}
				>
					<Image
						className="size-9 shrink-0 rounded-full object-cover ring-1 ring-border/60 dark:ring-white/15"
						src="/public/neko.webp"
						width={36}
						height={36}
						alt="未登录提示"
					/>
					<span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
						登录后即可发布评论
					</span>
					<div className="flex shrink-0 items-center gap-1.5">
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className={cn(
								"h-8 px-3 text-xs",
								isDesktop ? "rounded-lg" : "rounded-full",
							)}
							onClick={() => {
								navigate({
									to: "/auth/signup",
									search: { return_to: pathname },
								});
							}}
						>
							注册
						</Button>
						<Button
							type="button"
							size="sm"
							className={cn(
								"h-8 px-3.5 text-xs",
								isDesktop ? "rounded-lg" : "rounded-full",
							)}
							onClick={() => {
								navigate({
									to: "/auth/login",
									search: { return_to: pathname },
								});
							}}
						>
							登录
						</Button>
					</div>
				</div>
			</div>,
		);
	}

	const replySnippet = formatReplySnippet(activeReplyData?.content);
	const userName = session.user?.name || "用户";
	const userImage = session.user?.image || "";

	const replyCapsule = (
		<AnimatePresence>
			{!isDesktop && openReId && (
				<motion.div
					key="reply-capsule"
					role="status"
					data-reply-capsule=""
					initial={{ opacity: 0, y: 6, scale: 0.96 }}
					animate={{ opacity: 1, y: 0, scale: 1 }}
					exit={{ opacity: 0, y: 6, scale: 0.96 }}
					transition={dockTransition}
					className={cn(
						"pointer-events-auto inline-flex max-w-full items-center gap-1 rounded-full py-1 pl-3 pr-1.5 text-xs",
						glassSurfaceClass,
					)}
				>
					<span className="shrink-0 text-muted-foreground">回复</span>
					<span className="shrink-0 font-medium text-primary">
						@{activeReplyData?.userName || "用户"}
					</span>
					{replySnippet && (
						<>
							<span className="shrink-0 text-muted-foreground">：</span>
							<span className="min-w-0 truncate text-muted-foreground">
								{replySnippet}
							</span>
						</>
					)}
					<button
						type="button"
						aria-label="取消回复"
						title="取消回复"
						onClick={() => replycardActions.close()}
						className="ml-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
					>
						<X className="size-3" aria-hidden="true" />
					</button>
				</motion.div>
			)}
		</AnimatePresence>
	);

	const renderTypeSelector = (
		side: "top" | "bottom",
		align: "start" | "end",
	) =>
		!activeParentId && showTypeSelector ? (
			<form.Field name="type">
				{(typeField) => {
					const currentType =
						commentTypes.find((item) => item.value === typeField.state.value) ??
						commentTypes[0];
					const CurrentIcon = currentType.icon;
					return (
						<Popover open={typePopoverOpen} onOpenChange={setTypePopoverOpen}>
							<PopoverTrigger
								render={
									<button
										type="button"
										aria-label={`评论类型：${currentType.label}`}
										title="选择评论类型"
										className={cn(
											"inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
											currentType.tintClass,
										)}
									>
										<CurrentIcon className="size-3.5" aria-hidden="true" />
										<span className={isDesktop ? "inline" : "hidden sm:inline"}>
											{currentType.label}
										</span>
										<ChevronDown
											className="size-3 opacity-70"
											aria-hidden="true"
										/>
									</button>
								}
							/>
							<PopoverContent
								side={side}
								align={align}
								sideOffset={10}
								className="w-32 gap-1 p-1.5"
							>
								{commentTypes.map((item) => {
									const ItemIcon = item.icon;
									const active = typeField.state.value === item.value;
									return (
										<button
											key={item.value}
											type="button"
											onClick={() => {
												typeField.handleChange(item.value as never);
												setTypePopoverOpen(false);
											}}
											className={cn(
												"flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
												active
													? "bg-accent font-medium text-foreground"
													: "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
											)}
										>
											<ItemIcon className="size-3.5" aria-hidden="true" />
											<span>{item.label}</span>
										</button>
									);
								})}
							</PopoverContent>
						</Popover>
					);
				}}
			</form.Field>
		) : null;

	const renderKaomojiPicker = (
		side: "top" | "bottom",
		align: "start" | "end",
	) => (
		<KaomojiPicker
			side={side}
			align={align}
			onOpenChange={setKaomojiOpen}
			onKaomojiSelect={(emoji) => {
				const { start, end } = cursorPosRef.current;
				const currentValue = form.getFieldValue("comments");
				const newValue =
					currentValue.slice(0, start) + ` ${emoji} ` + currentValue.slice(end);
				form.setFieldValue("comments", newValue);
				requestAnimationFrame(() => {
					const textarea = textareaRef.current;
					if (textarea) {
						const newCursorPos = start + emoji.length + 2;
						textarea.setSelectionRange(newCursorPos, newCursorPos);
						textarea.focus();
						syncTextareaHeight(textarea, expanded, isDesktop);
					}
				});
			}}
			trigger={
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label="插入颜文字"
					title="插入颜文字"
					className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
				>
					<PawPrint className="size-4" aria-hidden="true" />
				</Button>
			}
		/>
	);

	// 桌面端：顶部一级评论卡片 或 评论下方的内联回复编辑框
	if (isDesktop) {
		const desktopForm = (
			<form.Field name="comments">
				{(field) => {
					const value = field.state.value;
					const trimmedLength = value.trim().length;
					const overLimit = value.length > MAX_LENGTH;
					const canSubmit =
						trimmedLength > 0 && !overLimit && !mutation.isPending;

					return (
						<form
							id={formId}
							data-layout={
								isInlineReply ? "desktop-inline-reply" : "desktop-inline"
							}
							onSubmit={(e) => {
								e.preventDefault();
								form.handleSubmit();
							}}
							className={cn(
								desktopCardClass,
								isInlineReply ? "px-3.5 py-3" : "px-4 py-3.5",
							)}
						>
							<div className="flex items-start gap-3">
								<Avatar
									className={cn(
										"shrink-0 ring-1 ring-border/60 dark:ring-white/15",
										isInlineReply ? "size-8" : "size-9",
									)}
								>
									<AvatarImage src={userImage} alt={userName} />
									<AvatarFallback className="bg-muted text-xs text-muted-foreground">
										{userName.slice(0, 2).toUpperCase()}
									</AvatarFallback>
								</Avatar>

								<div className="min-w-0 flex-1">
									<textarea
										ref={textareaRef}
										id={inputId}
										name={field.name}
										rows={2}
										value={value}
										aria-label={
											isInlineReply
												? `回复 @${activeReplyData?.userName || ""}`
												: "发布评论"
										}
										aria-invalid={overLimit}
										autoComplete="off"
										placeholder={
											isInlineReply
												? `回复 @${activeReplyData?.userName || ""}……`
												: "发布你的回复……"
										}
										onBlur={(e) => {
											cursorPosRef.current = {
												start: e.currentTarget.selectionStart ?? 0,
												end: e.currentTarget.selectionEnd ?? 0,
											};
											field.handleBlur();
										}}
										onChange={(e) => {
											field.handleChange(e.target.value);
											syncTextareaHeight(e.currentTarget, expanded, true);
										}}
										onKeyDown={(e) => {
											if (isInlineReply && e.key === "Escape") {
												e.preventDefault();
												replycardActions.close();
												return;
											}
											if (
												(e.ctrlKey || e.metaKey) &&
												e.key === "Enter" &&
												canSubmit
											) {
												e.preventDefault();
												form.handleSubmit();
											}
										}}
										className="block w-full resize-none bg-transparent py-1 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/80"
										style={{ height: "44px" }}
									/>
									{overLimit && (
										<p className="mt-1 text-[11px] tabular-nums text-destructive">
											{value.length} / {MAX_LENGTH}（2000 字作文喵喵记不住喵）
										</p>
									)}
								</div>
							</div>

							<div className="my-2.5 h-px bg-border/60" />

							<div className="flex items-center justify-between gap-2">
								<div className="flex items-center gap-1.5">
									{renderKaomojiPicker("bottom", "start")}
									{renderTypeSelector("bottom", "start")}
								</div>

								<div className="flex items-center gap-2">
									{isInlineReply && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											aria-label="取消回复"
											onClick={() => replycardActions.close()}
											className="h-8 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
										>
											取消
										</Button>
									)}
									<span className="select-none text-xs text-muted-foreground/75">
										Ctrl + Enter
									</span>
									<Button
										type="submit"
										form={formId}
										size="icon-sm"
										aria-label="发送评论"
										title="发送（Ctrl + Enter）"
										disabled={!canSubmit}
										className={cn(
											"shrink-0 rounded-xl",
											isInlineReply ? "size-8" : "size-9",
										)}
									>
										{mutation.isPending ? (
											<Spinner className="size-4" />
										) : (
											<ArrowUp className="size-4" aria-hidden="true" />
										)}
									</Button>
								</div>
							</div>
						</form>
					);
				}}
			</form.Field>
		);

		if (isInlineReply) {
			return (
				<motion.div
					ref={composerRef}
					initial={prefersReducedMotion ? false : { opacity: 0, y: -4 }}
					animate={{ opacity: 1, y: 0 }}
					transition={
						prefersReducedMotion ? { duration: 0 } : { duration: 0.16 }
					}
					className="mt-3"
				>
					{desktopForm}
				</motion.div>
			);
		}

		return (
			<div ref={composerRef} className="mb-5">
				{desktopForm}
			</div>
		);
	}

	// 移动端：底部固定悬浮胶囊，默认单行，聚焦/输入时弹簧动画过渡为双行布局
	return renderMobilePortal(
		<div
			ref={composerRef}
			data-mobile-comment-dock="true"
			data-keyboard-open={mobileKeyboardOpen ? "true" : "false"}
			style={mobileDockStyle}
			className={mobileDockWrapperClass}
		>
			<LayoutGroup id={`comment-dock-${targetType}-${targetId}`}>
				<div className="flex flex-col items-start gap-2">
					{replyCapsule}

					<form.Field name="comments">
						{(field) => {
							const value = field.state.value;
							const trimmedLength = value.trim().length;
							const overLimit = value.length > MAX_LENGTH;
							const canSubmit =
								trimmedLength > 0 && !overLimit && !mutation.isPending;
							const isComposing =
								isFocused ||
								expanded ||
								trimmedLength > 0 ||
								Boolean(openReId) ||
								typePopoverOpen ||
								kaomojiOpen;

							return (
								<motion.form
									layout
									transition={dockTransition}
									id={formId}
									data-layout="mobile-floating"
									data-composing={isComposing ? "true" : "false"}
									onFocus={() => setIsFocused(true)}
									onBlur={(e) => {
										if (
											!e.currentTarget.contains(e.relatedTarget as Node | null)
										) {
											setIsFocused(false);
										}
									}}
									onSubmit={(e) => {
										e.preventDefault();
										form.handleSubmit();
									}}
									className={cn(
										"pointer-events-auto w-full transition-[border-radius,box-shadow] duration-200 focus-within:ring-primary/50",
										glassSurfaceClass,
										isComposing
											? "rounded-[24px] px-3.5 py-2.5"
											: "rounded-[28px] px-2.5 py-2",
									)}
								>
									<div
										className={cn(
											"flex",
											isComposing
												? "flex-col gap-2"
												: "flex-row items-center gap-2.5",
										)}
									>
										<motion.div
											layout="position"
											transition={dockTransition}
											className={cn(
												"flex min-w-0 flex-1 gap-2.5",
												isComposing ? "w-full items-start" : "items-center",
											)}
										>
											<Avatar
												className={cn(
													"size-9 shrink-0 ring-1 ring-border/60 dark:ring-white/15",
													isComposing && "mt-0.5",
												)}
											>
												<AvatarImage src={userImage} alt={userName} />
												<AvatarFallback className="bg-muted text-xs text-muted-foreground">
													{userName.slice(0, 2).toUpperCase()}
												</AvatarFallback>
											</Avatar>

											<div className="min-w-0 flex-1">
												<textarea
													ref={textareaRef}
													id={inputId}
													name={field.name}
													rows={1}
													value={value}
													aria-label={
														openReId
															? `回复 @${activeReplyData?.userName || ""}`
															: "发布评论"
													}
													aria-invalid={overLimit}
													autoComplete="off"
													placeholder={
														openReId
															? `回复 @${activeReplyData?.userName || ""}...`
															: "发布你的回复"
													}
													onFocus={() => setIsFocused(true)}
													onBlur={(e) => {
														cursorPosRef.current = {
															start: e.currentTarget.selectionStart ?? 0,
															end: e.currentTarget.selectionEnd ?? 0,
														};
														field.handleBlur();
													}}
													onChange={(e) => {
														field.handleChange(e.target.value);
														syncTextareaHeight(
															e.currentTarget,
															expanded,
															false,
														);
													}}
													onKeyDown={(e) => {
														if (
															(e.ctrlKey || e.metaKey) &&
															e.key === "Enter" &&
															canSubmit
														) {
															e.preventDefault();
															form.handleSubmit();
														}
													}}
													className="block w-full resize-none bg-transparent py-1 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/80"
													style={{ height: expanded ? "96px" : "28px" }}
												/>
												{overLimit && (
													<p className="mt-1 text-[11px] tabular-nums text-destructive">
														{value.length} / {MAX_LENGTH}（2000
														字作文喵喵记不住喵）
													</p>
												)}
											</div>
										</motion.div>

										<motion.div
											layout
											transition={dockTransition}
											className={cn(
												"flex items-center gap-1",
												isComposing ? "w-full justify-between" : "shrink-0",
											)}
										>
											<motion.div
												layout="position"
												transition={dockTransition}
												className="flex items-center gap-1"
											>
												{renderKaomojiPicker(
													"top",
													isComposing ? "start" : "end",
												)}
												{renderTypeSelector(
													"top",
													isComposing ? "start" : "end",
												)}

												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													aria-label={expanded ? "收起输入框" : "展开输入框"}
													title={expanded ? "收起输入框" : "展开输入框"}
													onClick={() => {
														setExpanded((prev) => !prev);
														requestAnimationFrame(() => {
															textareaRef.current?.focus();
														});
													}}
													className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
												>
													{expanded ? (
														<Minimize2 className="size-4" aria-hidden="true" />
													) : (
														<Maximize2 className="size-4" aria-hidden="true" />
													)}
												</Button>
											</motion.div>

											<motion.div layout="position" transition={dockTransition}>
												<Button
													type="submit"
													form={formId}
													size="icon-sm"
													aria-label="发送评论"
													title="发送（Ctrl+Enter）"
													disabled={!canSubmit}
													className="size-8 shrink-0 rounded-full"
												>
													{mutation.isPending ? (
														<Spinner className="size-4" />
													) : (
														<ArrowUp className="size-4" aria-hidden="true" />
													)}
												</Button>
											</motion.div>
										</motion.div>
									</div>
								</motion.form>
							);
						}}
					</form.Field>
				</div>
			</LayoutGroup>
		</div>,
	);
};
