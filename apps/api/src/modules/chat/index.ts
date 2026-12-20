import { betterAuth } from '@api/modules/auth'
import { auth } from '@api/modules/auth/service'
import { Elysia } from 'elysia'
import {
  ChatAiSettingsHttpError,
  ChatAiSettingsService,
} from './ai-settings-service'
import { resolveChatConfig } from './config'
import {
  cleanTitleInput,
  conversationExists,
  countConversations,
  countGraphemes,
  createConversation,
  decodeCursor,
  deleteConversation,
  getConversationWithMessages,
  listConversations,
  persistChatTurn,
  renameConversation,
} from './conversations'
import {
  hasBetterAuthCookie,
  hashGuestIp,
  resolveBrowserId,
  shortKey,
} from './guest'
import {
  consumeGuestQuota,
  readGuestQuotaUsed,
  refundGuestQuota,
} from './guest-quota'
import { ChatModel, ChatStatsModel } from './model'
import {
  type ChatConfig,
  type ChatPrincipal,
  chatErrorResponse,
  handleChatStream,
} from './service'
import {
  ChatStatsValidationError,
  getUsageSeries,
  getUsageUsers,
} from './stats'
import { countUserDailySuccessfulUsage, recordChatUsage } from './usage'

let requestCounter = 0

function nextRequestId(): string {
  requestCounter = (requestCounter + 1) % 1_000_000
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `chat-${Date.now()}-${requestCounter}`
}

function requestIdOf(request: Request): string {
  return request.headers.get('x-request-id')?.trim() || nextRequestId()
}

/** 放开原先 64KiB 的过小请求体限制，允许长对话进入 300K token 自动上下文压缩（防滥用安全上限 32MiB）。 */
const MAX_BODY_BYTES =
  Number(process.env.CHAT_MAX_BODY_BYTES) > 0
    ? Number(process.env.CHAT_MAX_BODY_BYTES)
    : 32 * 1024 * 1024

function bodyBytes(body: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(body ?? null)).length
  } catch {
    return 0
  }
}

/** 与 views 模块同口径：优先 x-client-ip，其次 socket 地址，都没有为 "unknown"。 */
function resolveClientIp(
  request: Request,
  server:
    | { requestIP?: (req: Request) => { address: string } | null }
    | null
    | undefined,
): string {
  const headerIp = request.headers.get('x-client-ip')?.trim().slice(0, 64)
  if (headerIp) return headerIp
  try {
    if (server && typeof server.requestIP === 'function') {
      const info = server.requestIP(request)
      if (info?.address) return info.address.slice(0, 64)
    }
  } catch {
    /* 拿不到 IP */
  }
  return 'unknown'
}

type ResolvedIdentity =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; principal: Extract<ChatPrincipal, { kind: 'guest' }> }
  | { kind: 'unauthenticated' }

async function resolveIdentity(
  request: Request,
  server:
    | { requestIP?: (req: Request) => { address: string } | null }
    | null
    | undefined,
  cfg: ChatConfig,
): Promise<ResolvedIdentity> {
  const cookie = request.headers.get('cookie')
  if (hasBetterAuthCookie(cookie)) {
    try {
      const session = await auth.api.getSession({ headers: request.headers })
      if (session?.user?.id) return { kind: 'user', userId: session.user.id }
    } catch {
      /* 会话解析失败按失效处理 */
    }
    return { kind: 'unauthenticated' }
  }
  if (!cfg.guestEnabled) return { kind: 'unauthenticated' }
  const browserId = resolveBrowserId(cookie)
  let ip = resolveClientIp(request, server)
  if (ip === 'unknown') {
    console.warn(JSON.stringify({ tag: 'chat', warn: 'client_ip_missing' }))
    ip = 'unknown'
  }
  const ipHash = hashGuestIp(ip, cfg.guestHashSalt)
  return {
    kind: 'guest',
    principal: {
      kind: 'guest',
      browserId,
      ipHash,
      guestKey: shortKey(browserId),
      ipKey: shortKey(ipHash),
    },
  }
}

async function getSessionUserId(request: Request): Promise<string | null> {
  if (!hasBetterAuthCookie(request.headers.get('cookie'))) return null
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    return session?.user?.id ?? null
  } catch {
    return null
  }
}

function isJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')
  if (!contentType) return true
  return contentType.toLowerCase().includes('application/json')
}

function logRouteError(
  requestId: string,
  error: unknown,
  extra: Record<string, unknown> = {},
): void {
  console.error(
    JSON.stringify({
      tag: 'chat',
      requestId,
      error: 'internal_error',
      message: error instanceof Error ? error.message : String(error),
      ...extra,
    }),
  )
}

export const chat = new Elysia({ prefix: '/chat' })
  .use(betterAuth)
  .get('/admin/settings', async () => await ChatAiSettingsService.getView(), {
    isAdmin: true,
  })
  .put(
    '/admin/settings',
    async ({ body, request }) => {
      const requestId = requestIdOf(request)
      try {
        return await ChatAiSettingsService.updateSettings(body)
      } catch (error) {
        if (error instanceof ChatAiSettingsHttpError) {
          return chatErrorResponse(
            error.status,
            error.code,
            error.message,
            requestId,
          )
        }
        throw error
      }
    },
    { isAdmin: true, body: ChatModel.aiSettingsUpdate },
  )
  .post('/stream', async ({ body, request, server, set }) => {
    const requestId = requestIdOf(request)
    const cfg = await resolveChatConfig()

    if (!cfg.enabled || !cfg.apiBase || !cfg.apiKey) {
      return chatErrorResponse(
        503,
        'chat_disabled',
        '喵喵正在午睡中，AI 问答暂未开放喵～',
        requestId,
      )
    }

    const identity = await resolveIdentity(request, server, cfg)
    if (identity.kind === 'unauthenticated') {
      return chatErrorResponse(
        401,
        'unauthenticated',
        '请先登录再来找喵喵提问吧～',
        requestId,
      )
    }

    const contentLength = Number(request.headers.get('content-length') ?? '')
    if (
      (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) ||
      bodyBytes(body) > MAX_BODY_BYTES
    ) {
      return chatErrorResponse(
        413,
        'payload_too_large',
        '内容太长啦，喵喵一口吞不下喵～',
        requestId,
      )
    }

    const conversationId =
      typeof (body as { conversationId?: unknown })?.conversationId === 'string'
        ? String((body as { conversationId: string }).conversationId)
        : ''

    const principal: ChatPrincipal =
      identity.kind === 'user'
        ? { kind: 'user', userId: identity.userId }
        : identity.principal

    const response = await handleChatStream({
      principal,
      requestId,
      conversationId,
      body,
      requestSignal: request.signal,
      cfg,
      checkConversationOwnership:
        principal.kind === 'user'
          ? () => conversationExists(principal.userId, conversationId)
          : undefined,
      guestQuota:
        principal.kind === 'guest'
          ? {
              consume: (limit) =>
                consumeGuestQuota(principal.browserId, principal.ipHash, limit),
              refund: () =>
                refundGuestQuota(principal.browserId, principal.ipHash),
            }
          : undefined,
      countUserDailySuccess:
        principal.kind === 'user'
          ? (uid) => countUserDailySuccessfulUsage(uid)
          : undefined,
      persistTurn:
        principal.kind === 'user'
          ? (payload) =>
              persistChatTurn({
                userId: principal.userId,
                conversationId: payload.conversationId,
                requestId: payload.requestId,
                userMessage: payload.userMessage,
                appended: payload.appended,
                assistant: payload.assistant,
              })
          : undefined,
      recordUsage: recordChatUsage,
    })
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      set.headers['cache-control'] = 'no-store'
    }
    return response
  })
  .get('/quota', async ({ request, server, set }) => {
    const requestId = requestIdOf(request)
    const cfg = await resolveChatConfig()
    const identity = await resolveIdentity(request, server, cfg)
    set.headers['cache-control'] = 'no-store'
    if (identity.kind === 'unauthenticated') {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    if (identity.kind === 'user') {
      const limit = cfg.rateLimitPerDay
      if (limit <= 0) {
        return Response.json(
          { limit: 0, used: 0, remaining: null, unlimited: true },
          { headers: { 'cache-control': 'no-store' } },
        )
      }
      try {
        const used = await countUserDailySuccessfulUsage(identity.userId)
        return Response.json(
          {
            limit,
            used,
            remaining: Math.max(limit - used, 0),
            unlimited: false,
          },
          { headers: { 'cache-control': 'no-store' } },
        )
      } catch (error) {
        logRouteError(requestId, error, {
          userId: identity.userId,
          errorCode: 'user_quota_read_failed',
        })
        return Response.json(
          { limit, used: 0, remaining: limit, unlimited: false },
          { headers: { 'cache-control': 'no-store' } },
        )
      }
    }
    try {
      const used = await readGuestQuotaUsed(
        identity.principal.browserId,
        identity.principal.ipHash,
      )
      const limit = cfg.guestQuotaLimit
      return Response.json(
        { limit, used, remaining: Math.max(limit - used, 0) },
        { headers: { 'cache-control': 'no-store' } },
      )
    } catch (error) {
      logRouteError(requestId, error, {
        guestKey: identity.principal.guestKey,
        ipKey: identity.principal.ipKey,
        errorCode: 'guest_quota_unavailable',
      })
      return chatErrorResponse(
        503,
        'guest_quota_unavailable',
        '喵呜…游客通道暂时打盹了，登录后就能继续问喵喵哦～',
        requestId,
      )
    }
  })
  .get('/conversations', async ({ request, query, set }) => {
    const requestId = nextRequestId()
    const userId = await getSessionUserId(request)
    if (!userId) {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    const q = (query ?? {}) as Record<string, string | undefined>
    let limit = 20
    if (q.limit !== undefined && q.limit !== '') {
      if (!/^\d+$/.test(String(q.limit))) {
        return chatErrorResponse(400, 'bad_request', 'limit 不合法', requestId)
      }
      limit = Number(q.limit)
      if (limit < 1 || limit > 50) {
        return chatErrorResponse(
          400,
          'bad_request',
          'limit 必须在 1–50 之间',
          requestId,
        )
      }
    }
    let cursor: string | null = null
    if (q.cursor !== undefined && q.cursor !== '') {
      if (!decodeCursor(String(q.cursor))) {
        return chatErrorResponse(400, 'bad_request', 'cursor 不合法', requestId)
      }
      cursor = String(q.cursor)
    }
    try {
      const result = await listConversations(userId, limit, cursor)
      set.headers['cache-control'] = 'no-store'
      return Response.json(result)
    } catch (error) {
      logRouteError(requestId, error, { userId })
      return chatErrorResponse(
        500,
        'internal_error',
        '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
        requestId,
      )
    }
  })
  .post('/conversations', async ({ request, body, set }) => {
    const requestId = nextRequestId()
    const userId = await getSessionUserId(request)
    if (!userId) {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    if (!isJsonContentType(request)) {
      return chatErrorResponse(400, 'bad_request', '请求格式不正确', requestId)
    }
    const cfg = await resolveChatConfig()
    const raw =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const clientProvidedId =
      typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined
    let title = '新对话'
    if (raw.title !== undefined && raw.title !== null) {
      if (typeof raw.title !== 'string') {
        return chatErrorResponse(
          400,
          'bad_request',
          '标题格式不正确',
          requestId,
        )
      }
      const cleaned = cleanTitleInput(raw.title)
      if (cleaned !== '') {
        if (countGraphemes(cleaned) > 60) {
          return chatErrorResponse(
            400,
            'bad_request',
            '标题最多 60 个字',
            requestId,
          )
        }
        title = cleaned
      }
    }
    try {
      const count = await countConversations(userId)
      if (count >= cfg.maxConversationsPerUser) {
        return chatErrorResponse(
          409,
          'conversation_limit_reached',
          '会话塞满啦喵，先删掉几条旧会话再来聊吧～',
          requestId,
        )
      }
      const row = await createConversation(userId, title, clientProvidedId)
      set.headers['cache-control'] = 'no-store'
      return Response.json(row, { status: 201 })
    } catch (error) {
      logRouteError(requestId, error, { userId })
      return chatErrorResponse(
        500,
        'internal_error',
        '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
        requestId,
      )
    }
  })
  .get('/conversations/:id', async ({ request, params, query, set }) => {
    const requestId = nextRequestId()
    const userId = await getSessionUserId(request)
    if (!userId) {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    const q = (query ?? {}) as Record<string, string | undefined>
    let limit = 500
    if (q.limit !== undefined && q.limit !== '') {
      if (!/^\d+$/.test(String(q.limit))) {
        return chatErrorResponse(400, 'bad_request', 'limit 不合法', requestId)
      }
      limit = Number(q.limit)
      if (limit < 1 || limit > 1000) {
        return chatErrorResponse(
          400,
          'bad_request',
          'limit 必须在 1–1000 之间',
          requestId,
        )
      }
    }
    try {
      const result = await getConversationWithMessages(userId, params.id, limit)
      if (!result) {
        return chatErrorResponse(
          404,
          'conversation_not_found',
          '找不到这个会话了喵～',
          requestId,
        )
      }
      set.headers['cache-control'] = 'no-store'
      return Response.json(result)
    } catch (error) {
      logRouteError(requestId, error, { userId })
      return chatErrorResponse(
        500,
        'internal_error',
        '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
        requestId,
      )
    }
  })
  .patch('/conversations/:id', async ({ request, params, body }) => {
    const requestId = nextRequestId()
    const userId = await getSessionUserId(request)
    if (!userId) {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    if (!isJsonContentType(request)) {
      return chatErrorResponse(400, 'bad_request', '请求格式不正确', requestId)
    }
    const raw =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    if (typeof raw.title !== 'string') {
      return chatErrorResponse(400, 'bad_request', '缺少标题', requestId)
    }
    const cleaned = cleanTitleInput(raw.title)
    const length = countGraphemes(cleaned)
    if (length < 1 || length > 60) {
      return chatErrorResponse(
        400,
        'bad_request',
        '标题需为 1–60 个字',
        requestId,
      )
    }
    try {
      const row = await renameConversation(userId, params.id, cleaned)
      if (!row) {
        return chatErrorResponse(
          404,
          'conversation_not_found',
          '找不到这个会话了喵～',
          requestId,
        )
      }
      return Response.json(row)
    } catch (error) {
      logRouteError(requestId, error, { userId })
      return chatErrorResponse(
        500,
        'internal_error',
        '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
        requestId,
      )
    }
  })
  .delete('/conversations/:id', async ({ request, params, set }) => {
    const requestId = nextRequestId()
    const userId = await getSessionUserId(request)
    if (!userId) {
      return chatErrorResponse(401, 'unauthenticated', '请先登录', requestId)
    }
    try {
      const ok = await deleteConversation(userId, params.id)
      if (!ok) {
        return chatErrorResponse(
          404,
          'conversation_not_found',
          '找不到这个会话了喵～',
          requestId,
        )
      }
      set.headers['cache-control'] = 'no-store'
      return new Response(null, { status: 204 })
    } catch (error) {
      logRouteError(requestId, error, { userId })
      return chatErrorResponse(
        500,
        'internal_error',
        '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
        requestId,
      )
    }
  })
  .get(
    '/admin/usage/series',
    async ({ query, request }) => {
      const requestId = requestIdOf(request)
      try {
        const result = await getUsageSeries(query ?? {})
        return Response.json(result, {
          headers: { 'cache-control': 'no-store' },
        })
      } catch (error) {
        if (error instanceof ChatStatsValidationError) {
          return chatErrorResponse(400, 'bad_request', error.message, requestId)
        }
        logRouteError(requestId, error, {
          errorCode: 'chat_usage_series_failed',
        })
        return chatErrorResponse(
          500,
          'internal_error',
          '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
          requestId,
        )
      }
    },
    { isAdmin: true, query: ChatStatsModel.seriesQuery },
  )
  .get(
    '/admin/usage/users',
    async ({ query, request }) => {
      const requestId = requestIdOf(request)
      try {
        const result = await getUsageUsers(query ?? {})
        return Response.json(result, {
          headers: { 'cache-control': 'no-store' },
        })
      } catch (error) {
        if (error instanceof ChatStatsValidationError) {
          return chatErrorResponse(400, 'bad_request', error.message, requestId)
        }
        logRouteError(requestId, error, {
          errorCode: 'chat_usage_users_failed',
        })
        return chatErrorResponse(
          500,
          'internal_error',
          '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
          requestId,
        )
      }
    },
    { isAdmin: true, query: ChatStatsModel.usersQuery },
  )
