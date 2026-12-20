import { useQuery, useQueryClient } from "@tanstack/react-query";
import { defineRoute, notFound } from "@teyik0/furin";
import { CommentActions } from "@web/components/cmments/comment-actions";
import { CommentMarkdown } from "@web/components/cmments/comment-markdown";
import { CommentPermalink } from "@web/components/cmments/comment-permalink";
import { CommentThreadSkeleton } from "@web/components/cmments/comment-skeleton";
import { ReplyEidtInput } from "@web/components/cmments/reply-edit-input";
import {
	commentPrimaryAvatar,
	commentPrimaryRow,
	commentReplyAvatar,
	commentReplyRail,
	commentThread,
} from "@web/components/cmments/thread-classes";
import { RichContent } from "@web/components/RichContent";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@web/components/shared/breadcrumb";
import { EmptyState } from "@web/components/shared/empty-state";
import { SectionHeader } from "@web/components/shared/section-header";
import { SpotlightFrame } from "@web/components/shared/spotlight-frame";
import { TopicDetailSkeleton } from "@web/components/topics/topic-detail-skeleton";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@web/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@web/components/ui/avatar";
import { Badge } from "@web/components/ui/badge";
import { Button } from "@web/components/ui/button";
import { Card, CardContent, CardHeader } from "@web/components/ui/card";
import { seoTemplate } from "@web/config/seoTemplate";
import {
	commentAnchorId,
	useCommentAnchor,
} from "@web/hooks/use-comment-anchor";
import { ApiError } from "@web/lib";
import { formatCount } from "@web/lib/format-count";
import { formatRelativeTime } from "@web/lib/format-relative-time";
import { Link, useNavigate } from "@web/lib/nav";
import { seoMeta, truncateText } from "@web/lib/seo";
import { cn } from "@web/lib/utils";
import { authClient } from "@web/server/auth/auth-client";
import { getCmments } from "@web/server/comments";
import {
	deleteTopic,
	getTopic,
	toggleTopicFavorite,
	toggleTopicLike,
} from "@web/server/topics";
import { recordTopicView } from "@web/server/views";
import { replycardActions } from "@web/stores/reply-edit-input";
import { t } from "elysia";
import {
	Bookmark,
	Eye,
	Heart,
	MessageSquare,
	Pencil,
	Trash2,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const byCreatedAtAsc = (a: any, b: any) =>
	Date.parse(a.createdAt) - Date.parse(b.createdAt);

export const route = defineRoute("/topics/$topicId/")
	.config({ mode: "ssr", params: t.Object({ topicId: t.String() }) })
	.loader(async ({ params, request }) => {
		const id = Number(params.topicId);
		// 只取公共数据：详情页会被列表页视口预取批量请求，跳过会话省一次往返。
		// 未发布/已删除的帖子只对归属者与管理员可见，公共取数 404 时再带会话取
		// 一次 —— 既保证旁人拿到 404，也让本人/管理员能看到自己的帖子。
		try {
			return { topic: await getTopic({ data: { id, publicOnly: true } }) };
		} catch (error) {
			if (!(error instanceof ApiError && error.status === 404)) throw error;
			if (!request.headers.get("cookie")) notFound({ message: "帖子不存在" });
			try {
				return { topic: await getTopic({ data: { id } }) };
			} catch (retryError) {
				if (retryError instanceof ApiError && retryError.status === 404) {
					notFound({ message: "帖子不存在" });
				}
				throw retryError;
			}
		}
	})
	.head(({ topic, params }) =>
		seoMeta({
			title: `${topic?.title || "帖子"} | ${seoTemplate.title}`,
			description: topic?.content
				? truncateText(topic.content, 150)
				: undefined,
			path: `/topics/${params.topicId}`,
			type: "article",
		}),
	)
	.page(({ topic: loadedTopic, params }) => (
		<TopicDetailPage topic={loadedTopic} topicId={params.topicId} />
	));

function TopicDetailPage({
	topic: loadedTopic,
	topicId,
}: {
	topic: Awaited<ReturnType<typeof getTopic>>;
	topicId: string;
}) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [deleteOpen, setDeleteOpen] = useState(false);
	const { data: topic, isPending } = useQuery({
		queryKey: ["topic", topicId],
		queryFn: async () => await getTopic({ data: { id: Number(topicId) } }),
		initialData: loadedTopic,
		staleTime: 30_000,
	});
	const { data: session } = useQuery({
		queryKey: ["auth"],
		queryFn: async () => {
			const { data: res, error } = await authClient.getSession();
			if (error) return null;
			return res;
		},
	});

	/** 已上报过阅读数的帖子 id：同一实例重复渲染不重复计数 */
	const recordedRef = useRef<string | null>(null);

	// 阅读数上报：只在组件真正挂载（= 用户进入页面）时记一次。
	// 列表页的悬停/视口预取走 router.prefetch，不会挂载组件，因此不会污染统计。
	// 成功后就地把缓存里的 viewCount +1，让本次访问立刻体现在数字上；
	// 失败静默忽略——阅读数是旁路统计，不能挡住正文渲染。
	useEffect(() => {
		if (!topic || recordedRef.current === topicId) return;
		recordedRef.current = topicId;
		void recordTopicView({ data: { topicId } })
			.then(() => {
				queryClient.setQueryData(["topic", topicId], (prev: any) =>
					prev ? { ...prev, viewCount: (prev.viewCount ?? 0) + 1 } : prev,
				);
			})
			.catch(() => {
				// silently ignore recording failures
			});
	}, [topic, topicId, queryClient]);

	if (!topic) {
		// 数据还没到（loader 未带数据 / 站内切页首帧）时出骨架，
		// 只有查询已经结束仍为空才判定「帖子不存在」。
		if (isPending) return <TopicDetailSkeleton />;
		return (
			<div className="mx-auto w-full max-w-4xl">
				<EmptyState
					surface
					icon={MessageSquare}
					title="帖子不存在"
					description="它可能已被删除，或者链接不对"
					action={
						<Button
							variant="outline"
							render={<Link to="/topics" search={{ page: 1 }} />}
						>
							返回论坛
						</Button>
					}
				/>
			</div>
		);
	}

	const isOwner = session?.user?.id === (topic as any).userId;
	const isAdmin = session?.user?.role === "admin";
	const status = (topic as any).status;

	const handleDelete = async () => {
		await deleteTopic({ data: { id: Number(topicId) } });
		queryClient.invalidateQueries({ queryKey: ["topics"] });
		toast.success("删除成功喵～");
		navigate({ to: "/topics", search: { page: 1 } });
	};

	return (
		<div className="mx-auto w-full max-w-4xl">
			<Breadcrumb className="mb-4">
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink render={<Link to="/" />}>首页</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbLink render={<Link to="/topics" search={{ page: 1 }} />}>
							论坛
						</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbPage>{(topic as any).title}</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>

			<Card>
				<CardHeader className="gap-3">
					<div className="flex gap-3 justify-between items-start">
						<h1
							className="min-w-0 text-2xl font-semibold tracking-tight text-balance"
							style={{ viewTransitionName: `topic-title-${topicId}` }}
						>
							{(topic as any).title}
						</h1>
						{status && status !== "published" && (
							<Badge
								variant="outline"
								className="shrink-0 text-warning bg-warning/10 border-warning/30"
							>
								{status === "draft"
									? "草稿"
									: status === "deleted"
										? "已删除"
										: "未发布"}
							</Badge>
						)}
					</div>

					<div className="flex flex-wrap gap-x-2 gap-y-1 items-center">
						<Avatar
							className="size-8"
							style={{ viewTransitionName: `topic-avatar-${topicId}` }}
						>
							<AvatarImage
								src={(topic as any).user?.image || ""}
								alt={(topic as any).user?.name}
							/>
							<AvatarFallback className="text-xs text-muted-foreground bg-muted">
								{(topic as any).user?.name?.slice(0, 2).toUpperCase()}
							</AvatarFallback>
						</Avatar>
						<span
							className="inline-block text-sm font-medium text-foreground/90"
							style={{ viewTransitionName: `topic-nick-${topicId}` }}
						>
							{(topic as any).user?.name}
						</span>
						<span className="text-xs tabular-nums text-muted-foreground">
							{formatRelativeTime((topic as any).createdAt)}
						</span>
						{/* 阅读数：累计浏览量（galrc_stat_windows kind='topic_view'）。
						    详情页 HTML 由 CDN 缓存（s-maxage=120），冷缓存命中的页面上
						    这个数字最多滞后两分钟，属于预期。 */}
						<span
							className="flex gap-1 items-center text-xs tabular-nums text-muted-foreground"
							title="阅读量"
						>
							<Eye className="size-3.5" aria-hidden="true" />
							<span>{formatCount((topic as any).viewCount ?? 0)}</span>
						</span>
						{(isOwner || isAdmin) && (
							<div className="flex gap-1 items-center ml-auto">
								<Link to="/topics/:topicId/edit" params={{ topicId }}>
									<Button variant="ghost" size="sm">
										<Pencil className="size-3.5" aria-hidden="true" />
										编辑
									</Button>
								</Link>
								<AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
									<AlertDialogTrigger
										render={
											<Button
												variant="ghost"
												size="sm"
												className="text-destructive hover:text-destructive hover:bg-destructive/10"
											>
												<Trash2 className="size-3.5" aria-hidden="true" />
												删除
											</Button>
										}
									/>
									<AlertDialogContent>
										<AlertDialogHeader>
											<AlertDialogTitle>
												确定要删除这个帖子吗？
											</AlertDialogTitle>
											<AlertDialogDescription>
												删除后将无法恢复，确定要继续吗？
											</AlertDialogDescription>
										</AlertDialogHeader>
										<AlertDialogFooter>
											<AlertDialogCancel>取消</AlertDialogCancel>
											<AlertDialogAction
												variant="destructive"
												onClick={handleDelete}
											>
												确认删除
											</AlertDialogAction>
										</AlertDialogFooter>
									</AlertDialogContent>
								</AlertDialog>
							</div>
						)}
					</div>
				</CardHeader>
				<CardContent>
					<RichContent
						content={(topic as any).content}
						contentType={(topic as any).contentType || "markdown"}
					/>
					{session && status === "published" && (
						<div className="flex gap-2 items-center pt-3 mt-5 border-t border-border/60">
							<LikeButton topic={topic as any} topicId={topicId} />
							<FavoriteButton topic={topic as any} topicId={topicId} />
						</div>
					)}
				</CardContent>
			</Card>

			<section className="mt-8">
				<SectionHeader icon={MessageSquare} title="评论" />
				<TopicComments
					targetType="topic"
					targetId={topicId}
					session={session}
					readOnly={status !== "published"}
				/>
			</section>
		</div>
	);
}

function LikeButton({ topic, topicId }: { topic: any; topicId: string }) {
	const queryClient = useQueryClient();
	const pendingRef = useRef(false);
	const [pending, setPending] = useState(false);

	const handleToggle = async () => {
		if (pendingRef.current) return;
		pendingRef.current = true;
		setPending(true);

		const queryKey = ["topic", topicId];
		const previous = queryClient.getQueryData<any>(queryKey);
		const previousLiked = !!previous?.isLiked;
		const previousCount = previous?.likeCount ?? 0;
		const nextLiked = !previousLiked;

		// 乐观更新：先翻转状态并调整计数，失败再回滚
		queryClient.setQueryData(queryKey, (prev: any) =>
			prev
				? {
						...prev,
						isLiked: nextLiked,
						likeCount: Math.max(0, previousCount + (nextLiked ? 1 : -1)),
					}
				: prev,
		);

		try {
			const res = await toggleTopicLike({ data: { id: Number(topicId) } });
			const liked = typeof res?.liked === "boolean" ? res.liked : nextLiked;
			const likeCount =
				typeof res?.likeCount === "number" ? res.likeCount : undefined;
			// 以服务端返回的真实状态和计数收敛
			queryClient.setQueryData(queryKey, (prev: any) =>
				prev
					? {
							...prev,
							isLiked: liked,
							likeCount: likeCount ?? prev.likeCount,
						}
					: prev,
			);
			toast.success(liked ? "点赞成功喵～谢谢你的喜欢喵" : "取消点赞喵～");
		} catch {
			// 只回滚点赞相关字段，避免覆盖同时发生的其他更新（如阅读数 +1）
			queryClient.setQueryData(queryKey, (prev: any) =>
				prev
					? {
							...prev,
							isLiked: previousLiked,
							likeCount: previousCount,
						}
					: prev,
			);
			toast.error("点赞失败喵～喵喵没帮上忙，等会儿再试试喵");
		} finally {
			pendingRef.current = false;
			setPending(false);
		}
	};

	return (
		<Button
			variant="ghost"
			size="sm"
			aria-pressed={!!topic.isLiked}
			disabled={pending}
			className={cn(
				"gap-1 tabular-nums",
				topic.isLiked ? "text-primary" : "text-muted-foreground",
			)}
			onClick={handleToggle}
		>
			<Heart
				className={cn("size-4", topic.isLiked && "fill-current")}
				aria-hidden="true"
			/>
			<span>{topic.likeCount ?? 0}</span>
		</Button>
	);
}

function FavoriteButton({ topic, topicId }: { topic: any; topicId: string }) {
	const queryClient = useQueryClient();
	const pendingRef = useRef(false);
	const [pending, setPending] = useState(false);

	const handleToggle = async () => {
		if (pendingRef.current) return;
		pendingRef.current = true;
		setPending(true);

		const queryKey = ["topic", topicId];
		const previous = queryClient.getQueryData<any>(queryKey);
		const previousFavorited = !!previous?.isFavorited;
		const previousCount = previous?.favoriteCount ?? 0;
		const nextFavorited = !previousFavorited;

		// 乐观更新：先翻转状态并调整计数，失败再回滚
		queryClient.setQueryData(queryKey, (prev: any) =>
			prev
				? {
						...prev,
						isFavorited: nextFavorited,
						favoriteCount: Math.max(
							0,
							previousCount + (nextFavorited ? 1 : -1),
						),
					}
				: prev,
		);

		try {
			const res = await toggleTopicFavorite({
				data: { id: Number(topicId) },
			});
			const favorited =
				typeof res?.favorited === "boolean" ? res.favorited : nextFavorited;
			const favoriteCount =
				typeof res?.favoriteCount === "number" ? res.favoriteCount : undefined;
			// 以服务端返回的真实状态和计数收敛
			queryClient.setQueryData(queryKey, (prev: any) =>
				prev
					? {
							...prev,
							isFavorited: favorited,
							favoriteCount: favoriteCount ?? prev.favoriteCount,
						}
					: prev,
			);
			toast.success(
				favorited ? "收藏成功喵～在收藏里就能找到它啦" : "取消收藏喵～",
			);
		} catch {
			// 只回滚收藏相关字段，避免覆盖同时发生的其他更新（如阅读数 +1）
			queryClient.setQueryData(queryKey, (prev: any) =>
				prev
					? {
							...prev,
							isFavorited: previousFavorited,
							favoriteCount: previousCount,
						}
					: prev,
			);
			toast.error("收藏失败喵～喵喵没帮上忙，等会儿再试试喵");
		} finally {
			pendingRef.current = false;
			setPending(false);
		}
	};

	return (
		<Button
			variant="ghost"
			size="sm"
			aria-pressed={!!topic.isFavorited}
			disabled={pending}
			className={cn(
				"gap-1 tabular-nums",
				topic.isFavorited ? "text-warning" : "text-muted-foreground",
			)}
			onClick={handleToggle}
		>
			<Bookmark
				className={cn("size-4", topic.isFavorited && "fill-current")}
				aria-hidden="true"
			/>
			<span>{topic.favoriteCount ?? 0}</span>
		</Button>
	);
}

function TopicCommentsSkeleton() {
	return <CommentThreadSkeleton />;
}

function TopicComments({
	targetType,
	targetId,
	session,
	readOnly = false,
}: {
	targetType: string;
	targetId: string;
	session: any;
	/** 未发布/已删除的帖子不接受新评论，只读展示已有评论 */
	readOnly?: boolean;
}) {
	const { data: commentsData, isLoading } = useQuery({
		queryKey: ["comments", targetType, targetId],
		queryFn: async () => {
			return getCmments({
				data: {
					targetType,
					targetId,
					page: 1,
					limit: 50,
				},
			});
		},
	});

	// 评论锚点：带 #comment-<id> 的链接进来时，缓慢滚到那条评论 + 淡入高亮框。
	// 这里的评论是客户端 useQuery 拉的（SSR 时只有骨架），所以 hook 会先等元素
	// 出现再定位；必须在 `if (isLoading)` 之前调用，否则 hook 顺序会错位。
	const anchor = useCommentAnchor();

	if (isLoading) {
		return <TopicCommentsSkeleton />;
	}

	const comments = commentsData?.comments ?? [];

	return (
		<div className={cn("space-y-4", !readOnly && "max-md:pb-24")}>
			<SpotlightFrame
				target={anchor.target}
				shown={anchor.shown}
				attributes={{ "data-comment-spotlight": "" }}
			/>
			{!readOnly && (
				<ReplyEidtInput
					targetType={targetType}
					targetId={targetId}
					commentscomp={true}
					showTypeSelector={false}
				/>
			)}

			{comments.length > 0 ? (
				<div className={`${commentThread} divide-y divide-border/60`}>
					{comments.map((comment: any) => (
						<CommentCard
							key={comment.id}
							comment={comment}
							targetType={targetType}
							targetId={targetId}
							session={session}
							readOnly={readOnly}
						/>
					))}
				</div>
			) : (
				<EmptyState
					size="sm"
					icon={MessageSquare}
					title="暂无评论"
					description="来写第一条评论吧"
				/>
			)}
		</div>
	);
}

function CommentCard({
	comment,
	targetType,
	targetId,
	session,
	readOnly = false,
}: {
	comment: any;
	targetType: string;
	targetId: string;
	session: any;
	readOnly?: boolean;
}) {
	return (
		// id 是一级评论的锚点（链接 #comment-<id> 靠它定位）。不加 scroll-mt-*：
		// 滚动统一走 @web/lib/anchor-scroll，它自己让位 html 的 scroll-padding-top。
		<div id={commentAnchorId(comment.id)} className="py-4 first:pt-0 last:pb-0">
			<div className={commentPrimaryRow}>
				<Avatar className={commentPrimaryAvatar}>
					<AvatarImage
						src={comment.user?.image || ""}
						alt={comment.user?.name}
					/>
					<AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
						{comment.user?.name?.slice(0, 2).toUpperCase()}
					</AvatarFallback>
				</Avatar>
				<div className="flex-1 min-w-0">
					<div className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
						<span className="text-sm font-medium text-foreground">
							{comment.user?.name}
						</span>
						<span className="text-xs tabular-nums text-muted-foreground">
							{formatRelativeTime(comment.createdAt)}
						</span>
					</div>

					<div className="mt-1">
						<CommentMarkdown content={comment.content} />
					</div>

					<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
						{session && !readOnly && (
							<button
								type="button"
								className="transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
								onClick={() => {
									replycardActions.openReId(comment.id, {
										id: comment.id,
										userId: comment.user?.id,
										userName: comment.user?.name,
										content: comment.content,
									});
								}}
							>
								回复
							</button>
						)}
						<CommentPermalink id={comment.id} />
						<CommentActions
							comment={comment}
							currentUserId={session?.user?.id}
							targetType={targetType}
							targetId={targetId}
							disabled={readOnly}
						/>
					</div>
					{session && !readOnly && (
						<ReplyEidtInput
							reId={comment.id}
							targetType={targetType}
							targetId={targetId}
							commentscomp={false}
							showTypeSelector={false}
						/>
					)}
				</div>
			</div>

			{/* 二级回复挂在 flex 行之外（与游戏评论区一致）：容器左缘回到线程左缘，
			    引导线才能落在上级头像中轴、回复整体缩进到上级正文列。mt-1 由
			    commentReplyRail 自带，别在外面再包一层间距。 */}
			{comment.re?.length > 0 && (
				<ReplyList
					replies={comment.re}
					targetType={targetType}
					targetId={targetId}
					session={session}
					readOnly={readOnly}
					depth={0}
				/>
			)}
		</div>
	);
}

function ReplyList({
	replies,
	targetType,
	targetId,
	session,
	readOnly = false,
	depth = 0,
}: {
	replies: any[];
	targetType: string;
	targetId: string;
	session: any;
	readOnly?: boolean;
	depth?: number;
}) {
	const sorted = useMemo(() => [...replies].sort(byCreatedAtAsc), [replies]);

	const content = sorted.map((reply) => (
		<Fragment key={reply.id}>
			{/* 每一层回复的锚点（回复扁平化渲染，每条只出现一次，id 唯一） */}
			<div className="py-2 first:pt-0 last:pb-0" id={commentAnchorId(reply.id)}>
				<div className="flex gap-2.5">
					<Avatar className={commentReplyAvatar}>
						<AvatarImage src={reply.user?.image || ""} alt={reply.user?.name} />
						<AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
							{reply.user?.name?.slice(0, 2).toUpperCase()}
						</AvatarFallback>
					</Avatar>
					<div className="flex-1 min-w-0">
						<div className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
							<span className="text-[13px] font-medium text-foreground">
								{reply.user?.name}
							</span>
							{reply.reUser && (
								<span className="text-xs text-primary">
									回复 @{reply.reUser.name}
								</span>
							)}
							<span className="text-xs tabular-nums text-muted-foreground">
								{formatRelativeTime(reply.createdAt)}
							</span>
						</div>

						<div className="mt-1 text-sm text-foreground/85">
							<CommentMarkdown content={reply.content} />
						</div>

						<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
							{session && !readOnly && (
								<button
									type="button"
									className="transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
									onClick={() => {
										replycardActions.openReId(reply.id, {
											id: reply.id,
											userId: reply.user?.id,
											userName: reply.user?.name,
											content: reply.content,
										});
									}}
								>
									回复
								</button>
							)}
							<CommentPermalink id={reply.id} />
							<CommentActions
								comment={reply}
								currentUserId={session?.user?.id}
								targetType={targetType}
								targetId={targetId}
								disabled={readOnly}
							/>
						</div>
						{session && !readOnly && (
							<ReplyEidtInput
								reId={reply.id}
								targetType={targetType}
								targetId={targetId}
								commentscomp={false}
								showTypeSelector={false}
							/>
						)}
					</div>
				</div>
			</div>
			{reply.re?.length > 0 && (
				<ReplyList
					replies={reply.re}
					targetType={targetType}
					targetId={targetId}
					session={session}
					readOnly={readOnly}
					depth={depth + 1}
				/>
			)}
		</Fragment>
	));

	return depth === 0 ? (
		<div className={commentReplyRail}>{content}</div>
	) : (
		content
	);
}
