'use client'
import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@web/lib/nav'
import { memo, useMemo } from 'react'
import { EmptyState } from '@web/components/shared/empty-state'
import { SpotlightFrame } from '@web/components/shared/spotlight-frame'
import { commentAnchorId, useCommentAnchor } from '@web/hooks/use-comment-anchor'
import { elysiaErrorF } from '@web/lib'
import { formatRelativeTime } from '@web/lib/format-relative-time'
import { authClient } from '@web/server/auth/auth-client'
import { getCmments } from '@web/server/comments'
import { replycardActions } from '@web/stores/reply-edit-input'
import {
  MessageCircleQuestionMark,
  MessageSquare,
  MessageSquareHeart,
  ShieldQuestionMark,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar'
import { Badge } from '../ui/badge'
import { ReplyEidtInput } from './reply-edit-input'
import { CommentMarkdown } from './comment-markdown'
import { CommentActions } from './comment-actions'
import { CommentPermalink } from './comment-permalink'
import {
  commentPrimaryAvatar,
  commentPrimaryRow,
  commentReplyAvatar,
  commentReplyRail,
  commentThread,
} from './thread-classes'

/**
 * 评论类型徽标：只用语义色（info / primary / warning）+ 同色淡底，
 * 不再写死 blue/purple/yellow 原始调色板，深浅色主题共用一套。
 */
const typeLabelMap: Record<
  string,
  { label: string; className: string; icon: typeof ShieldQuestionMark }
> = {
  comment: {
    label: '讨论',
    className: 'text-info bg-info/10',
    icon: MessageSquareHeart,
  },
  feedback: {
    label: '反馈',
    className: 'text-primary bg-primary/10',
    icon: MessageCircleQuestionMark,
  },
  question: {
    label: '提问',
    className: 'text-warning bg-warning/10',
    icon: ShieldQuestionMark,
  },
}

const Route = getRouteApi('/:id/comment')

type CommentsData = Exclude<Awaited<ReturnType<typeof getCmments>>, null>
type CommentEntry = NonNullable<CommentsData['comments']>[number]

const ReplyItem = memo(function ReplyItem({
  comment,
  commentMap,
  targetId,
  targetType,
  currentUserId,
  depth = 0,
}: {
  comment: CommentEntry | undefined
  commentMap: Map<string, CommentEntry>
  targetId: string
  targetType: string
  currentUserId?: string | null
  depth?: number
}) {
  const replies = useMemo(
    () =>
      [...(comment?.re ?? [])].sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      ),
    [comment],
  )

  if (!comment) return null
  if (replies.length === 0) return null

  return (
    // 引导线落在上级一级评论头像的垂直中轴（x = 头像宽 / 2）上，回复行整体缩进到
    // 上级正文列（x = 头像宽 + 头像与正文的间距）；两者都由 .comment-thread 上的
    // 几何变量派生，class 统一来自 ./thread-classes（与论坛帖子详情页共用）。
    // 更深层不再继续加缩进也不画线（扁平化），靠「回复@xx」保留上下文，
    // 避免 3 层嵌套后正文被挤到半屏宽。
    <div className={depth === 0 ? commentReplyRail : 'mt-1'}>
      {replies.map((reply) => (
        // id 是每层回复的锚点（链接 #comment-<id> 靠它定位）。回复是扁平化渲染的，
        // 每条只出现一次，所以 id 唯一。不加 scroll-mt-*：滚动统一走
        // @web/lib/anchor-scroll，它自己让位 html 的 scroll-padding-top。
        <div
          className="py-1.5 first:pt-0 last:pb-0"
          key={reply.id}
          id={commentAnchorId(reply.id)}
        >
          <div className="flex gap-2">
            <Avatar className={commentReplyAvatar}>
              <AvatarImage src={reply.user?.image || ''} alt={reply.user?.name} />
              <AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
                {reply.user?.name.slice(0, 2).toUpperCase()}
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
                <button
                  type="button"
                  className="text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                  onClick={() => {
                    replycardActions.openReId(reply.id, {
                      id: reply.id,
                      userId: reply.user?.id,
                      userName: reply.user?.name,
                    })
                  }}
                >
                  回复
                </button>
                <CommentPermalink id={reply.id} />
                <CommentActions
                  comment={reply}
                  currentUserId={currentUserId}
                  targetType={targetType}
                  targetId={targetId}
                />
              </div>

              <div className="mt-0.5 text-sm text-foreground/80">
                <CommentMarkdown content={reply.content} />
              </div>

              <ReplyEidtInput
                reId={reply.id}
                targetId={targetId}
                commentscomp={false}
                targetType="game"
              />
              <ReplyItem
                comment={commentMap.get(reply.id)}
                commentMap={commentMap as any}
                targetId={targetId}
                targetType={targetType}
                currentUserId={currentUserId}
                depth={depth + 1}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
})

export function CommentItem({ targetType }: { targetType: string }) {
  const { commentsData, id } = Route.useLoaderData()

  const { data } = useQuery({
    queryKey: ['comments', targetType, id],
    queryFn: async () =>
      await getCmments({
        data: {
          targetType: targetType,
          targetId: id,
        },
      }),
    initialData: commentsData,
    // loader 已提供 initialData；不设 staleTime 会在挂载时立即判 stale 重拉一次
    staleTime: 30_000,
  })
  const { data: session } = useQuery({
    queryKey: ['auth'],
    queryFn: async () => {
      const { data: res, error } = await authClient.getSession()
      elysiaErrorF(error)
      return res
    },
  })

  const commentMap = useMemo(
    () => new Map((data?.comments ?? []).map((c: any) => [c.id, c] as const)),
    [data?.comments],
  )

  // 评论锚点：带 #comment-<id> 的链接进来时，缓慢滚到那条评论 + 淡入高亮框。
  // loader 给了 initialData，所以 SSR HTML 里就有评论（原生 hash 跳转先到位的
  // 情况下 anchor-scroll 会判定「已到位」跳过空动画，高亮照常显示）。
  const anchor = useCommentAnchor()

  if (data?.comments.length === 0)
    return (
      <EmptyState
        size="sm"
        icon={MessageSquare}
        title="暂无评论"
        description="来写第一条评论吧"
      />
    )

  return (
    <div className={`${commentThread} mt-3 divide-y divide-border/60`}>
      <SpotlightFrame
        target={anchor.target}
        shown={anchor.shown}
        attributes={{ 'data-comment-spotlight': '' }}
      />
      {data?.comments?.map((items: any) => {
        const typeMeta = typeLabelMap[items.type]
        const IconComponent = typeMeta?.icon
        return (
          // 一级评论的锚点 id（链接 #comment-<id> 靠它定位）。unique 有保证：
          // 列表只返回根评论，回复挂在各自的根下面各渲染一次。
          <div
            key={items.id}
            id={commentAnchorId(items.id)}
            className="py-3 first:pt-0 last:pb-0"
          >
            <div className={commentPrimaryRow}>
              <Avatar className={commentPrimaryAvatar}>
                <AvatarImage
                  src={items.user?.image || ''}
                  alt={items.user?.name}
                />
                <AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
                  {items.user?.name.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap gap-x-2 gap-y-0.5 items-center">
                  <span className="text-sm font-medium text-foreground">
                    {items.user?.name}
                  </span>
                  {typeMeta && (
                    <Badge
                      variant="secondary"
                      className={`h-[18px] px-1.5 text-[10px] ${typeMeta.className}`}
                    >
                      {IconComponent && (
                        <IconComponent data-icon="inline-start" />
                      )}
                      {typeMeta.label}
                    </Badge>
                  )}
                  <span className="flex shrink-0 gap-2 items-center ml-auto text-xs text-muted-foreground">
                    <span className="tabular-nums">
                      {formatRelativeTime(items.createdAt)}
                    </span>
                    {session && (
                      <button
                        type="button"
                        className="transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                        onClick={() => {
                          replycardActions.openReId(items.id, {
                            id: items.id,
                            userId: items.user?.id,
                            userName: items.user?.name,
                          })
                        }}
                      >
                        回复
                      </button>
                    )}
                    <CommentPermalink id={items.id} />
                    <CommentActions
                      comment={items}
                      currentUserId={session?.user?.id}
                      targetType={targetType}
                      targetId={id}
                    />
                  </span>
                </div>

                <div className="mt-0.5">
                  <CommentMarkdown content={items.content} />
                </div>

                <ReplyEidtInput
                  reId={items.id}
                  targetId={id}
                  commentscomp={false}
                  targetType="game"
                />
              </div>
            </div>
            {items.re?.length > 0 && (
              <ReplyItem
                comment={commentMap.get(items.id) as any}
                commentMap={commentMap as any}
                targetId={id}
                targetType={targetType}
                currentUserId={session?.user?.id}
                depth={0}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
