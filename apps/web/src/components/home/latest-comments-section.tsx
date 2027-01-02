import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { SectionHeader } from "@web/components/shared/section-header";
import { Avatar, AvatarFallback, AvatarImage } from "@web/components/ui/avatar";
import { Card, CardContent } from "@web/components/ui/card";
import { Skeleton } from "@web/components/ui/skeleton";
import { commentAnchorId } from "@web/hooks/use-comment-anchor";
import { formatRelativeTime } from "@web/lib/format-relative-time";
import { markdownToPlainText } from "@web/lib/markdown-plain-text";
import { Link } from "@web/lib/nav";
import { getLatestComments } from "@web/server/comments";
import { r18Store } from "@web/stores/r18Store";
import { MessageSquare } from "lucide-react";

/** 与「最新帖子」取同一条数，两列并排时高度接近。 */
const LATEST_COMMENTS_LIMIT = 6;

// 骨架行数与真实行数一致
const COMMENT_SKELETON_KEYS = Array.from(
	{ length: LATEST_COMMENTS_LIMIT },
	(_, index) => `latest-comment-skeleton-${index}`,
);

type LatestCommentsData = NonNullable<
	Awaited<ReturnType<typeof getLatestComments>>
>;
export type LatestComment = NonNullable<LatestCommentsData["comments"]>[number];

/**
 * 这一条是不是回复。
 *
 * 首页流是根评论与回复混排的（`/comments/latest` 不限 depth），`depth > 0` 就
 * 是回复；`reUser` 是「回复谁」，绝大多数回复都有，但只有 depth 是最稳的判据，
 * 两个都看一下。
 */
function isReplyComment(comment: LatestComment): boolean {
	return comment.depth > 0 || comment.reUser != null;
}

/**
 * 首页「最新评论」的标题行。
 *
 * 不做「更多 →」：站内没有公开的评论列表页（`/comments` 只有后台管理用），
 * 空白 action 不如不放。
 */
export function LatestCommentsSectionHeader() {
	return <SectionHeader icon={MessageSquare} title="最新评论" />;
}

/**
 * 首页「最新评论」。
 *
 * 取的是 `/comments/latest` —— 全站聚合流，**根评论与各层回复混排**（不限
 * depth），按 `createdAt desc` 排；帖子可见性在 API 侧批量过滤，看不到的帖子
 * 下的评论不会出现在这里。
 *
 * 回复行靠 `depth > 0` / `reUser` 认出来，昵称旁标一句「回复 @某人」——首页是
 * 扁平的时间流，不画缩进线，这一句就是唯一的上下文。
 *
 * 正文按纯文本输出（不渲染 markdown）：首页只要一句预览，渲染 markdown 会引入
 * react-markdown 这套重组件，还得自己兜 XSS。
 */
export function LatestCommentsSection() {
	const showR18 = useSelector(r18Store, (s) => s.showR18);
	// 与其它首页区块一致：普通 useQuery，SSR 先出「标题行 + 骨架」，不拖首字节
	const { data: comments, isLoading } = useQuery({
		queryKey: ["homeLatestComments", showR18],
		queryFn: async () => {
			const res = await getLatestComments({
				data: { limit: LATEST_COMMENTS_LIMIT },
			});
			return res?.comments ?? [];
		},
		staleTime: 5 * 60_000,
	});

	if (isLoading) return <LatestCommentsSectionSkeleton />;

	if (!comments || comments.length === 0) return null;

	return (
		<Card>
			<CardContent>
				<LatestCommentsSectionHeader />
				<div className="flex flex-col gap-0.5">
					{comments.map((comment) => (
						<LatestCommentRow key={comment.id} comment={comment} />
					))}
				</div>
			</CardContent>
		</Card>
	);
}

/** 行内容（头像 + 昵称/时间/目标标签 + 正文）。整行可点时外面套 `<Link>`。 */
function LatestCommentBody({
	comment,
	targetLabel,
}: {
	comment: LatestComment;
	/** 目标类型标签（「游戏」/「帖子」）；没有可跳转目标时不渲染 */
	targetLabel?: string;
}) {
	return (
		<>
			<Avatar className="shrink-0 size-6">
				<AvatarImage
					src={comment.user?.image || ""}
					alt={comment.user?.name}
				/>
				<AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
					{comment.user?.name?.slice(0, 2).toUpperCase()}
				</AvatarFallback>
			</Avatar>
			<div className="flex-1 min-w-0">
				<div className="flex gap-2 items-center text-xs text-muted-foreground">
					<span className="font-medium truncate text-foreground/80">
						{comment.user?.name}
					</span>
					{/* 回复行标出「回复谁」：首页是扁平时间流，不画缩进线，这一句就是
					    它和根评论唯一的区别（样式同评论列表的回复行）。昵称可能很长，
					    truncate 让它自己省略，不把右边的相对时间挤出卡片。 */}
					{comment.reUser && (
						<span className="min-w-0 truncate text-primary">
							回复 @{comment.reUser.name}
						</span>
					)}
					<span className="shrink-0 tabular-nums">
						{formatRelativeTime(comment.createdAt)}
					</span>
					{targetLabel && (
						<span className="shrink-0 ml-auto text-primary">{targetLabel}</span>
					)}
				</div>
				<p className="mt-0.5 text-sm line-clamp-2 wrap-break-word text-foreground/80">
					{markdownToPlainText(comment.content)}
				</p>
			</div>
		</>
	);
}

/**
 * 首页最新评论的一行：**整行可点**，点进去直接落到那条评论并高亮。
 *
 * 整行是一条 `<Link>`（不是行内再套一个小链接）：行内嵌套 `<a>` 是非法 HTML，
 * 而且小链接点击热区太小、用户得瞄准「游戏 / 帖子」那几个字。所以目标标签退化成
 * 纯文本，只作为「这条评论在哪」的提示。
 *
 * 没有可跳转目标（targetType 不是 game/topic，或 targetId 缺失）时整行退回普通
 * `<div>`，不给死链。
 *
 * 目标 → 站内地址照抄现有渲染位置，不另造路由：
 * - `targetType === "game"`：游戏评论渲染在 `/:id/comment`（见
 *   `pages/$id/comment.tsx` 的 `<CommentItem targetType="game" />`）；
 * - `targetType === "topic"`：帖子评论渲染在 `/topics/$topicId` 底部（见
 *   `pages/topics/$topicId/index.tsx` 的 `<TopicComments targetType="topic" />`）。
 *
 * 带 `hash="#comment-<id>"`：点进去直接落到那条评论并高亮（定位与高亮见
 * `hooks/use-comment-anchor.ts`）。`@web/lib/nav` 的 `<Link>` 直接透传 furin 的
 * `hash` 入参，所以是 `href="/v17/comment#comment-abc"` 这样的真实锚点链接，
 * 不靠额外脚本改写。
 *
 * 回复也是同一套 id 空间，锚点同样能用：游戏评论页 / 帖子详情页里每条回复都
 * 有自己的 `#comment-<回复 id>`，所以「点回复行 → 落到那条回复」不需要额外处理。
 */
export function LatestCommentRow({ comment }: { comment: LatestComment }) {
	const rowClass =
		"flex gap-2.5 items-start rounded-lg px-2 py-2 transition-colors duration-200 hover:bg-muted/50";
	// 评论 id 是根评论 + 回复共用的同一套 id，锚点一律 #comment-<id>
	const hash = commentAnchorId(comment.id);
	// 无障碍文案区分「评论 / 回复」：读屏用户看不到「回复 @某人」这行小字之外的上下文
	const noun = isReplyComment(comment) ? "回复" : "评论";

	if (comment.targetType === "game" && comment.targetId) {
		return (
			<Link
				to="/:id/comment"
				params={{ id: comment.targetId }}
				hash={hash}
				className={`${rowClass} outline-none focus-visible:ring-2 focus-visible:ring-ring/60`}
				aria-label={`在游戏评论页查看这条${noun}`}
			>
				<LatestCommentBody comment={comment} targetLabel="游戏" />
			</Link>
		);
	}

	if (comment.targetType === "topic" && comment.targetId) {
		return (
			<Link
				to="/topics/:topicId"
				params={{ topicId: comment.targetId }}
				hash={hash}
				className={`${rowClass} outline-none focus-visible:ring-2 focus-visible:ring-ring/60`}
				aria-label={`在帖子页查看这条${noun}`}
			>
				<LatestCommentBody comment={comment} targetLabel="帖子" />
			</Link>
		);
	}

	return (
		<div className={rowClass}>
			<LatestCommentBody comment={comment} />
		</div>
	);
}

// 标题行始终是真实 HTML，只有行内容出加载态
export function LatestCommentsSectionSkeleton() {
	return (
		<Card>
			<CardContent>
				<LatestCommentsSectionHeader />
				<div className="flex flex-col gap-0.5">
					{COMMENT_SKELETON_KEYS.map((key) => (
						<div key={key} className="flex gap-2.5 items-start px-2 py-2">
							<Skeleton className="shrink-0 size-6 rounded-full" />
							<div className="flex-1 min-w-0">
								<Skeleton className="h-3 w-1/2" />
								<Skeleton className="mt-1 h-3.5 w-full" />
								<Skeleton className="mt-1 h-3.5 w-3/4" />
							</div>
						</div>
					))}
				</div>
			</CardContent>
		</Card>
	);
}
