import { buildCoverUrl } from '../../libs/image-url'
import {
  acquireLockKv,
  acquireLockKvStrict,
  incrKv,
  isRedisEnabled,
  releaseLockKv,
} from '../../libs/redis/kv'
import { DEFAULT_CHAT_MODEL, normalizeApiKey } from './ai-settings'
import {
  compressContextIfNeeded,
  DEFAULT_CONTEXT_COMPRESS_TOKENS,
  estimateMessagesTokens,
  resolveCompletionsEndpoint,
  type SummarizerFn,
  summarizeWithLlm,
} from './context'
import {
  checkGuestIpRateLimit,
  fullKey,
  GuestQuotaUnavailableError,
} from './guest'
import {
  buildChatSystemPrompt,
  CHAT_AGENT_TOOLS,
  type ChatToolStep,
  type IncomingToolCall,
  type ToolExecutionOutcome,
} from './tool-defs'
import {
  type ChatUsageFinishReason,
  type ChatUsageRecord,
  secondsUntilNextShanghaiMidnight,
} from './usage'

export type ChatSourceItem = {
  id: string
  titles_obj: Array<{ lang?: string | null; title?: string | null }>
  olang: string | null
  coverUrl: string | null
  rating: number | null
  releasedFirst: string | null
  updatedAt?: string | null
  url: string
}

export type ChatTagRankingItem = {
  rank: number
  id: string
  name: string
  views: number
}

export type ChatTagRankingWidget = {
  kind: 'tag_ranking'
  title: string
  period: 'week' | 'month' | 'all'
  periodLabel: string
  items: ChatTagRankingItem[]
}

export type ChatDownloadFileItem = {
  hash: string
  name: string
  path: string
  size: number
  sizeText: string
  relativePath?: string
}

export type ChatDownloadGameGroup = {
  gameId: string
  title: string
  url: string
  coverUrl?: string | null
  files: ChatDownloadFileItem[]
}

export type ChatDownloadWidget = {
  kind: 'game_downloads'
  title: string
  games: ChatDownloadGameGroup[]
}

export type ChatWidget = ChatTagRankingWidget | ChatDownloadWidget

export type ChatMessage = {
  role: 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: unknown[]
  tool_call_id?: string | null
}

export type ChatEvent =
  | {
      type: 'status'
      stage: 'searching' | 'compressing'
      query?: string
      index?: string
      label?: string
      stepId?: string
    }
  | {
      type: 'sources'
      callId: string
      query?: string
      items: ChatSourceItem[]
    }
  | {
      type: 'widget'
      widget: ChatWidget
    }
  | { type: 'delta'; text: string }
  | {
      type: 'done'
      reason: 'stop' | 'length'
      nextHistory: Array<Record<string, unknown>>
      steps?: ChatToolStep[]
      usage?: { promptTokens: number; completionTokens: number }
      elapsedMs: number
      compressed?: boolean
      guestQuota?: { limit: number; used: number; remaining: number }
    }
  | {
      type: 'error'
      code: string
      message: string
      retryable: boolean
      requestId?: string
    }

export type ChatConfig = {
  enabled: boolean
  /** OpenAI 兼容对话接口基址（与 Meilisearch Embedders 独立） */
  apiBase: string
  /** OpenAI 兼容对话接口密钥 */
  apiKey: string
  /** 检索用 Meilisearch 地址与索引名 */
  host: string
  chatKey: string
  indexName: string
  workspace: string
  model: string
  /** 后台自定义系统提示词（为空时使用内置默认提示词） */
  systemPrompt: string
  /** 后台维护的站点资料与补充知识（如解压码、下载说明等） */
  siteKnowledge: string
  temperature: number
  maxTokens: number
  /** 达到该 token 阈值（默认 300,000）时自动压缩较早上下文 */
  contextCompressThresholdTokens: number
  firstByteTimeoutMs: number
  idleTimeoutMs: number
  totalTimeoutMs: number
  maxRetries: number
  retryBaseMs: number
  rateLimitPerMin: number
  rateLimitPerDay: number
  sourceLimit: number
  maxToolRounds: number
  guestEnabled: boolean
  guestQuotaLimit: number
  guestIpDailyLimit: number
  guestIpPerMin: number
  guestHashSalt: string
  maxConversationsPerUser: number
}

export type ChatConfigOverrides = {
  enabled?: boolean
  apiBase?: string
  apiKey?: string
  chatModel?: string
  systemPrompt?: string
  siteKnowledge?: string
}

const numEnv = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function getChatConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: ChatConfigOverrides | null = null,
): ChatConfig {
  const apiBase = (
    (overrides?.apiBase ?? '').trim() ||
    (env.CHAT_API_BASE ?? '').trim() ||
    (env.NEWAPI_BASE_URL ?? '').trim()
  ).replace(/\/+$/, '')

  const apiKey =
    normalizeApiKey(overrides?.apiKey) ||
    normalizeApiKey(env.CHAT_API_KEY) ||
    normalizeApiKey(env.NEWAPI_API_KEY)

  return {
    enabled: overrides?.enabled ?? env.CHAT_ENABLED === 'true',
    apiBase,
    apiKey,
    host: (env.MEILISEARCH_HOST ?? 'http://localhost:7700').replace(/\/+$/, ''),
    chatKey: env.MEILISEARCH_CHAT_KEY || env.MEILISEARCH_MASTER || '',
    indexName: env.MEILISEARCH_INDEXNAME || 'galzy_games',
    workspace: env.CHAT_WORKSPACE || 'galzy',
    model:
      (overrides?.chatModel ?? '').trim() ||
      env.CHAT_MODEL ||
      env.NEWAPI_CHAT_MODEL ||
      DEFAULT_CHAT_MODEL,
    systemPrompt: (overrides?.systemPrompt ?? '').trim(),
    siteKnowledge: (overrides?.siteKnowledge ?? '').trim(),
    temperature: numEnv(env.CHAT_TEMPERATURE, 0.2),
    maxTokens: numEnv(env.CHAT_MAX_TOKENS, 4096),
    contextCompressThresholdTokens: Math.max(
      1_000,
      numEnv(env.CHAT_CONTEXT_COMPRESS_TOKENS, DEFAULT_CONTEXT_COMPRESS_TOKENS),
    ),
    firstByteTimeoutMs: Math.max(
      500,
      numEnv(env.CHAT_FIRST_BYTE_TIMEOUT_MS, 25_000),
    ),
    idleTimeoutMs: Math.max(500, numEnv(env.CHAT_IDLE_TIMEOUT_MS, 45_000)),
    totalTimeoutMs: Math.max(1000, numEnv(env.CHAT_TOTAL_TIMEOUT_MS, 120_000)),
    maxRetries: Math.max(0, numEnv(env.CHAT_MAX_RETRIES, 1)),
    retryBaseMs: Math.max(0, numEnv(env.CHAT_RETRY_BASE_MS, 1000)),
    rateLimitPerMin: Math.max(1, numEnv(env.CHAT_RATE_LIMIT_PER_MIN, 50)),
    rateLimitPerDay: Math.max(0, numEnv(env.CHAT_RATE_LIMIT_PER_DAY, 150)),
    sourceLimit: Math.max(1, numEnv(env.CHAT_SOURCE_LIMIT, 24)),
    maxToolRounds: Math.max(1, numEnv(env.CHAT_MAX_TOOL_ROUNDS, 3)),
    guestEnabled: env.CHAT_GUEST_ENABLED !== 'false',
    guestQuotaLimit: Math.max(1, numEnv(env.CHAT_GUEST_QUOTA_LIMIT, 20)),
    guestIpDailyLimit: Math.max(1, numEnv(env.CHAT_GUEST_IP_DAILY_LIMIT, 60)),
    guestIpPerMin: Math.max(1, numEnv(env.CHAT_GUEST_IP_PER_MIN, 50)),
    guestHashSalt: env.CHAT_GUEST_HASH_SALT || env.BETTER_AUTH_SECRET || '',
    maxConversationsPerUser: Math.max(
      1,
      numEnv(env.CHAT_MAX_CONVERSATIONS_PER_USER, 200),
    ),
  }
}

const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

/** 只保留协议允许的消息字段；`system` 与未知 role 一律剥离。 */
export function cleanMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const role = m.role
  if (role !== 'user' && role !== 'assistant' && role !== 'tool') return null
  const msg: ChatMessage = {
    role,
    content: typeof m.content === 'string' ? m.content : '',
  }
  if (Array.isArray(m.tool_calls)) msg.tool_calls = m.tool_calls
  if (typeof m.tool_call_id === 'string' || m.tool_call_id === null) {
    msg.tool_call_id = m.tool_call_id
  }
  return msg
}

/** 清理前导孤立非 user 消息，不再对字符数或条数做硬性截断（统一走 300K 自动压缩）。 */
export function normalizeHistory(input: ChatMessage[]): ChatMessage[] {
  let messages = input.map((m) => ({
    ...m,
    content: m.content ?? '',
  }))
  while (messages.length > 0 && messages[0].role !== 'user') {
    messages = messages.slice(1)
  }
  return messages
}

export type ParsedChatRequest =
  | {
      ok: true
      conversationId: string
      history: ChatMessage[]
    }
  | { ok: false; code: 'bad_request'; message: string }

/** 校验并归一化 `POST /chat/stream` 请求体（放开硬性字节与条数限制，交由 300K 自动压缩处理）。 */
export function parseChatRequest(raw: unknown): ParsedChatRequest {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'bad_request', message: '请求格式不正确' }
  }
  const body = raw as Record<string, unknown>
  const conversationId = body.conversationId
  if (
    typeof conversationId !== 'string' ||
    !CONVERSATION_ID_RE.test(conversationId)
  ) {
    return { ok: false, code: 'bad_request', message: '缺少有效的会话标识' }
  }
  const rawHistory = body.history
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return { ok: false, code: 'bad_request', message: '缺少对话内容' }
  }
  const last = rawHistory[rawHistory.length - 1] as Record<string, unknown>
  if (!last || typeof last !== 'object' || last.role !== 'user') {
    return {
      ok: false,
      code: 'bad_request',
      message: '最后一条消息必须是用户提问',
    }
  }
  const lastContent =
    typeof last.content === 'string' ? last.content.trim() : ''
  if (!lastContent) {
    return { ok: false, code: 'bad_request', message: '提问内容不能为空' }
  }

  const cleaned: ChatMessage[] = []
  for (const item of rawHistory) {
    const msg = cleanMessage(item)
    if (msg) cleaned.push(msg)
  }
  const history = normalizeHistory(cleaned)
  if (history.length === 0 || history[history.length - 1].role !== 'user') {
    return {
      ok: false,
      code: 'bad_request',
      message: '最后一条消息必须是用户提问',
    }
  }

  return { ok: true, conversationId, history }
}

/** 上下文意外超限时把历史减半兜底。 */
export function halveHistory(history: ChatMessage[]): ChatMessage[] {
  const userIndexes = history
    .map((m, index) => (m.role === 'user' ? index : -1))
    .filter((index) => index >= 0)
  if (userIndexes.length <= 1) return history
  const keepFrom = userIndexes[Math.floor(userIndexes.length / 2)]
  return history.slice(keepFrom)
}

/** 将检索文档归一化为游戏来源卡片。 */
export function normalizeSourceItem(raw: unknown): ChatSourceItem | null {
  if (!raw || typeof raw !== 'object') return null
  const doc = raw as Record<string, unknown>
  const id = doc.id == null ? '' : String(doc.id)
  if (!id) return null

  const images =
    doc.images && typeof doc.images === 'object'
      ? (doc.images as Record<string, unknown>)
      : null
  let coverUrl: string | null = null
  const rawCover = images?.imageUrl ?? images?.imageurl ?? images?.url
  if (typeof rawCover === 'string' && rawCover) {
    coverUrl = rawCover
  } else if (images?.id) {
    coverUrl = buildCoverUrl(
      String(images.id),
      typeof images.width === 'number' ? images.width : null,
      typeof images.height === 'number' ? images.height : null,
    )
  }

  const titlesObjRaw = Array.isArray(doc.titles_obj) ? doc.titles_obj : []
  const titles_obj = titlesObjRaw
    .filter(
      (item): item is Record<string, unknown> =>
        !!item && typeof item === 'object',
    )
    .map((item) => {
      const out: { lang?: string | null; title?: string | null } = {}
      if (typeof item.lang === 'string' || item.lang === null)
        out.lang = item.lang as string | null
      if (typeof item.title === 'string' || item.title === null)
        out.title = item.title as string | null
      return out
    })

  return {
    id,
    titles_obj,
    olang: typeof doc.olang === 'string' ? doc.olang : null,
    coverUrl,
    rating: typeof doc.rating === 'number' ? doc.rating : null,
    releasedFirst:
      typeof doc.released_first === 'string' && doc.released_first
        ? doc.released_first
        : typeof doc.releasedFirst === 'string' && doc.releasedFirst
          ? doc.releasedFirst
          : null,
    url: `/${id}`,
  }
}

export function normalizeSourcesPayload(
  args: Record<string, unknown>,
): ChatSourceItem[] {
  const rawList = Array.isArray(args.documents)
    ? args.documents
    : Array.isArray(args.sources)
      ? args.sources
      : []
  const out: ChatSourceItem[] = []
  for (const doc of rawList) {
    if (doc && typeof doc === 'object') {
      const d = doc as Record<string, unknown>
      if (
        !Array.isArray(d.titles_obj) &&
        d.rating == null &&
        d.images == null &&
        (typeof d.name === 'string' || typeof d.zh_name === 'string')
      ) {
        continue
      }
    }
    const item = normalizeSourceItem(doc)
    if (item) out.push(item)
  }
  return out
}

/** 跨多个检索结果按 id 去重（默认最多保留 30 条，覆盖会社全作品轮播）。 */
export class SourceCollector {
  private seen = new Set<string>()
  private total = 0
  readonly collected: ChatSourceItem[] = []
  constructor(
    private readonly perEventLimit = 24,
    private readonly totalLimit = 30,
  ) {}

  take(items: ChatSourceItem[]): { items: ChatSourceItem[]; dropped: number } {
    const out: ChatSourceItem[] = []
    let dropped = 0
    for (const item of items) {
      if (this.seen.has(item.id)) {
        dropped++
        continue
      }
      if (out.length >= this.perEventLimit || this.total >= this.totalLimit) {
        dropped++
        continue
      }
      this.seen.add(item.id)
      this.total++
      out.push(item)
      this.collected.push(item)
    }
    return { items: out, dropped }
  }
}

export type PreStreamError = {
  httpStatus: number
  code: string
  message: string
  retryable: boolean
  retryAfter?: number
  contextTooLong?: boolean
  logError?: boolean
}

export function mapUpstreamHttpError(
  status: number,
  bodyText: string,
): PreStreamError {
  if (status === 429) {
    return {
      httpStatus: 429,
      code: 'rate_limited',
      message: '现在来 rua 喵喵的人太多啦，稍等一下再试喵～',
      retryable: true,
      retryAfter: 5,
    }
  }
  if (status === 401 || status === 403 || status === 404) {
    return {
      httpStatus: 503,
      code: 'chat_disabled',
      message: '喵喵正在午睡中，AI 问答暂未开放喵～',
      retryable: false,
    }
  }
  if (status === 400 || status === 413) {
    if (
      /context|too long|maximum.*token|token.*limit|exceed|length/i.test(
        bodyText,
      )
    ) {
      return {
        httpStatus: 400,
        code: 'context_too_long',
        message: '这轮聊得太长啦，再试一次喵喵帮你整理压缩一下喵～',
        retryable: true,
        contextTooLong: true,
      }
    }
    return {
      httpStatus: 502,
      code: 'upstream_unavailable',
      message: '喵呜…AI 大脑暂时掉线了，先用普通搜索找找看吧喵～',
      retryable: true,
    }
  }
  if (status === 501) {
    return {
      httpStatus: 500,
      code: 'internal_error',
      message: '呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～',
      retryable: false,
      logError: true,
    }
  }
  return {
    httpStatus: 502,
    code: 'upstream_unavailable',
    message: 'AI 服务暂时不可用，可以先用普通搜索',
    retryable: status >= 500,
    ...(status >= 500 ? { retryAfter: 2 } : {}),
  }
}

export function mapUpstreamEventError(
  payload: Record<string, unknown>,
): PreStreamError {
  const err = (payload.error ?? {}) as Record<string, unknown>
  const text = `${err.type ?? ''} ${err.code ?? ''} ${err.message ?? ''}`
  if (/rate.?limit|429/i.test(text)) {
    return {
      httpStatus: 429,
      code: 'rate_limited',
      message: '现在来 rua 喵喵的人太多啦，稍等一下再试喵～',
      retryable: true,
      retryAfter: 5,
    }
  }
  if (/auth|unauthor|not.?found|401|404/i.test(text)) {
    return {
      httpStatus: 503,
      code: 'chat_disabled',
      message: '喵喵正在午睡中，AI 问答暂未开放喵～',
      retryable: false,
    }
  }
  if (/context|too long|maximum.*token/i.test(text)) {
    return {
      httpStatus: 400,
      code: 'context_too_long',
      message: '这轮聊得太长啦，再试一次喵喵帮你整理压缩一下喵～',
      retryable: true,
      contextTooLong: true,
    }
  }
  if (/timeout|timed out/i.test(text)) {
    return {
      httpStatus: 504,
      code: 'upstream_timeout',
      message: '呜呜，喵喵想太久超时了，再点一次重试吧喵～',
      retryable: true,
    }
  }
  return {
    httpStatus: 502,
    code: 'upstream_unavailable',
    message: 'AI 服务暂时不可用，可以先用普通搜索',
    retryable: true,
  }
}

export function chatErrorResponse(
  status: number,
  code: string,
  message: string,
  requestId: string,
  extraHeaders: Record<string, string> = {},
  extraBody: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({ code, message, requestId, ...extraBody }),
    {
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...extraHeaders,
      },
    },
  )
}

export function buildSseHeaders(): Record<string, string> {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  }
}

export async function checkRateLimit(
  userId: string,
  cfg: Pick<ChatConfig, 'rateLimitPerMin'>,
  now: number = Date.now(),
): Promise<number | null> {
  if (!isRedisEnabled) return null
  const minute = Math.floor(now / 60_000)
  const minKey = `chat:rl:min:${userId}:${minute}`
  const minCount = await incrKv(minKey, 60)
  if (minCount > cfg.rateLimitPerMin) {
    const elapsedSec = Math.floor((now % 60_000) / 1000)
    return Math.max(1, 60 - elapsedSec)
  }
  return null
}

export async function acquireChatLock(
  userId: string,
  requestId: string,
): Promise<boolean> {
  return acquireLockKv(`chat:inflight:${userId}`, requestId, 120_000)
}

export async function releaseChatLock(
  userId: string,
  requestId: string,
): Promise<void> {
  await releaseLockKv(`chat:inflight:${userId}`, requestId)
}

export function logChat(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ tag: 'chat', ...entry }))
}

/** 读取上游 SSE 的按行读取器，每次 read 带超时（超时抛 TimeoutError）。 */
export class SseLineReader {
  private buffer = ''
  private readonly decoder = new TextDecoder()
  private eof = false

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  async readLine(timeoutMs: number): Promise<string | null> {
    while (true) {
      const nl = this.buffer.indexOf('\n')
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl).replace(/\r$/, '')
        this.buffer = this.buffer.slice(nl + 1)
        return line
      }
      if (this.eof) {
        if (this.buffer.length > 0) {
          const line = this.buffer.replace(/\r$/, '')
          this.buffer = ''
          return line
        }
        return null
      }
      const chunk = await readWithTimeout(this.reader, timeoutMs)
      if (chunk.done) {
        this.eof = true
        this.buffer += this.decoder.decode()
      } else {
        this.buffer += this.decoder.decode(chunk.value, { stream: true })
      }
    }
  }

  async cancel(): Promise<void> {
    try {
      await this.reader.cancel()
    } catch {
      /* ignore */
    }
  }
}

function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
): Promise<{ done: boolean; value?: Uint8Array }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise((resolve, reject) => {
    timer = setTimeout(
      () => {
        reject(new DOMException('Timeout', 'TimeoutError'))
      },
      Math.max(1, timeoutMs),
    )
    reader.read().then(
      (result) => {
        if (timer) clearTimeout(timer)
        resolve(result)
      },
      (error) => {
        if (timer) clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export function buildUpstreamPayload(
  messages: Array<Record<string, unknown>>,
  cfg: Pick<ChatConfig, 'model' | 'temperature' | 'maxTokens'> &
    Partial<Pick<ChatConfig, 'systemPrompt' | 'siteKnowledge'>>,
  includeTools = true,
) {
  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: true,
    stream_options: { include_usage: true },
    temperature: cfg.temperature,
    messages: [
      {
        role: 'system',
        content: buildChatSystemPrompt({
          systemPrompt: cfg.systemPrompt,
          siteKnowledge: cfg.siteKnowledge,
        }),
      },
      ...messages,
    ],
  }
  if (includeTools) {
    body.tools = CHAT_AGENT_TOOLS
    body.tool_choice = 'auto'
    body.parallel_tool_calls = true
  }
  if (cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens
  return body
}

export type FetchUpstreamResult =
  | {
      kind: 'response'
      reader: SseLineReader
      firstDataLine: string
      abort: () => void
    }
  | { kind: 'error'; error: PreStreamError }
  | { kind: 'aborted' }

export async function fetchLlmStreamFirstLine(options: {
  cfg: ChatConfig
  messages: Array<Record<string, unknown>>
  includeTools?: boolean
  requestSignal?: AbortSignal
}): Promise<FetchUpstreamResult> {
  const { cfg, messages, includeTools = true, requestSignal } = options
  const controller = new AbortController()
  const abort = () => controller.abort()
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, controller.signal])
    : controller.signal
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, cfg.firstByteTimeoutMs)

  const endpoint = resolveCompletionsEndpoint(cfg.apiBase)

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${cfg.apiKey}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(buildUpstreamPayload(messages, cfg, includeTools)),
      signal,
    })
    if (!res.ok) {
      clearTimeout(timer)
      const text = await res.text().catch(() => '')
      const mapped = mapUpstreamHttpError(res.status, text)
      const retryAfterHeader = res.headers.get('retry-after')
      if (retryAfterHeader && /^\d+$/.test(retryAfterHeader)) {
        mapped.retryAfter = Number(retryAfterHeader)
      }
      return { kind: 'error', error: mapped }
    }
    if (!res.body) {
      clearTimeout(timer)
      return {
        kind: 'error',
        error: {
          httpStatus: 502,
          code: 'upstream_unavailable',
          message: '喵呜…AI 大脑暂时掉线了，先用普通搜索找找看吧喵～',
          retryable: true,
        },
      }
    }

    const lineReader = new SseLineReader(res.body.getReader())
    const deadline = Date.now() + cfg.firstByteTimeoutMs
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new DOMException('Timeout', 'TimeoutError')
      }
      const line = await lineReader.readLine(remaining)
      if (line === null) {
        clearTimeout(timer)
        await lineReader.cancel()
        return {
          kind: 'error',
          error: {
            httpStatus: 502,
            code: 'upstream_unavailable',
            message: '喵呜…AI 大脑暂时掉线了，先用普通搜索找找看吧喵～',
            retryable: true,
          },
        }
      }
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data !== '[DONE]') {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>
          if (parsed?.type === 'error' || parsed?.error) {
            clearTimeout(timer)
            const mapped = mapUpstreamEventError(parsed)
            await lineReader.cancel()
            controller.abort()
            return { kind: 'error', error: mapped }
          }
        } catch {
          /* ignore malformed chunk */
        }
      }
      clearTimeout(timer)
      return {
        kind: 'response',
        reader: lineReader,
        firstDataLine: data,
        abort,
      }
    }
  } catch (error) {
    clearTimeout(timer)
    if (requestSignal?.aborted) {
      return { kind: 'aborted' }
    }
    const isTimeout =
      timedOut ||
      (error instanceof DOMException && error.name === 'TimeoutError')
    return {
      kind: 'error',
      error: {
        httpStatus: isTimeout ? 504 : 502,
        code: isTimeout ? 'upstream_timeout' : 'upstream_unavailable',
        message: isTimeout
          ? '回答超时了，请重试'
          : 'AI 服务暂时不可用，可以先用普通搜索',
        retryable: true,
      },
    }
  }
}

type ConsumedLlmRound = {
  content: string
  toolCalls: IncomingToolCall[]
  finishReason: 'stop' | 'length' | 'tool_calls'
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  upstreamError?: PreStreamError
}

/** 消费一轮 OpenAI 兼容 SSE 流：实时向外推 delta，同时聚合同一轮的全部并行 tool_calls。 */
async function consumeLlmStreamRound(options: {
  upstream: Extract<FetchUpstreamResult, { kind: 'response' }>
  cfg: ChatConfig
  startedAt: number
  requestSignal?: AbortSignal
  onDelta: (text: string) => void
}): Promise<ConsumedLlmRound> {
  const { upstream, cfg, startedAt, requestSignal, onDelta } = options
  let content = ''
  let finishReason: 'stop' | 'length' | 'tool_calls' = 'stop'
  let promptTokens: number | undefined
  let completionTokens: number | undefined
  let totalTokens: number | undefined
  let upstreamError: PreStreamError | undefined
  const slots = new Map<number, { id: string; name: string; args: string }>()
  let done = false

  const processData = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed === '[DONE]') {
      if (trimmed === '[DONE]') done = true
      return
    }
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return
    }
    if (!payload || typeof payload !== 'object') return
    if (payload.type === 'error' || payload.error) {
      upstreamError = mapUpstreamEventError(payload)
      done = true
      return
    }

    const usage = payload.usage as Record<string, unknown> | null | undefined
    if (usage && typeof usage === 'object') {
      const p = Number(usage.prompt_tokens ?? usage.promptTokens)
      const c = Number(usage.completion_tokens ?? usage.completionTokens)
      const t = Number(usage.total_tokens ?? usage.totalTokens)
      if (Number.isFinite(p)) promptTokens = p
      if (Number.isFinite(c)) completionTokens = c
      if (Number.isFinite(t)) totalTokens = t
    }

    const choices = Array.isArray(payload.choices) ? payload.choices : []
    const choice = choices[0] as Record<string, unknown> | undefined
    if (!choice) return

    const delta = (choice.delta ?? {}) as Record<string, unknown>
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content
      onDelta(delta.content)
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const rawCall of delta.tool_calls) {
        if (!rawCall || typeof rawCall !== 'object') continue
        const c = rawCall as Record<string, unknown>
        const index = typeof c.index === 'number' ? c.index : slots.size
        const id = typeof c.id === 'string' ? c.id : ''
        const fn = (c.function ?? {}) as Record<string, unknown>
        const name = typeof fn.name === 'string' ? fn.name : ''
        const argsPart = typeof fn.arguments === 'string' ? fn.arguments : ''

        let slot = slots.get(index)
        if (!slot || (id && slot.id && slot.id !== id)) {
          const nextKey =
            slot && id && slot.id !== id ? slots.size + 100 : index
          slot = { id, name, args: '' }
          slots.set(nextKey, slot)
        }
        if (id) slot.id = id
        if (name) slot.name = name
        if (argsPart) slot.args += argsPart
      }
    }

    const fr = choice.finish_reason
    if (typeof fr === 'string' && fr) {
      if (fr === 'length') finishReason = 'length'
      else if (fr === 'tool_calls') finishReason = 'tool_calls'
      else finishReason = 'stop'
    }
  }

  processData(upstream.firstDataLine)

  while (!done) {
    if (requestSignal?.aborted) break
    const remainingTotal = Math.max(
      1,
      cfg.totalTimeoutMs - (Date.now() - startedAt),
    )
    const timeoutMs = Math.min(cfg.idleTimeoutMs, remainingTotal)
    const line = await upstream.reader.readLine(timeoutMs)
    if (line === null) break
    if (!line.startsWith('data:')) continue
    processData(line.slice(5))
  }

  await upstream.reader.cancel().catch(() => {})

  const toolCalls: IncomingToolCall[] = [...slots.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, s]) => ({
      id: s.id || `call_${idx}_${Date.now()}`,
      name: s.name,
      arguments: s.args,
    }))
    .filter((s) => s.name.length > 0)

  if (toolCalls.length > 0) finishReason = 'tool_calls'

  return {
    content,
    toolCalls,
    finishReason,
    promptTokens,
    completionTokens,
    totalTokens,
    upstreamError,
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

export type ChatPrincipal =
  | { kind: 'user'; userId: string }
  | {
      kind: 'guest'
      browserId: string
      ipHash: string
      guestKey: string
      ipKey: string
    }

export type GuestQuotaPort = {
  consume: (limit: number) => Promise<number | null>
  refund: () => Promise<void>
}

export type PersistedAppendedMessage = {
  role: string
  content: string
  tool_calls?: unknown
  tool_call_id?: string | null
}

export type PersistTurnPayload = {
  conversationId: string
  requestId: string
  userMessage: string
  appended: PersistedAppendedMessage[]
  assistant: {
    content: string
    model: string
    finishReason: 'stop' | 'length' | 'aborted'
    usage: { promptTokens: number; completionTokens: number } | null
    sources: ChatSourceItem[] | null
    steps?: ChatToolStep[] | null
    tagRanking?: ChatTagRankingWidget | null
    downloads?: ChatDownloadWidget | null
  } | null
}

export type StreamRequestContext = {
  principal: ChatPrincipal
  requestId: string
  conversationId: string
  body: unknown
  requestSignal?: AbortSignal
  cfg: ChatConfig
  checkConversationOwnership?: () => Promise<boolean>
  guestQuota?: GuestQuotaPort
  /** 登录用户今日已成功请求次数查询（仅在配置了 rateLimitPerDay > 0 时校验）。 */
  countUserDailySuccess?: (userId: string) => Promise<number>
  persistTurn?: (payload: PersistTurnPayload) => Promise<void>
  recordUsage?: (payload: ChatUsageRecord) => Promise<void>
  /** 可选：单测注入自定义工具执行器与摘要器 */
  executeTools?: (
    calls: IncomingToolCall[],
    onStepStart: (step: ChatToolStep) => void,
  ) => Promise<ToolExecutionOutcome[]>
  summarizer?: SummarizerFn
}

async function recordUsageSafely(
  ctx: StreamRequestContext,
  requestId: string,
  payload: ChatUsageRecord,
): Promise<void> {
  if (!ctx.recordUsage) return
  try {
    await ctx.recordUsage(payload)
  } catch (error) {
    console.error(
      JSON.stringify({
        tag: 'chat',
        requestId,
        error: 'chat_usage_write_failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

function usageIdentityOf(
  principal: ChatPrincipal,
  conversationId: string,
): Pick<ChatUsageRecord, 'userId' | 'guestKeyHash' | 'conversationId'> {
  if (principal.kind === 'user') {
    return {
      userId: principal.userId,
      guestKeyHash: null,
      conversationId,
    }
  }
  return {
    userId: null,
    guestKeyHash: fullKey(principal.browserId),
    conversationId: null,
  }
}

function encodeEvent(event: ChatEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
}

function lastUserContent(history: ChatMessage[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') return history[i].content
  }
  return ''
}

export async function handleChatStream(
  ctx: StreamRequestContext,
): Promise<Response> {
  const { cfg, principal, requestId, conversationId } = ctx
  const startedAt = Date.now()
  const isGuest = principal.kind === 'guest'
  const userId = principal.kind === 'user' ? principal.userId : undefined

  if (!cfg.enabled || !cfg.apiBase || !cfg.apiKey) {
    return chatErrorResponse(
      503,
      'chat_disabled',
      '喵喵正在午睡中，AI 问答暂未开放喵～',
      requestId,
    )
  }

  const parsed = parseChatRequest(ctx.body)
  if (!parsed.ok) {
    return chatErrorResponse(400, parsed.code, parsed.message, requestId)
  }

  // 登录用户会话归属校验
  if (principal.kind === 'user' && ctx.checkConversationOwnership) {
    let owned = false
    try {
      owned = await ctx.checkConversationOwnership()
    } catch (error) {
      console.error(
        JSON.stringify({
          tag: 'chat',
          requestId,
          error: 'conversation_check_failed',
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      return chatErrorResponse(
        500,
        'internal_error',
        '出了点问题，请稍后再试',
        requestId,
      )
    }
    if (!owned) {
      return chatErrorResponse(
        404,
        'conversation_not_found',
        '会话不存在',
        requestId,
      )
    }
  }

  // 限流与配额
  if (principal.kind === 'user') {
    const retryAfter = await checkRateLimit(principal.userId, cfg)
    if (retryAfter !== null) {
      return chatErrorResponse(
        429,
        'user_rate_limited',
        `问得太快啦喵～，喵喵喘不过气了，请 ${retryAfter} 秒后再试喵～`,
        requestId,
        { 'retry-after': String(retryAfter) },
      )
    }
    if (cfg.rateLimitPerDay > 0 && ctx.countUserDailySuccess) {
      let dailyUsed = 0
      try {
        dailyUsed = await ctx.countUserDailySuccess(principal.userId)
      } catch (error) {
        console.error(
          JSON.stringify({
            tag: 'chat',
            requestId,
            userId: principal.userId,
            warn: 'user_daily_quota_check_failed',
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      }
      if (dailyUsed >= cfg.rateLimitPerDay) {
        const retryAfterDay = secondsUntilNextShanghaiMidnight()
        return chatErrorResponse(
          429,
          'user_daily_limit_reached',
          `唔…喵～，今天的次数已经榨不出来了喵～（已达每日 ${cfg.rateLimitPerDay} 次上限，明天再来找喵喵吧）`,
          requestId,
          { 'retry-after': String(retryAfterDay) },
          { limit: cfg.rateLimitPerDay, used: dailyUsed },
        )
      }
    }
  } else {
    try {
      const rate = await checkGuestIpRateLimit(principal.ipHash, cfg)
      if (!rate.allowed) {
        return chatErrorResponse(
          429,
          'guest_ip_rate_limited',
          '唔…喵～，今天问得太频繁，喵喵快榨干啦，登录后再来继续吧～',
          requestId,
          { 'retry-after': String(rate.retryAfter) },
        )
      }
    } catch (error) {
      const unavailable = error instanceof GuestQuotaUnavailableError
      console.error(
        JSON.stringify({
          tag: 'chat',
          requestId,
          guestKey: principal.guestKey,
          ipKey: principal.ipKey,
          error: unavailable
            ? 'guest_quota_unavailable'
            : 'guest_rate_limit_error',
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      return chatErrorResponse(
        503,
        'guest_quota_unavailable',
        '喵呜…游客通道暂时打盹了，登录后就能继续问喵喵哦～',
        requestId,
      )
    }
  }

  // 在途锁
  let acquired: boolean
  try {
    acquired =
      principal.kind === 'user'
        ? await acquireChatLock(principal.userId, requestId)
        : await acquireLockKvStrict(
            `chat:inflight:guest:${principal.browserId}`,
            requestId,
            120_000,
          )
  } catch (error) {
    console.error(
      JSON.stringify({
        tag: 'chat',
        requestId,
        guestKey: principal.kind === 'guest' ? principal.guestKey : undefined,
        ipKey: principal.kind === 'guest' ? principal.ipKey : undefined,
        error: 'guest_lock_unavailable',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
    return chatErrorResponse(
      503,
      'guest_quota_unavailable',
      '游客提问暂时不可用，登录后可继续',
      requestId,
    )
  }
  if (!acquired) {
    return chatErrorResponse(
      409,
      'busy',
      '唔…上一个回答喵喵还在努力写呢，等一下下喵～',
      requestId,
    )
  }

  let released = false
  const release = async () => {
    if (released) return
    released = true
    if (principal.kind === 'user') {
      await releaseChatLock(principal.userId, requestId)
    } else {
      await releaseLockKv(
        `chat:inflight:guest:${principal.browserId}`,
        requestId,
      )
    }
  }

  // 游客配额
  let guestUsed: number | null = null
  let guestConsumed = false
  let guestRefunded = false
  const refundGuestOnce = async () => {
    if (!isGuest || !guestConsumed || guestRefunded) return
    guestRefunded = true
    await ctx.guestQuota?.refund()
  }
  if (principal.kind === 'guest') {
    try {
      guestUsed = await ctx.guestQuota!.consume(cfg.guestQuotaLimit)
    } catch (error) {
      await release()
      console.error(
        JSON.stringify({
          tag: 'chat',
          requestId,
          guestKey: principal.guestKey,
          ipKey: principal.ipKey,
          error: 'guest_quota_unavailable',
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      return chatErrorResponse(
        503,
        'guest_quota_unavailable',
        '游客提问暂时不可用，登录后可继续',
        requestId,
      )
    }
    if (guestUsed === null) {
      await release()
      const retryAfterDay = secondsUntilNextShanghaiMidnight()
      return chatErrorResponse(
        429,
        'guest_limit_reached',
        `唔…喵～，今天的游客次数已经榨不出来了喵～（每日 ${cfg.guestQuotaLimit} 次上限，明天再来或登录注册后继续吧）`,
        requestId,
        { 'retry-after': String(retryAfterDay) },
        { limit: cfg.guestQuotaLimit, used: cfg.guestQuotaLimit },
      )
    }
    guestConsumed = true
  }

  const recordRoundUsage = (
    finishReason: ChatUsageFinishReason,
    usage: {
      promptTokens?: number | null
      completionTokens?: number | null
      totalTokens?: number | null
    } = {},
  ) =>
    recordUsageSafely(ctx, requestId, {
      ...usageIdentityOf(principal, conversationId),
      model: cfg.model,
      promptTokens: usage.promptTokens ?? null,
      completionTokens: usage.completionTokens ?? null,
      totalTokens: usage.totalTokens ?? null,
      finishReason,
      createdAt: new Date(startedAt),
    })

  const defaultSummarizer: SummarizerFn =
    ctx.summarizer ??
    ((olderMessages, signal) =>
      summarizeWithLlm({
        apiBase: cfg.apiBase,
        apiKey: cfg.apiKey,
        model: cfg.model,
        olderMessages,
        signal,
      }))

  // 300K token 自动上下文压缩（未达 300K 时完整保留全部历史）
  const originalUserQuestion = lastUserContent(parsed.history)
  let compressedFlag = false
  let history = parsed.history
  if (estimateMessagesTokens(history) >= cfg.contextCompressThresholdTokens) {
    const compressed = await compressContextIfNeeded({
      history,
      thresholdTokens: cfg.contextCompressThresholdTokens,
      summarizer: defaultSummarizer,
      signal: ctx.requestSignal,
    })
    history = compressed.history
    compressedFlag = compressed.compressed
  }

  let contextRetryLeft = 1
  let attempt = 0

  try {
    while (true) {
      const firstRound = await fetchLlmStreamFirstLine({
        cfg,
        messages: history as unknown as Array<Record<string, unknown>>,
        includeTools: true,
        requestSignal: ctx.requestSignal,
      })

      if (firstRound.kind === 'aborted') {
        await refundGuestOnce()
        await recordRoundUsage('aborted')
        await release()
        return new Response(null, { status: 499 })
      }

      if (firstRound.kind === 'error') {
        const err = firstRound.error
        if (err.contextTooLong && contextRetryLeft > 0) {
          contextRetryLeft--
          const forced = await compressContextIfNeeded({
            history,
            thresholdTokens: cfg.contextCompressThresholdTokens,
            force: true,
            summarizer: defaultSummarizer,
            signal: ctx.requestSignal,
          })
          if (forced.compressed && forced.afterTokens < forced.beforeTokens) {
            history = forced.history
            compressedFlag = true
            continue
          }
          const halved = halveHistory(history)
          if (halved.length < history.length) {
            history = halved
            compressedFlag = true
            continue
          }
        }
        if (err.retryable && attempt < cfg.maxRetries) {
          attempt++
          await sleep(cfg.retryBaseMs * 2 ** (attempt - 1))
          continue
        }
        await refundGuestOnce()
        await recordRoundUsage('error')
        await release()
        logChat({
          requestId,
          conversationId,
          ...(userId
            ? { userId }
            : principal.kind === 'guest'
              ? { guestKey: principal.guestKey, ipKey: principal.ipKey }
              : {}),
          errorCode: err.code,
          elapsedMs: Date.now() - startedAt,
        })
        const headers: Record<string, string> = {}
        if (err.httpStatus === 429 || err.httpStatus >= 500) {
          headers['retry-after'] = String(err.retryAfter ?? 5)
        }
        return chatErrorResponse(
          err.httpStatus,
          err.code,
          err.message,
          requestId,
          headers,
        )
      }

      return buildAgentStreamResponse({
        ctx,
        initialHistory: history,
        originalUserQuestion,
        compressedFlag,
        firstUpstream: firstRound,
        startedAt,
        release,
        guestUsed,
        refundGuestOnce,
      })
    }
  } catch (error) {
    await refundGuestOnce()
    await recordRoundUsage('error')
    await release()
    console.error(
      JSON.stringify({
        tag: 'chat',
        requestId,
        error: 'internal_error',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
    return chatErrorResponse(
      500,
      'internal_error',
      '出了点问题，请稍后再试',
      requestId,
    )
  }
}

function buildAgentStreamResponse(input: {
  ctx: StreamRequestContext
  initialHistory: ChatMessage[]
  originalUserQuestion: string
  compressedFlag: boolean
  firstUpstream: Extract<FetchUpstreamResult, { kind: 'response' }>
  startedAt: number
  release: () => Promise<void>
  guestUsed: number | null
  refundGuestOnce: () => Promise<void>
}): Response {
  const {
    ctx,
    initialHistory,
    originalUserQuestion,
    compressedFlag,
    firstUpstream,
    startedAt,
    release,
    guestUsed,
    refundGuestOnce,
  } = input
  const { cfg, requestId, conversationId, principal } = ctx
  const userId = principal.kind === 'user' ? principal.userId : undefined
  const isGuest = principal.kind === 'guest'

  const collector = new SourceCollector(cfg.sourceLimit, 30)
  const executedSteps: ChatToolStep[] = []
  let latestTagRanking: ChatTagRankingWidget | null = null
  let latestDownloads: ChatDownloadWidget | null = null
  const appendedMessages: PersistedAppendedMessage[] = []
  let finalAnswer = ''
  let doneReason: 'stop' | 'length' = 'stop'
  let sumPromptTokens = 0
  let sumCompletionTokens = 0
  let sumTotalTokens = 0
  let hasUsage = false

  let firstEventMs: number | null = null
  let firstTokenMs: number | null = null
  let sourceCount = 0
  let errorCode: string | null = null
  let closed = false
  let finishLogged = false
  let emittedAnyEvent = false
  let doneEmitted = false
  let clientAborted = false
  let finalized = false
  let currentUpstreamAbort: (() => void) | null = firstUpstream.abort

  const finishLog = () => {
    if (finishLogged) return
    finishLogged = true
    logChat({
      requestId,
      conversationId,
      ...(userId ? { userId } : {}),
      ...(principal.kind === 'guest'
        ? {
            guestKey: principal.guestKey,
            ipKey: principal.ipKey,
            used: guestUsed,
            limit: cfg.guestQuotaLimit,
          }
        : {}),
      firstEventMs,
      firstTokenMs,
      sourceCount,
      steps: executedSteps.length,
      compressed: compressedFlag,
      finishReason: doneEmitted
        ? doneReason
        : clientAborted
          ? 'aborted'
          : 'error',
      promptTokens: hasUsage ? sumPromptTokens : undefined,
      completionTokens: hasUsage ? sumCompletionTokens : undefined,
      errorCode,
      elapsedMs: Date.now() - startedAt,
    })
  }

  const finalize = async () => {
    if (finalized) return
    finalized = true
    if (isGuest && !emittedAnyEvent) {
      await refundGuestOnce()
    }
    if (userId && ctx.persistTurn && !errorCode) {
      if (doneEmitted || clientAborted) {
        const sources = collector.collected
        const finish: 'stop' | 'length' | 'aborted' = doneEmitted
          ? doneReason
          : 'aborted'
        const hasAssistantPayload =
          finalAnswer.trim() !== '' ||
          sources.length > 0 ||
          latestTagRanking !== null ||
          latestDownloads !== null
        try {
          await ctx.persistTurn({
            conversationId,
            requestId,
            userMessage: originalUserQuestion,
            appended: appendedMessages,
            assistant: hasAssistantPayload
              ? {
                  content: finalAnswer,
                  model: cfg.model,
                  finishReason: finish,
                  usage: hasUsage
                    ? {
                        promptTokens: sumPromptTokens,
                        completionTokens: sumCompletionTokens,
                      }
                    : null,
                  sources: sources.length > 0 ? sources : null,
                  steps: executedSteps.length > 0 ? executedSteps : null,
                  tagRanking: latestTagRanking,
                  downloads: latestDownloads,
                }
              : null,
          })
        } catch (error) {
          console.error(
            JSON.stringify({
              tag: 'chat',
              requestId,
              conversationId,
              userId,
              error: 'persist_failed',
              message: error instanceof Error ? error.message : String(error),
            }),
          )
        }
      }
    }

    const usageFinish: ChatUsageFinishReason = doneEmitted
      ? doneReason
      : clientAborted
        ? 'aborted'
        : 'error'
    await recordUsageSafely(ctx, requestId, {
      ...usageIdentityOf(principal, conversationId),
      model: cfg.model,
      promptTokens: hasUsage ? sumPromptTokens : null,
      completionTokens: hasUsage ? sumCompletionTokens : null,
      totalTokens: hasUsage
        ? sumTotalTokens || sumPromptTokens + sumCompletionTokens
        : null,
      finishReason: usageFinish,
      createdAt: new Date(startedAt),
    })
    await release()
    finishLog()
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      void (async () => {
        let totalTimedOut = false
        const totalTimer = setTimeout(() => {
          totalTimedOut = true
          currentUpstreamAbort?.()
        }, cfg.totalTimeoutMs)

        const onAbort = () => {
          clientAborted = true
          currentUpstreamAbort?.()
        }
        ctx.requestSignal?.addEventListener('abort', onAbort, { once: true })

        const emit = (events: ChatEvent[]) => {
          for (const event of events) {
            if (firstEventMs === null) firstEventMs = Date.now() - startedAt
            if (event.type === 'delta' && firstTokenMs === null) {
              firstTokenMs = Date.now() - startedAt
            }
            if (event.type === 'sources') sourceCount += event.items.length
            if (event.type === 'done') {
              doneReason = event.reason
              doneEmitted = true
              if (isGuest && guestUsed !== null) {
                event.guestQuota = {
                  limit: cfg.guestQuotaLimit,
                  used: guestUsed,
                  remaining: Math.max(cfg.guestQuotaLimit - guestUsed, 0),
                }
              }
            }
            if (event.type === 'error') errorCode = event.code
            if (closed) return
            try {
              controller.enqueue(encodeEvent(event))
              emittedAnyEvent = true
            } catch {
              closed = true
            }
          }
        }

        const runTools =
          ctx.executeTools ??
          (async (
            calls: IncomingToolCall[],
            onStepStart: (step: ChatToolStep) => void,
          ) => {
            const { executeToolCallsParallel } = await import('./tools')
            return executeToolCallsParallel(calls, {
              indexName: cfg.indexName,
              onStepStart,
            })
          })

        try {
          const workingMessages: Array<Record<string, unknown>> = [
            ...(initialHistory as unknown as Array<Record<string, unknown>>),
          ]
          let activeUpstream: Extract<
            FetchUpstreamResult,
            { kind: 'response' }
          > = firstUpstream

          for (let round = 0; round <= cfg.maxToolRounds; round++) {
            if (closed || clientAborted || totalTimedOut) break

            let roundAnswer = ''
            const consumed = await consumeLlmStreamRound({
              upstream: activeUpstream,
              cfg,
              startedAt,
              requestSignal: ctx.requestSignal,
              onDelta: (chunk) => {
                roundAnswer += chunk
                emit([{ type: 'delta', text: chunk }])
              },
            })

            if (
              consumed.promptTokens !== undefined ||
              consumed.completionTokens !== undefined
            ) {
              hasUsage = true
              sumPromptTokens += consumed.promptTokens ?? 0
              sumCompletionTokens += consumed.completionTokens ?? 0
              sumTotalTokens +=
                consumed.totalTokens ??
                (consumed.promptTokens ?? 0) + (consumed.completionTokens ?? 0)
            }

            if (consumed.upstreamError) {
              emit([
                {
                  type: 'error',
                  code: consumed.upstreamError.code,
                  message: consumed.upstreamError.message,
                  retryable: consumed.upstreamError.retryable,
                  requestId,
                },
              ])
              break
            }

            // 模型没有发起工具调用：本轮直接就是最终回答
            if (
              consumed.toolCalls.length === 0 ||
              round === cfg.maxToolRounds
            ) {
              finalAnswer += roundAnswer
              doneReason =
                consumed.finishReason === 'length' ? 'length' : 'stop'
              const nextHistory: Array<Record<string, unknown>> = [
                ...workingMessages,
              ]
              if (finalAnswer.trim() !== '') {
                nextHistory.push({ role: 'assistant', content: finalAnswer })
              }
              const doneEvent: ChatEvent = {
                type: 'done',
                reason: doneReason,
                nextHistory,
                steps: executedSteps,
                elapsedMs: Math.max(0, Date.now() - startedAt),
                ...(compressedFlag ? { compressed: true } : {}),
                ...(hasUsage
                  ? {
                      usage: {
                        promptTokens: sumPromptTokens,
                        completionTokens: sumCompletionTokens,
                      },
                    }
                  : {}),
              }
              emit([doneEvent])
              break
            }

            // 模型在同一轮发出 1~N 个工具调用：全部一次性 Promise.all 并行执行！
            finalAnswer += roundAnswer
            const assistantToolMsg: Record<string, unknown> = {
              role: 'assistant',
              content: roundAnswer || '',
              tool_calls: consumed.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: tc.arguments },
              })),
            }
            workingMessages.push(assistantToolMsg)
            appendedMessages.push({
              role: 'assistant',
              content: roundAnswer || '',
              tool_calls: assistantToolMsg.tool_calls,
            })

            const outcomes = await runTools(
              consumed.toolCalls,
              (previewStep) => {
                emit([
                  {
                    type: 'status',
                    stage: 'searching',
                    stepId: previewStep.id,
                    label: previewStep.label,
                    query: previewStep.query ?? previewStep.label,
                  },
                ])
              },
            )

            for (const outcome of outcomes) {
              executedSteps.push(outcome.step)
              if (outcome.sources.length > 0) {
                const { items } = collector.take(outcome.sources)
                if (items.length > 0) {
                  emit([
                    {
                      type: 'sources',
                      callId: outcome.toolCallId,
                      query: outcome.step.query,
                      items,
                    },
                  ])
                }
              }
              if (outcome.tagRanking) {
                latestTagRanking = outcome.tagRanking
                emit([{ type: 'widget', widget: outcome.tagRanking }])
              }
              if (outcome.downloads) {
                latestDownloads = outcome.downloads
                emit([{ type: 'widget', widget: outcome.downloads }])
              }
              const toolMsg: Record<string, unknown> = {
                role: 'tool',
                tool_call_id: outcome.toolCallId,
                content: outcome.resultText,
              }
              workingMessages.push(toolMsg)
              appendedMessages.push({
                role: 'tool',
                content: outcome.resultText,
                tool_call_id: outcome.toolCallId,
              })
            }

            if (closed || clientAborted || totalTimedOut) break

            // 带着全部并行工具结果请求大模型合成最终流式回答（最后一轮关闭 tools 确保直接输出正文）
            const allowMoreTools = round + 1 < cfg.maxToolRounds
            const nextRes = await fetchLlmStreamFirstLine({
              cfg,
              messages: workingMessages,
              includeTools: allowMoreTools,
              requestSignal: ctx.requestSignal,
            })

            if (nextRes.kind === 'aborted') {
              clientAborted = true
              break
            }
            if (nextRes.kind === 'error') {
              emit([
                {
                  type: 'error',
                  code: nextRes.error.code,
                  message: nextRes.error.message,
                  retryable: nextRes.error.retryable,
                  requestId,
                },
              ])
              break
            }
            activeUpstream = nextRes
            currentUpstreamAbort = nextRes.abort
          }

          if (totalTimedOut && !doneEmitted && !errorCode) {
            emit([
              {
                type: 'error',
                code: 'upstream_timeout',
                message: '呜呜，喵喵想太久超时了，先停下来啦～',
                retryable: true,
                requestId,
              },
            ])
          }
        } catch (error) {
          if (!closed && !ctx.requestSignal?.aborted && !clientAborted) {
            const isTimeout =
              totalTimedOut ||
              (error instanceof DOMException && error.name === 'TimeoutError')
            emit([
              {
                type: 'error',
                code: isTimeout ? 'upstream_timeout' : 'internal_error',
                message: isTimeout
                  ? '回答超时了，已停止生成'
                  : '出了点问题，请稍后再试',
                retryable: true,
                requestId,
              },
            ])
          }
        } finally {
          clearTimeout(totalTimer)
          ctx.requestSignal?.removeEventListener('abort', onAbort)
          if (ctx.requestSignal?.aborted) clientAborted = true
          await finalize()
          closed = true
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        }
      })()
    },
    cancel() {
      closed = true
      clientAborted = true
      currentUpstreamAbort?.()
      void finalize()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: buildSseHeaders(),
  })
}
