import { comments, db, sql, users } from '@api/libs'
import { emailServer } from '@api/libs/seedMail'
import { ModerationService } from '@api/modules/moderation/service'
import {
  assertTopicVisible,
  filterVisibleTopicIds,
  type TopicViewer,
} from '@api/modules/topics/service'
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
} from 'drizzle-orm'
import { status } from 'elysia'
import { withEmailOnlyForSelf } from './author-email'
import type { CommentModel } from './model'

/** 用户本人发表的评论可编辑 / 可删除的时限：12 小时。 */
export const COMMENT_EDIT_WINDOW_MS = 12 * 60 * 60 * 1000

export const CommentService = {
  // 查询评论
  async getComments(
    { targetType, targetId, page = 1, limit = 20, type }: CommentModel.list,
    viewer?: TopicViewer | null,
  ) {
    // 公开接口只返回正常评论：status 参数是给后台 /comments/admin 用的，
    // 否则任何人传 status=deleted 就能翻出被删除的评论。
    // 帖子类目标还要跟随帖子可见性：未发布/已删除的帖子仅归属者与管理员可读。
    if (targetType === 'topic' && targetId) {
      await assertTopicVisible(targetId, viewer)
    }

    const conditions: any[] = [
      eq(comments.status, 'normal'),
      isNull(comments.parentId),
      isNull(comments.replyToUserId),
    ]

    if (targetType) {
      conditions.push(eq(comments.targetType, targetType))
    }
    if (targetId) {
      conditions.push(eq(comments.targetId, targetId))
    }
    if (type) {
      conditions.push(eq(comments.type, type))
    }

    const whereClause = and(...conditions)

    const [commentsData, countResult] = await Promise.all([
      db
        .select({
          ...getTableColumns(comments),
          user: sql<{
            id: string
            name: string
            email: string
            image: string
          } | null>`
            CASE WHEN ${users.id} IS NOT NULL
              THEN json_build_object('id', ${users.id}, 'name', ${users.name}, 'email', ${users.email}, 'image', ${users.image})
              ELSE NULL
            END
          `.as('user'),
        })
        .from(comments)
        .leftJoin(users, eq(comments.userId, users.id))
        .where(whereClause)
        .orderBy(desc(comments.isPinned), desc(comments.createdAt))
        .offset((page - 1) * limit)
        .limit(limit),
      db
        .select({ total: count() })
        .from(comments)
        .where(whereClause)
        .then((r) => r[0]),
    ])

    // Batch-fetch all replies for this page of comments (2nd query, not N)
    const repliesByRoot = new Map<string, any[]>()
    if (commentsData.length > 0) {
      const rootIds = commentsData.map((c) => c.id)
      const replies = await db
        .select({
          ...getTableColumns(comments),
          user: sql<{
            id: string
            name: string
            email: string
            image: string
          } | null>`
            CASE WHEN ${users.id} IS NOT NULL
              THEN json_build_object('id', ${users.id}, 'name', ${users.name}, 'email', ${users.email}, 'image', ${users.image})
              ELSE NULL
            END
          `.as('user'),
          reUser: sql<{
            id: string
            name: string
            email: string
            image: string
          } | null>`
            CASE WHEN ${comments.replyToUserId} IS NOT NULL
              THEN (SELECT row_to_json("ru".*) FROM (SELECT "id", "name", "email", "image" FROM "galrc_user" WHERE "id" = ${comments.replyToUserId}) "ru")
              ELSE NULL
            END
          `.as('reUser'),
        })
        .from(comments)
        .leftJoin(users, eq(comments.userId, users.id))
        .where(and(gt(comments.depth, 0), inArray(comments.rootId, rootIds)))
        .orderBy(asc(comments.createdAt))
      for (const reply of replies) {
        const rootId = reply.rootId!
        if (!repliesByRoot.has(rootId)) repliesByRoot.set(rootId, [])
        repliesByRoot.get(rootId)!.push(reply)
      }
    }

    // 邮箱只给作者本人看：库里查出的作者行都带 email，返回前按 viewer 裁剪，
    // 根评论的 user、每条回复的 user 与 reUser 都要过同一层（见 author-email.ts）。
    const viewerUserId = viewer?.userId ?? null
    const enriched = commentsData.map((c) => ({
      ...c,
      user: withEmailOnlyForSelf(c.user, viewerUserId),
      re: (repliesByRoot.get(c.id) ?? []).map((reply) => ({
        ...reply,
        user: withEmailOnlyForSelf(reply.user, viewerUserId),
        reUser: withEmailOnlyForSelf(reply.reUser, viewerUserId),
      })),
    }))

    const total = Number(countResult?.total ?? 0)

    return {
      comments: enriched,
      total,
      totalPages: Math.ceil(total / limit),
    }
  },

  /**
   * 全站最新评论（根评论 + 各层回复混排），给首页「最新评论」卡片用。
   *
   * 与 getComments 的三处差异都是有意的：
   * - **不限 depth**：回复也是一条真实评论，首页流里要能出现；
   * - **不按 isPinned 排**：置顶是「那个目标下」的置顶，全站聚合流按 createdAt
   *   desc 排才成立；
   * - 不改 getComments 的语义：游戏评论页 / 帖子详情页依赖「只返回根评论、
   *   回复挂在 re 里」这个结构。
   *
   * 帖子可见性用**批量**过滤而不是像 getComments 那样 `assertTopicVisible`
   * 整条 404：这是全站聚合流，某条评论所属帖子不可见只该剔除那一行，不能让
   * 整页评论流消失。游戏等其它 targetType 没有状态概念，不额外过滤。
   */
  async getLatestComments(
    { limit = 6 }: CommentModel.latest,
    viewer?: TopicViewer | null,
  ) {
    // 可见性是在查完之后按 targetId 批量剔除的，剔完可能不足 limit 条，
    // 所以先多取一些留余量；封顶 200 防止 limit 放大后一次拉太多行。
    const fetchLimit = Math.min(limit * 4, 200)

    const rows = await db
      .select({
        id: comments.id,
        targetType: comments.targetType,
        targetId: comments.targetId,
        parentId: comments.parentId,
        rootId: comments.rootId,
        depth: comments.depth,
        content: comments.content,
        type: comments.type,
        createdAt: comments.createdAt,
        // 公开聚合流不带 email：邮箱只允许作者本人可见自己的，
        // 公开接口（getComments）对非本人返回时同样不带 email 字段，
        // 首页卡片只需要展示昵称与头像。
        user: sql<{
          id: string
          name: string
          image: string
        } | null>`
          CASE WHEN ${users.id} IS NOT NULL
            THEN json_build_object('id', ${users.id}, 'name', ${users.name}, 'image', ${users.image})
            ELSE NULL
          END
        `.as('user'),
        // 被回复的人：回复行靠它渲染「回复 @某人」。
        reUser: sql<{
          id: string
          name: string
          image: string
        } | null>`
          CASE WHEN ${comments.replyToUserId} IS NOT NULL
            THEN (SELECT row_to_json("ru".*) FROM (SELECT "id", "name", "image" FROM "galrc_user" WHERE "id" = ${comments.replyToUserId}) "ru")
            ELSE NULL
          END
        `.as('reUser'),
      })
      .from(comments)
      .leftJoin(users, eq(comments.userId, users.id))
      .where(eq(comments.status, 'normal'))
      .orderBy(desc(comments.createdAt))
      .limit(fetchLimit)

    // 帖子可见性：只有 topic 类目标有「未发布/已删除」状态，其余类型不查。
    const topicIds = rows
      .filter((row) => row.targetType === 'topic')
      .map((row) => row.targetId)
    const visibleTopicIds =
      topicIds.length > 0
        ? new Set(await filterVisibleTopicIds(topicIds, viewer))
        : null

    const visible = visibleTopicIds
      ? rows.filter(
          (row) =>
            row.targetType !== 'topic' || visibleTopicIds.has(row.targetId),
        )
      : rows

    // 不返回 total：过滤发生在查询之后，SQL count 会把不可见帖子的评论也算进去，
    // 而首页卡片固定渲染 limit 行、没有分页入口，没有消费方，给个错的数字不如不给。
    return { comments: visible.slice(0, limit) }
  },

  // 管理员专用（含回复，扁平化）：邮箱仅在此返回，供后台溯源；路由已有 isAdmin 守卫。
  // 管理后台 - 获取所有评论（含回复，扁平化）
  async getCommentsForAdmin({
    targetType,
    targetId,
    page = 1,
    limit = 20,
    type,
    status: statusFilter,
    excludeReplies,
  }: CommentModel.list) {
    const conditions: any[] = []

    if (excludeReplies) {
      conditions.push(eq(comments.depth, 0))
    }
    if (statusFilter) {
      conditions.push(eq(comments.status, statusFilter))
    }
    if (targetType) {
      conditions.push(eq(comments.targetType, targetType))
    }
    if (targetId) {
      conditions.push(eq(comments.targetId, targetId))
    }
    if (type) {
      conditions.push(eq(comments.type, type))
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined

    const [commentsData, countResult] = await Promise.all([
      db
        .select({
          ...getTableColumns(comments),
          user: sql<{
            id: string
            name: string
            email: string
            image: string
          } | null>`
            CASE WHEN ${users.id} IS NOT NULL
              THEN json_build_object('id', ${users.id}, 'name', ${users.name}, 'email', ${users.email}, 'image', ${users.image})
              ELSE NULL
            END
          `.as('user'),
        })
        .from(comments)
        .leftJoin(users, eq(comments.userId, users.id))
        .where(whereClause)
        .orderBy(desc(comments.createdAt))
        .offset((page - 1) * limit)
        .limit(limit),
      db
        .select({ total: count() })
        .from(comments)
        .where(whereClause)
        .then((r) => r[0]),
    ])

    const total = Number(countResult?.total ?? 0)

    return {
      comments: commentsData,
      total,
      totalPages: Math.ceil(total / limit),
    }
  },

  async createComment(
    {
      targetType,
      targetId,
      content,
      parentId,
      replyToUserId,
      type = 'comment',
    }: CommentModel.create,
    userId: string,
  ) {
    // 未发布/已删除的帖子不再接受新评论与回复
    if (targetType === 'topic' && targetId) {
      await assertTopicVisible(targetId, null)
    }

    const now = new Date()
    let depth = 0
    let rootId: string | null = null

    let parent:
      | {
          id: string
          rootId: string | null
          depth: number
          targetType: string
          targetId: string
          userId: string
        }
      | undefined

    if (parentId) {
      parent = await db
        .select({
          id: comments.id,
          rootId: comments.rootId,
          depth: comments.depth,
          targetType: comments.targetType,
          targetId: comments.targetId,
          userId: comments.userId,
        })
        .from(comments)
        .where(and(eq(comments.id, parentId), eq(comments.status, 'normal')))
        .then((r) => r[0])

      if (!parent) {
        throw status(404, '父评论不存在或已被删除')
      }

      depth = parent.depth + 1
      rootId = parent.rootId
    }

    const [inserted] = await db.transaction(async (trx) => {
      const [result] = await trx
        .insert(comments)
        .values({
          targetType,
          targetId,
          userId,
          content,
          type,
          parentId: parentId ?? null,
          rootId: rootId,
          depth,
          replyToUserId: replyToUserId ?? null,
          status: 'normal',
          feedbackStatus: null,
          isPinned: false,
          isWhispers: false,
          lastReplyAt: now,
          meta: null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        } as any)
        .returning()

      // For top-level comments, set rootId to the generated id
      if (!parentId) {
        const idStr = String(result.id)
        await trx
          .update(comments)
          .set({ rootId: idStr })
          .where(eq(comments.id, result.id))
      }

      // Update parent's lastReplyAt
      if (parentId) {
        await trx
          .update(comments)
          .set({ lastReplyAt: now })
          .where(eq(comments.id, parentId))
      }

      return [result]
    })

    // 大模型内容审核：入队只是同步写一行记录，模型调用在后台跑，不阻塞发评论。
    // 未启用 / 检测失败都不能影响评论本身，因此整体包一层 try。
    try {
      await ModerationService.enqueueInspection({
        targetType: 'comment',
        targetId: String(inserted!.id),
        userId,
        content,
      })
    } catch (error) {
      console.error('[moderation] 评论送审入队失败:', error)
    }

    // Fire-and-forget email notification to parent comment author
    if (parentId && parent && parent.userId !== userId) {
      ;(async () => {
        try {
          const parentUser = await db
            .select({ email: users.email, name: users.name })
            .from(users)
            .where(eq(users.id, parent.userId))
            .then((r) => r[0])

          if (!parentUser?.email) return
          // 各 targetType 对应的前端路由前缀：游戏条目页为 /:id（无 game 前缀），
          // 话题页为 /topics/:id。切勿统一拼成 `${targetType}/${targetId}`。
          const webHost = process.env.WEB_HOST || 'http://localhost:3000'
          const targetPathOf = (targetType: string, targetId: string) => {
            if (targetType === 'game') return `/${targetId}/comment`
            if (targetType === 'topic') return `/topics/${targetId}`
            return `/${targetType}/${targetId}`
          }
          const commentUrl = `${webHost}${targetPathOf(
            parent.targetType,
            parent.targetId,
          )}`
          const preview =
            content.length > 100 ? content.slice(0, 100) + '…' : content

          await emailServer.send({
            from: '紫缘社 <support@outbound.galzy.moe>',
            to: parentUser.email,
            subject: '你的评论收到了回复喵～',
            text: `你好 ${parentUser.name}，你的评论收到了新的回复喵～\n\n回复内容：${preview}\n\n查看完整对话：${commentUrl}`,
          })
        } catch (err) {
          console.error('发送回复通知邮件失败:', err)
        }
      })()
    }

    // Return the created comment with user info — fetch user via LEFT JOIN
    const [comment] = await db
      .select({
        user: sql<{ id: string; name: string; image: string } | null>`
          CASE WHEN ${users.id} IS NOT NULL
            THEN json_build_object('id', ${users.id}, 'name', ${users.name}, 'image', ${users.image})
            ELSE NULL
          END
        `.as('user'),
      })
      .from(users)
      .where(eq(users.id, userId))

    return { ...inserted, user: comment?.user ?? null }
  },

  async updateComment(
    { id }: CommentModel.params,
    { content }: CommentModel.update,
    userId: string,
    role?: string | null,
  ) {
    const isAdmin = (role ?? 'user') === 'admin'

    // 先按 id 取一行，把「不存在 / 已删除 / 不是本人 / 超过时限」区分开再写；
    // 直接 update + returning 判空无法说明到底哪条规则没过。
    const row = await db
      .select({
        id: comments.id,
        userId: comments.userId,
        status: comments.status,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .where(eq(comments.id, id))
      .then((r) => r[0])

    if (row?.status !== 'normal') {
      throw status(404, '评论不存在或已被删除')
    }

    if (!isAdmin) {
      if (row.userId !== userId) {
        throw status(403, '只能操作自己发表的评论喵～')
      }

      // driver 返回的 createdAt 不保证是 Date，统一转时间戳再比较。
      const createdAtMs = new Date(row.createdAt).getTime()
      if (Date.now() - createdAtMs > COMMENT_EDIT_WINDOW_MS) {
        throw status(403, '评论发表超过 12 小时，已无法编辑喵～')
      }
    }

    const [updated] = await db
      .update(comments)
      .set({ content, updatedAt: new Date() })
      .where(and(eq(comments.id, id), eq(comments.status, 'normal')))
      .returning({ id: comments.id })

    if (!updated) {
      throw status(404, '评论不存在或已被删除')
    }

    // 改完也要重新送审：否则「先发正常内容过审、再改成广告」就绕过了审核。
    // 入队失败只记日志，绝不影响编辑结果。
    try {
      await ModerationService.enqueueInspection({
        targetType: 'comment',
        targetId: String(row.id),
        userId: row.userId,
        content,
      })
    } catch (error) {
      console.error('[moderation] 评论编辑送审入队失败:', error)
    }

    return { success: true }
  },

  async deleteComment(
    { id }: CommentModel.params,
    userId: string,
    isAdmin: boolean,
  ) {
    const row = await db
      .select({
        id: comments.id,
        userId: comments.userId,
        status: comments.status,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .where(eq(comments.id, id))
      .then((r) => r[0])

    if (row?.status !== 'normal') {
      throw status(404, '评论不存在或已被删除')
    }

    if (!isAdmin) {
      if (row.userId !== userId) {
        throw status(403, '只能操作自己发表的评论喵～')
      }

      const createdAtMs = new Date(row.createdAt).getTime()
      if (Date.now() - createdAtMs > COMMENT_EDIT_WINDOW_MS) {
        throw status(403, '评论发表超过 12 小时，已无法删除喵～')
      }
    }

    // 并发保护：查行与写行之间评论可能已被删 / 改状态，写不到行仍按 404。
    const [updated] = await db
      .update(comments)
      .set({
        status: 'deleted',
        deletedAt: new Date(),
      })
      .where(and(eq(comments.id, id), eq(comments.status, 'normal')))
      .returning({ id: comments.id })

    if (!updated) {
      throw status(404, '评论不存在或已被删除')
    }

    return { success: true }
  },

  async togglePin({ id }: CommentModel.params) {
    const [updated] = await db
      .update(comments)
      .set({ isPinned: sql`NOT ${comments.isPinned}` })
      .where(and(eq(comments.id, id), eq(comments.status, 'normal')))
      .returning({ isPinned: comments.isPinned })

    if (!updated) {
      throw status(404, '评论不存在或已被删除')
    }

    return { isPinned: updated.isPinned }
  },

  async changeCommentStatus(
    { id }: CommentModel.params,
    { status }: CommentModel.changeStatus,
  ) {
    await db
      .update(comments)
      .set({
        status,
        ...(status === 'deleted' ? { deletedAt: new Date() } : {}),
      })
      .where(eq(comments.id, id))

    return { success: true }
  },
}
