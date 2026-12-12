import { betterAuth } from '@api/modules/auth'
import { auth } from '@api/modules/auth/service'
import { CommentModel } from '@api/modules/comments/model'
import { CommentService } from '@api/modules/comments/service'
import { topicViewerOf } from '@api/modules/topics/service'
import { Elysia } from 'elysia'

export const comments = new Elysia({ prefix: '/comments' })
  .use(betterAuth)
  .get(
    '/',
    async ({ query, request }) => {
      // 无条件取会话：帖子评论要跟随帖子可见性，且评论里的邮箱只允许作者本人
      // 可见自己的（getComments 按 viewer 裁剪），非帖子目标也不能跳过取会话，
      // 否则未登录/他人身份就能拿到任何人的邮箱。未登录时 viewer 为 null，
      // 接口仍公开返回，只是所有作者对象都不带 email。
      const session = await auth.api.getSession({ headers: request.headers })
      return await CommentService.getComments(query, topicViewerOf(session))
    },
    {
      query: CommentModel.List,
    },
  )
  // 首页「最新评论」：全站聚合流（根评论 + 各层回复），不按目标过滤。
  // 该模块只有 GET `/` 与 GET `/admin` 两个字面量路由，没有 GET `/:id`，
  // 所以 `/latest` 不会被参数路由吃掉。
  .get(
    '/latest',
    async ({ query, request }) => {
      // 聚合流里混着帖子评论，可见性要跟随帖子：不按 targetType 短路，
      // 一律取会话交给 service 做批量过滤（未登录时 viewer 为 null，
      // 只能看到已发布帖子下的评论）。
      const session = await auth.api.getSession({ headers: request.headers })
      return await CommentService.getLatestComments(
        query,
        topicViewerOf(session),
      )
    },
    {
      query: CommentModel.Latest,
    },
  )
  .get(
    '/admin',
    async ({ query }) => {
      return await CommentService.getCommentsForAdmin(query)
    },
    {
      isAdmin: true,
      query: CommentModel.List,
    },
  )
  .post(
    '/',
    async ({ body, user }) => {
      return await CommentService.createComment(body, user.id)
    },
    {
      auth: true,
      body: CommentModel.Create,
    },
  )
  .put(
    '/:id',
    async ({ params, body, user }) => {
      return await CommentService.updateComment(
        params,
        body,
        user.id,
        user.role,
      )
    },
    {
      auth: true,
      params: CommentModel.Params,
      body: CommentModel.Update,
    },
  )
  .delete(
    '/:id',
    async ({ params, user }) => {
      return await CommentService.deleteComment(
        params,
        user.id,
        user.role === 'admin',
      )
    },
    {
      auth: true,
      params: CommentModel.Params,
    },
  )
  .patch(
    '/:id/pin',
    async ({ params }) => {
      return await CommentService.togglePin(params)
    },
    {
      isAdmin: true,
      params: CommentModel.Params,
    },
  )
  .patch(
    '/:id/status',
    async ({ params, body }) => {
      return await CommentService.changeCommentStatus(params, body)
    },
    {
      isAdmin: true,
      params: CommentModel.Params,
      body: CommentModel.ChangeStatus,
    },
  )
