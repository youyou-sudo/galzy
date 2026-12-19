import { auth } from '@api/modules/auth/service'
import { Elysia } from 'elysia'
import { chatErrorResponse, getChatConfig, handleChatStream } from './service'

let requestCounter = 0

function nextRequestId(): string {
  requestCounter = (requestCounter + 1) % 1_000_000
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `chat-${Date.now()}-${requestCounter}`
}

export const chat = new Elysia({ prefix: '/chat' }).post(
  '/stream',
  async ({ body, request, set }) => {
    const requestId = nextRequestId()
    // 不直接抛 auth 宏的纯文本 401：契约要求所有错误体为
    // { code, message, requestId } JSON（§4.1），所以这里手动校验会话。
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user?.id) {
      return chatErrorResponse(
        401,
        'unauthenticated',
        '请先登录后再提问',
        requestId,
      )
    }
    const cfg = getChatConfig()
    const response = await handleChatStream({
      userId: session.user.id,
      requestId,
      conversationId:
        typeof (body as { conversationId?: unknown })?.conversationId ===
        'string'
          ? String((body as { conversationId: string }).conversationId)
          : '',
      body,
      requestSignal: request.signal,
      cfg,
    })
    // 让反代/中间层不要缓冲 SSE（Elysia Response 直接返回响应头）
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      set.headers['cache-control'] = 'no-store'
    }
    return response
  },
)
