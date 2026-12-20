import { t } from 'elysia'

/**
 * `POST /chat/stream` 的请求契约（见 docs/chat-page-spec.md §4.1）。
 * 路由层手写校验以返回统一的 `{ code, message, requestId }` 错误体，
 * 这里的 TypeBox schema 作为类型与文档来源。
 */
export namespace ChatModel {
  export const chatMessage = t.Object({
    role: t.String(),
    content: t.Optional(t.String()),
    tool_calls: t.Optional(t.Array(t.Unknown())),
    tool_call_id: t.Optional(t.Union([t.String(), t.Null()])),
  })

  export const streamBody = t.Object({
    conversationId: t.String({ minLength: 1, maxLength: 64 }),
    history: t.Array(chatMessage, { minItems: 1 }),
  })

  export type chatMessage = typeof chatMessage.static
  export type streamBody = typeof streamBody.static
}

/** 后台 Chat 用量统计查询参数（docs/chat-page-spec.md §13.1.3）。 */
export namespace ChatStatsModel {
  export const seriesQuery = t.Object({
    from: t.Optional(t.String({ maxLength: 32 })),
    to: t.Optional(t.String({ maxLength: 32 })),
    splitBy: t.Optional(t.String({ maxLength: 16 })),
  })

  export const usersQuery = t.Object({
    from: t.Optional(t.String({ maxLength: 32 })),
    to: t.Optional(t.String({ maxLength: 32 })),
    sort: t.Optional(t.String({ maxLength: 32 })),
    order: t.Optional(t.String({ maxLength: 8 })),
    search: t.Optional(t.String({ maxLength: 200 })),
    limit: t.Optional(t.String({ maxLength: 8 })),
    offset: t.Optional(t.String({ maxLength: 12 })),
  })
}
