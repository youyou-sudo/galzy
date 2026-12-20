import { buildCoverUrl } from '../../libs/image-url'
import {
  acquireLockKv,
  acquireLockKvStrict,
  incrKv,
  isRedisEnabled,
  releaseLockKv,
} from '../../libs/redis/kv'
import { DEFAULT_CHAT_MODEL } from './ai-settings'
import {
  checkGuestIpRateLimit,
  fullKey,
  GuestQuotaUnavailableError,
  shortKey,
} from './guest'
import type { ChatUsageFinishReason, ChatUsageRecord } from './usage'

/** 与 docs/chat-page-spec.md §4.1/§3.3 对齐的聊天事件与来源类型。 */
export type ChatSourceItem = {
  id: string
  titles_obj: Array<{ lang?: string | null; title?: string | null }>
  olang: string | null
  coverUrl: string | null
  rating: number | null
  releasedFirst: string | null
  url: string
}

export type ChatMessage = {
  role: 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: unknown[]
  tool_call_id?: string | null
}

export type ChatEvent =
  | { type: 'status'; stage: 'searching'; query?: string; index?: string }
  | {
      type: 'sources'
      callId: string
      query?: string
      items: ChatSourceItem[]
    }
  | { type: 'delta'; text: string }
  | {
      type: 'done'
      reason: 'stop' | 'length'
      nextHistory: Array<Record<string, unknown>>
      usage?: { promptTokens: number; completionTokens: number }
      elapsedMs: number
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
  host: string
  chatKey: string
  indexName: string
  workspace: string
  model: string
  temperature: number
  maxTokens: number
  maxHistoryMessages: number
  maxHistoryBytes: number
  maxMessageChars: number
  firstByteTimeoutMs: number
  idleTimeoutMs: number
  totalTimeoutMs: number
  maxRetries: number
  retryBaseMs: number
  rateLimitPerMin: number
  rateLimitPerDay: number
  sourceLimit: number
  guestEnabled: boolean
  guestQuotaLimit: number
  guestIpDailyLimit: number
  guestIpPerMin: number
  guestHashSalt: string
  maxConversationsPerUser: number
}

/**
 * DB（galrc_ai_chat_settings）来的运行期覆盖：DB 有值用 DB，DB 空回落 env。
 * 只在每次请求实时读 DB（resolveChatConfig）后传入，不缓存进程启动值。
 */
export type ChatConfigOverrides = {
  enabled?: boolean
  chatModel?: string
}

const numEnv = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function getChatConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: ChatConfigOverrides | null = null,
): ChatConfig {
  return {
    // enabled：DB 行存在 → 用行的值（即使 false）；否则回落 CHAT_ENABLED
    enabled: overrides?.enabled ?? env.CHAT_ENABLED === 'true',
    host: (env.MEILISEARCH_HOST ?? 'http://localhost:7700').replace(/\/+$/, ''),
    chatKey: env.MEILISEARCH_CHAT_KEY || env.MEILISEARCH_MASTER || '',
    indexName: env.MEILISEARCH_INDEXNAME || 'galzy_games',
    workspace: env.CHAT_WORKSPACE || 'galzy',
    // 模型：DB chat_model 非空 → 用 DB；否则回落 CHAT_MODEL / NEWAPI_CHAT_MODEL
    model:
      (overrides?.chatModel ?? '').trim() ||
      env.CHAT_MODEL ||
      env.NEWAPI_CHAT_MODEL ||
      DEFAULT_CHAT_MODEL,
    temperature: numEnv(env.CHAT_TEMPERATURE, 0.2),
    maxTokens: numEnv(env.CHAT_MAX_TOKENS, 800),
    maxHistoryMessages: Math.max(1, numEnv(env.CHAT_MAX_HISTORY_MESSAGES, 12)),
    maxHistoryBytes: Math.max(1, numEnv(env.CHAT_MAX_HISTORY_BYTES, 24_576)),
    maxMessageChars: Math.max(1, numEnv(env.CHAT_MAX_MESSAGE_CHARS, 2000)),
    firstByteTimeoutMs: Math.max(
      500,
      numEnv(env.CHAT_FIRST_BYTE_TIMEOUT_MS, 15_000),
    ),
    idleTimeoutMs: Math.max(500, numEnv(env.CHAT_IDLE_TIMEOUT_MS, 30_000)),
    totalTimeoutMs: Math.max(1000, numEnv(env.CHAT_TOTAL_TIMEOUT_MS, 90_000)),
    maxRetries: Math.max(0, numEnv(env.CHAT_MAX_RETRIES, 1)),
    retryBaseMs: Math.max(0, numEnv(env.CHAT_RETRY_BASE_MS, 1000)),
    rateLimitPerMin: Math.max(1, numEnv(env.CHAT_RATE_LIMIT_PER_MIN, 50)),
    // 0 = 不限；规格 §5.6 / §13 Q2 默认改为 0（登录用户不限次数）
    rateLimitPerDay: Math.max(0, numEnv(env.CHAT_RATE_LIMIT_PER_DAY, 0)),
    sourceLimit: Math.max(1, numEnv(env.CHAT_SOURCE_LIMIT, 5)),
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

/** 三个 `_meili*` 工具的 schema，逐字取自 Meilisearch 官方 Tools reference。 */
export const MEILI_CHAT_TOOLS = [
  {
    type: 'function',
    function: {
      name: '_meiliSearchProgress',
      description:
        'Provides information about the current Meilisearch search operation',
      parameters: {
        type: 'object',
        properties: {
          call_id: {
            type: 'string',
            description: 'The call ID to track the sources of the search',
          },
          function_name: {
            type: 'string',
            description: 'The name of the function being executed',
          },
          function_parameters: {
            type: 'string',
            description:
              'The parameters of the function being executed, encoded in JSON',
          },
        },
        required: ['call_id', 'function_name', 'function_parameters'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: '_meiliAppendConversationMessage',
      description:
        'Append a new message to the conversation based on what happened internally',
      parameters: {
        type: 'object',
        properties: {
          role: {
            type: 'string',
            description: 'The role of the message author',
          },
          content: {
            type: 'string',
            description:
              'The content of the message. Required unless tool_calls is specified',
          },
          tool_calls: {
            type: ['array', 'null'],
            description: 'Tool calls generated by the model',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                type: { type: 'string' },
                function: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    arguments: { type: 'string' },
                  },
                },
              },
            },
          },
          tool_call_id: {
            type: ['string', 'null'],
            description: 'Tool call this message is responding to',
          },
        },
        required: ['role', 'content', 'tool_calls', 'tool_call_id'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: '_meiliSearchSources',
      description: 'Provides sources of the search',
      parameters: {
        type: 'object',
        properties: {
          call_id: {
            type: 'string',
            description:
              'The call ID to track the original search associated to those sources',
          },
          documents: {
            type: 'array',
            items: { type: 'object' },
            description:
              'The documents associated with the search. Only displayed attributes are returned',
          },
        },
        required: ['call_id', 'documents'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
] as const

const TRUNCATION_SUFFIX = '…（已截断）'

function truncateContent(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content
  const keep = Math.max(0, maxChars - TRUNCATION_SUFFIX.length)
  return content.slice(0, keep) + TRUNCATION_SUFFIX
}

function lastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return i
  }
  return -1
}

const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

/** 只保留协议允许的消息字段；`system` 与未知 role 一律剥离。 */
function cleanMessage(raw: unknown): ChatMessage | null {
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

/**
 * 按 §3.4 上限裁剪历史：
 * - 单条 content 超过 maxMessageChars 截断并加后缀；
 * - 从最旧整轮删除直到条数与字节都满足，永远保留最后一条 user 及其后的消息；
 * - 若仍超字节，进一步丢弃最后一轮里的 tool / tool_calls，只保留最后的 user 与 assistant 文本；
 * - 开头不是 user 时继续删除到以 user 开头。
 */
export function pruneHistory(
  input: ChatMessage[],
  cfg: Pick<
    ChatConfig,
    'maxHistoryMessages' | 'maxHistoryBytes' | 'maxMessageChars'
  >,
): ChatMessage[] {
  let messages: ChatMessage[] = input.map((m) => ({
    ...m,
    content: truncateContent(m.content ?? '', cfg.maxMessageChars),
  }))

  const pruneOnce = () => {
    while (
      messages.length > cfg.maxHistoryMessages ||
      byteLength(messages) > cfg.maxHistoryBytes
    ) {
      const lastUser = lastUserIndex(messages)
      if (lastUser <= 0) break
      // 删掉最旧的一整轮（从第一条到下一条 user 之前）
      const nextUser = messages.findIndex(
        (m, index) => index > 0 && m.role === 'user',
      )
      const removeEnd = nextUser > 0 ? nextUser : lastUser
      if (removeEnd <= 0) break
      messages = messages.slice(removeEnd)
    }
  }

  pruneOnce()

  if (byteLength(messages) > cfg.maxHistoryBytes) {
    // 最后一轮本身就超限：保留最后一条 user 与最后一条非空 assistant 文本
    const lastUser = lastUserIndex(messages)
    if (lastUser >= 0) {
      const userMsg = messages[lastUser]
      const lastAssistant = [...messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.content.trim() !== '')
      const compact: ChatMessage[] = [userMsg]
      if (lastAssistant)
        compact.push({ role: 'assistant', content: lastAssistant.content })
      messages = compact
    }
  }

  while (messages.length > 0 && messages[0].role !== 'user') {
    messages = messages.slice(1)
  }

  // 极端情况下 assistant 文本仍导致超限：截短到可容纳
  while (messages.length > 1 && byteLength(messages) > cfg.maxHistoryBytes) {
    const last = messages[messages.length - 1]
    const over =
      byteLength(messages) - cfg.maxHistoryBytes + TRUNCATION_SUFFIX.length
    const nextLen = Math.max(0, last.content.length - Math.max(over, 16))
    messages[messages.length - 1] = {
      ...last,
      content: truncateContent(last.content.slice(0, nextLen), nextLen),
    }
    if (nextLen === 0) break
  }

  return messages
}

export type ParsedChatRequest =
  | {
      ok: true
      conversationId: string
      history: ChatMessage[]
    }
  | { ok: false; code: 'bad_request' | 'history_too_large'; message: string }

/** 校验并归一化 `POST /chat/stream` 请求体（§4.1 + §3.4）。 */
export function parseChatRequest(
  raw: unknown,
  cfg: Pick<
    ChatConfig,
    'maxHistoryMessages' | 'maxHistoryBytes' | 'maxMessageChars'
  >,
): ParsedChatRequest {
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
  if (cleaned.length === 0 || cleaned[cleaned.length - 1].role !== 'user') {
    return {
      ok: false,
      code: 'bad_request',
      message: '最后一条消息必须是用户提问',
    }
  }

  const history = pruneHistory(cleaned, cfg)
  if (byteLength(history) > cfg.maxHistoryBytes) {
    return { ok: false, code: 'history_too_large', message: '对话历史过长' }
  }
  return { ok: true, conversationId, history }
}

/** 上下文超限时把历史减半（保留最后一条 user 与其后消息），只重试一次。 */
export function halveHistory(history: ChatMessage[]): ChatMessage[] {
  const userIndexes = history
    .map((m, index) => (m.role === 'user' ? index : -1))
    .filter((index) => index >= 0)
  if (userIndexes.length <= 1) return history
  const keepFrom = userIndexes[Math.floor(userIndexes.length / 2)]
  return history.slice(keepFrom)
}

/**
 * 将 `_meiliSearchSources` 文档归一化为来源卡片（§3.3）。
 * 只转发 7 个字段；id 为空的文档丢弃。
 */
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
      typeof doc.released_first === 'string' ? doc.released_first : null,
    url: `/${id}`,
  }
}

/** Meilisearch 1.56.2 实际字段是 `sources`，官方文档为 `documents`，两者都兼容。 */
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
    // 只转发游戏条目：v1 只查 galzy_games，模型偶尔会查到标签索引，
    // 标签文档只有 name/zh_name、没有 titles_obj，不能当游戏卡片展示。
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

/** 跨多个 `sources` 事件去重，累计最多 10 条（V2.5）。 */
export class SourceCollector {
  private seen = new Set<string>()
  private total = 0
  readonly collected: ChatSourceItem[] = []
  constructor(
    private readonly perEventLimit: number,
    private readonly totalLimit = 10,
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

type ToolCallState = {
  id: string
  name: string
  args: string
  processed: boolean
}

export type MapperOptions = {
  history: ChatMessage[]
  cfg: Pick<
    ChatConfig,
    'maxHistoryMessages' | 'maxHistoryBytes' | 'maxMessageChars' | 'sourceLimit'
  >
  requestId: string
  startedAt: number
  now?: () => number
  /** 游客路径不把上游工具参数原文写进日志（规格 §7.2）。 */
  redactToolArguments?: boolean
}

/**
 * 上游 OpenAI 兼容 SSE → galzy SSE 事件的状态机。
 *
 * 工具调用按 `index` 聚合：真实 Meilisearch 1.56.2 每个工具调用都是独立的一整条
 * chunk、index 都是 0，但 id 不同，所以同一 index 出现新 id 时重置槽位；分片到达
 * 的场景（OpenAI 流式）则继续拼接 arguments，解析成功立即处理。
 */
export class ChatStreamMapper {
  private toolCalls = new Map<number, ToolCallState>()
  private progressByCall = new Map<string, string>()
  private appended: Array<Record<string, unknown>> = []
  private answer = ''
  private finishReason: 'stop' | 'length' = 'stop'
  private doneEmitted = false
  private errorEmitted = false
  private usage: { promptTokens: number; completionTokens: number } | undefined
  private usageTotal: number | undefined
  private readonly collector: SourceCollector
  private readonly now: () => number

  constructor(private readonly options: MapperOptions) {
    this.collector = new SourceCollector(options.cfg.sourceLimit)
    this.now = options.now ?? (() => Date.now())
  }

  /** 处理一条 `data:` 后的内容（不含 `data:` 前缀）。 */
  handleData(data: string): ChatEvent[] {
    if (this.doneEmitted || this.errorEmitted) return []
    const trimmed = data.trim()
    if (trimmed === '[DONE]') {
      return this.finish()
    }
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return []
    }
    if (!payload || typeof payload !== 'object') return []

    if (payload.type === 'error') {
      return this.handleUpstreamErrorEvent(payload)
    }

    const events: ChatEvent[] = []
    const choices = Array.isArray(payload.choices) ? payload.choices : []
    const choice = choices[0] as Record<string, unknown> | undefined
    if (!choice) {
      this.captureUsage(payload)
      return events
    }

    const delta = (choice.delta ?? {}) as Record<string, unknown>
    const content = delta.content
    if (typeof content === 'string' && content.length > 0) {
      this.answer += content
      events.push({ type: 'delta', text: content })
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const rawCall of delta.tool_calls) {
        events.push(...this.handleToolCallChunk(rawCall))
      }
    }

    const finish = choice.finish_reason
    if (typeof finish === 'string' && finish.length > 0) {
      this.finishReason = finish === 'length' ? 'length' : 'stop'
    }
    this.captureUsage(payload)
    return events
  }

  /** 上游 EOF 未收到 `[DONE]`：视为流中断，丢弃未解析工具并报错。 */
  finishOnEof(): ChatEvent[] {
    if (this.doneEmitted || this.errorEmitted) return []
    this.warnUnresolvedTools()
    this.errorEmitted = true
    return [
      {
        type: 'error',
        code: 'upstream_unavailable',
        message: '回答中断了，请重试',
        retryable: true,
        requestId: this.options.requestId,
      },
    ]
  }

  finishWithoutUpstreamError(): ChatEvent[] {
    return this.finish()
  }

  getAnswer(): string {
    return this.answer
  }

  getAppended(): Array<Record<string, unknown>> {
    return this.appended
  }

  getSources(): ChatSourceItem[] {
    return this.collector.collected
  }

  getUsage(): { promptTokens: number; completionTokens: number } | undefined {
    return this.usage
  }

  /** 上游单独给出的 total_tokens（没有时为 undefined，由调用方决定是否用 prompt+completion 求和）。 */
  getTotalTokens(): number | undefined {
    return this.usageTotal
  }

  getFinishReason(): 'stop' | 'length' {
    return this.finishReason
  }

  isFinished(): boolean {
    return this.doneEmitted || this.errorEmitted
  }

  private captureUsage(payload: Record<string, unknown>) {
    const usage = payload.usage as Record<string, unknown> | null | undefined
    if (!usage || typeof usage !== 'object') return
    const rawTotal = usage.total_tokens ?? usage.totalTokens
    if (rawTotal !== undefined && rawTotal !== null) {
      const total = Number(rawTotal)
      if (Number.isFinite(total)) this.usageTotal = total
    }
    const promptTokens = Number(usage.prompt_tokens ?? usage.promptTokens)
    const completionTokens = Number(
      usage.completion_tokens ?? usage.completionTokens,
    )
    if (Number.isFinite(promptTokens) && Number.isFinite(completionTokens)) {
      this.usage = { promptTokens, completionTokens }
    }
  }

  private handleToolCallChunk(rawCall: unknown): ChatEvent[] {
    if (!rawCall || typeof rawCall !== 'object') return []
    const call = rawCall as Record<string, unknown>
    const index = typeof call.index === 'number' ? call.index : 0
    const id = typeof call.id === 'string' ? call.id : ''
    const fn = (call.function ?? {}) as Record<string, unknown>
    const name = typeof fn.name === 'string' ? fn.name : ''
    const argsPart = typeof fn.arguments === 'string' ? fn.arguments : ''

    let slot = this.toolCalls.get(index)
    if (!slot || (id && slot.id && slot.id !== id)) {
      slot = { id, name, args: '', processed: false }
      this.toolCalls.set(index, slot)
    }
    if (id) slot.id = id
    if (name) slot.name = name
    if (argsPart) slot.args += argsPart

    if (slot.processed || !slot.name) return []
    const parsed = this.tryParseArgs(slot.args)
    if (parsed === undefined) return []
    slot.processed = true
    return this.processToolCall(slot.name, parsed)
  }

  private tryParseArgs(args: string): Record<string, unknown> | undefined {
    if (!args.trim()) return undefined
    try {
      const parsed = JSON.parse(args) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* 等待后续分片 */
    }
    return undefined
  }

  private processToolCall(
    name: string,
    args: Record<string, unknown>,
  ): ChatEvent[] {
    if (name === '_meiliSearchProgress') {
      const callId = typeof args.call_id === 'string' ? args.call_id : ''
      let fnParams: Record<string, unknown> = {}
      // 官方工具 schema 字段名是 function_parameters，但 Meilisearch 1.56.2
      // 实际回传的工具参数叫 function_arguments（两者都兼容）。
      const rawParams = args.function_parameters ?? args.function_arguments
      if (typeof rawParams === 'string') {
        try {
          fnParams = JSON.parse(rawParams) as Record<string, unknown>
        } catch {
          fnParams = {}
        }
      }
      const query = typeof fnParams.q === 'string' ? fnParams.q : undefined
      const index =
        typeof fnParams.index_uid === 'string' ? fnParams.index_uid : undefined
      if (callId && query) this.progressByCall.set(callId, query)
      const event: ChatEvent = {
        type: 'status',
        stage: 'searching',
      }
      if (query) event.query = query
      if (index) event.index = index
      return [event]
    }

    if (name === '_meiliSearchSources') {
      const callId = typeof args.call_id === 'string' ? args.call_id : ''
      const normalized = normalizeSourcesPayload(args)
      const { items, dropped } = this.collector.take(normalized)
      if (dropped > 0) {
        console.warn(
          JSON.stringify({
            tag: 'chat',
            requestId: this.options.requestId,
            warn: 'sources_dropped',
            dropped,
          }),
        )
      }
      const event: ChatEvent = { type: 'sources', callId, items }
      const query = callId ? this.progressByCall.get(callId) : undefined
      if (query) event.query = query
      return [event]
    }

    if (name === '_meiliAppendConversationMessage') {
      const msg = cleanMessage(args)
      if (msg) {
        const record: Record<string, unknown> = {
          role: msg.role,
          content: msg.content,
        }
        if (msg.tool_calls) record.tool_calls = msg.tool_calls
        if (msg.tool_call_id !== undefined)
          record.tool_call_id = msg.tool_call_id
        this.appended.push(record)
      }
      return []
    }

    // 非 _meili* 工具调用忽略（§4.7）
    return []
  }

  private handleUpstreamErrorEvent(
    payload: Record<string, unknown>,
  ): ChatEvent[] {
    const err = (payload.error ?? {}) as Record<string, unknown>
    const text = `${err.type ?? ''} ${err.code ?? ''} ${err.message ?? ''}`
    let code = 'upstream_unavailable'
    let message = 'AI 服务暂时不可用，可以先用普通搜索'
    let retryable = true
    if (/rate.?limit|429/i.test(text)) {
      code = 'rate_limited'
      message = '现在问的人有点多，稍等一下再试'
    } else if (/auth|unauthor|not.?found|401|404/i.test(text)) {
      code = 'chat_disabled'
      message = 'AI 问答暂未开放'
      retryable = false
    } else if (/timeout|timed out/i.test(text)) {
      code = 'upstream_timeout'
      message = '回答超时了，已停止生成'
    } else if (/context|too long/i.test(text)) {
      code = 'context_too_long'
      message = '这轮对话太长了，已开启新对话'
      retryable = false
    }
    this.errorEmitted = true
    this.warnUnresolvedTools()
    return [
      {
        type: 'error',
        code,
        message,
        retryable,
        requestId: this.options.requestId,
      },
    ]
  }

  private warnUnresolvedTools() {
    for (const [index, slot] of this.toolCalls) {
      if (!slot.processed && slot.args) {
        const payload: Record<string, unknown> = {
          tag: 'chat',
          requestId: this.options.requestId,
          warn: 'tool_call_unresolved',
          index,
          callId: this.options.redactToolArguments
            ? shortKey(slot.id)
            : slot.id,
        }
        if (this.options.redactToolArguments) {
          payload.argumentsLength = slot.args.length
        } else {
          payload.arguments = slot.args.slice(0, 200)
        }
        console.warn(JSON.stringify(payload))
      }
    }
  }

  private finish(): ChatEvent[] {
    if (this.doneEmitted || this.errorEmitted) return []
    this.doneEmitted = true
    this.warnUnresolvedTools()
    const rawNext: ChatMessage[] = [
      ...this.options.history,
      ...this.appended.map((item) => item as unknown as ChatMessage),
    ]
    if (this.answer.trim() !== '') {
      rawNext.push({ role: 'assistant', content: this.answer })
    }
    const nextHistory = pruneHistory(
      rawNext,
      this.options.cfg,
    ) as unknown as Array<Record<string, unknown>>
    const event: ChatEvent = {
      type: 'done',
      reason: this.finishReason,
      nextHistory,
      elapsedMs: Math.max(0, this.now() - this.options.startedAt),
    }
    if (this.usage) event.usage = this.usage
    return [event]
  }
}

/** 预流（还没写 SSE）错误描述。 */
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
      message: '现在问的人有点多，稍等一下再试',
      retryable: true,
      retryAfter: 5,
    }
  }
  if (status === 401 || status === 404) {
    return {
      httpStatus: 503,
      code: 'chat_disabled',
      message: 'AI 问答暂未开放',
      retryable: false,
    }
  }
  if (status === 400) {
    if (/context|too long|maximum.*token|token.*limit|exceed/i.test(bodyText)) {
      return {
        httpStatus: 400,
        code: 'context_too_long',
        message: '这轮对话太长了，已开启新对话',
        retryable: false,
        contextTooLong: true,
      }
    }
    return {
      httpStatus: 502,
      code: 'upstream_unavailable',
      message: 'AI 服务暂时不可用，可以先用普通搜索',
      retryable: true,
    }
  }
  if (status === 501) {
    return {
      httpStatus: 500,
      code: 'internal_error',
      message: '出了点问题，请稍后再试',
      retryable: false,
      logError: true,
    }
  }
  if (status === 502 || status === 503 || status === 504) {
    return {
      httpStatus: 502,
      code: 'upstream_unavailable',
      message: 'AI 服务暂时不可用，可以先用普通搜索',
      retryable: true,
      retryAfter: 2,
    }
  }
  if (status >= 500) {
    return {
      httpStatus: 502,
      code: 'upstream_unavailable',
      message: 'AI 服务暂时不可用，可以先用普通搜索',
      retryable: true,
      retryAfter: 2,
    }
  }
  return {
    httpStatus: 502,
    code: 'upstream_unavailable',
    message: 'AI 服务暂时不可用，可以先用普通搜索',
    retryable: false,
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
      message: '现在问的人有点多，稍等一下再试',
      retryable: true,
      retryAfter: 5,
    }
  }
  if (/auth|unauthor|not.?found|401|404/i.test(text)) {
    return {
      httpStatus: 503,
      code: 'chat_disabled',
      message: 'AI 问答暂未开放',
      retryable: false,
    }
  }
  if (/context|too long/i.test(text)) {
    return {
      httpStatus: 400,
      code: 'context_too_long',
      message: '这轮对话太长了，已开启新对话',
      retryable: false,
      contextTooLong: true,
    }
  }
  if (/timeout|timed out/i.test(text)) {
    return {
      httpStatus: 504,
      code: 'upstream_timeout',
      message: '回答超时了，请重试',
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

/** 解析一次请求的限流；返回 null 表示放行，否则返回需等待秒数（§4.5）。 */
export async function checkRateLimit(
  userId: string,
  cfg: Pick<ChatConfig, 'rateLimitPerMin' | 'rateLimitPerDay'>,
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
  if (cfg.rateLimitPerDay <= 0) return null
  const day = new Date(now).toISOString().slice(0, 10)
  const dayKey = `chat:rl:day:${userId}:${day}`
  const dayCount = await incrKv(dayKey, 86_400)
  if (dayCount > cfg.rateLimitPerDay) {
    const nextMidnight = Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000
    return Math.max(1, Math.ceil((nextMidnight - now) / 1000))
  }
  return null
}

export async function acquireChatLock(
  userId: string,
  requestId: string,
): Promise<boolean> {
  return acquireLockKv(`chat:inflight:${userId}`, requestId, 90_000)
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

export type FetchUpstreamResult =
  | {
      kind: 'response'
      reader: SseLineReader
      firstDataLine: string
      abort: () => void
    }
  | { kind: 'error'; error: PreStreamError }
  | { kind: 'aborted' }

export type UpstreamRequestOptions = {
  cfg: ChatConfig
  history: ChatMessage[]
  requestSignal?: AbortSignal
}

export function buildUpstreamPayload(
  history: ChatMessage[],
  cfg: Pick<ChatConfig, 'model' | 'temperature' | 'maxTokens'>,
) {
  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: true,
    temperature: cfg.temperature,
    messages: history,
    tools: MEILI_CHAT_TOOLS,
  }
  if (cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens
  return body
}

export async function fetchUpstreamFirstLine(
  options: UpstreamRequestOptions,
): Promise<FetchUpstreamResult> {
  const { cfg, history, requestSignal } = options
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

  try {
    const res = await fetch(
      `${cfg.host}/chats/${encodeURIComponent(cfg.workspace)}/chat/completions`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.chatKey}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify(buildUpstreamPayload(history, cfg)),
        signal,
      },
    )
    if (!res.ok) {
      clearTimeout(timer)
      const text = await res.text().catch(() => '')
      const mapped = mapUpstreamHttpError(res.status, text)
      if (mapped.logError) {
        console.error(
          JSON.stringify({
            tag: 'chat',
            error: 'upstream_501',
            status: res.status,
          }),
        )
      }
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
          message: 'AI 服务暂时不可用，可以先用普通搜索',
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
            message: 'AI 服务暂时不可用，可以先用普通搜索',
            retryable: true,
          },
        }
      }
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data !== '[DONE]') {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>
          if (parsed?.type === 'error') {
            clearTimeout(timer)
            const mapped = mapUpstreamEventError(parsed)
            await lineReader.cancel()
            controller.abort()
            return { kind: 'error', error: mapped }
          }
        } catch {
          /* 非法 JSON 交给 mapper 忽略 */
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
  persistTurn?: (payload: PersistTurnPayload) => Promise<void>
  /** 每轮结束后写一行 galrc_chat_usage（登录与游客都写）；失败由 service 记录日志，不阻断流。 */
  recordUsage?: (payload: ChatUsageRecord) => Promise<void>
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

/** 用量行的身份列：登录用户填 userId 与 conversationId，游客只填 guestKeyHash。 */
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

/**
 * 核心入口：校验、限流、并发锁、游客配额扣减、上游首行探测（含重试与上下文减半），
 * 然后返回 SSE Response。所有错误在写 SSE 头前都返回统一 JSON。
 */
export async function handleChatStream(
  ctx: StreamRequestContext,
): Promise<Response> {
  const { cfg, principal, requestId, conversationId } = ctx
  const startedAt = Date.now()
  const isGuest = principal.kind === 'guest'
  const userId = principal.kind === 'user' ? principal.userId : undefined

  if (!cfg.enabled || !cfg.host || !cfg.chatKey) {
    return chatErrorResponse(503, 'chat_disabled', 'AI 问答暂未开放', requestId)
  }

  const parsed = parseChatRequest(ctx.body, cfg)
  if (!parsed.ok) {
    const status = parsed.code === 'history_too_large' ? 413 : 400
    return chatErrorResponse(status, parsed.code, parsed.message, requestId)
  }

  // 4. 登录用户会话归属校验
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

  // 5. 限流（登录用户现有维度；游客 IP 分钟/日）
  if (principal.kind === 'user') {
    const retryAfter = await checkRateLimit(principal.userId, cfg)
    if (retryAfter !== null) {
      return chatErrorResponse(
        429,
        'user_rate_limited',
        `问得太快了，请 ${retryAfter} 秒后再试`,
        requestId,
        { 'retry-after': String(retryAfter) },
      )
    }
  } else {
    try {
      const rate = await checkGuestIpRateLimit(principal.ipHash, cfg)
      if (!rate.allowed) {
        return chatErrorResponse(
          429,
          'guest_ip_rate_limited',
          '今天提问次数较多，登录后可继续',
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
        '游客提问暂时不可用，登录后可继续',
        requestId,
      )
    }
  }

  // 6. 在途锁
  let acquired: boolean
  try {
    acquired =
      principal.kind === 'user'
        ? await acquireChatLock(principal.userId, requestId)
        : await acquireLockKvStrict(
            `chat:inflight:guest:${principal.browserId}`,
            requestId,
            90_000,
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
    return chatErrorResponse(409, 'busy', '上一个回答还在生成', requestId)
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

  // 7. 游客硬配额扣减（PostgreSQL 单条 upsert，原子）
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
      return chatErrorResponse(
        429,
        'guest_limit_reached',
        '游客提问次数已用完，登录或注册后可以继续',
        requestId,
        {},
        { limit: cfg.guestQuotaLimit, used: cfg.guestQuotaLimit },
      )
    }
    guestConsumed = true
  }

  // 通过门禁 1–7 后的每一轮都写 1 行用量（含 done / aborted / error）；
  // 以下 3 处是尚未进入 SSE 流的结束路径（流内结束在 buildStreamResponse 的 finalize 里写）。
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

  let history = parsed.history
  let contextRetryLeft = 1
  let attempt = 0

  try {
    while (true) {
      const result = await fetchUpstreamFirstLine({
        cfg,
        history,
        requestSignal: ctx.requestSignal,
      })

      if (result.kind === 'aborted') {
        await refundGuestOnce()
        await recordRoundUsage('aborted')
        await release()
        return new Response(null, { status: 499 })
      }

      if (result.kind === 'error') {
        const err = result.error
        if (err.contextTooLong && contextRetryLeft > 0) {
          const halved = halveHistory(history)
          if (halved.length < history.length) {
            history = halved
            contextRetryLeft--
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

      return buildStreamResponse({
        ctx,
        history,
        upstream: result,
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

function buildStreamResponse(input: {
  ctx: StreamRequestContext
  history: ChatMessage[]
  upstream: Extract<FetchUpstreamResult, { kind: 'response' }>
  startedAt: number
  release: () => Promise<void>
  guestUsed: number | null
  refundGuestOnce: () => Promise<void>
}): Response {
  const {
    ctx,
    history,
    upstream,
    startedAt,
    release,
    guestUsed,
    refundGuestOnce,
  } = input
  const { cfg, requestId, conversationId, principal } = ctx
  const userId = principal.kind === 'user' ? principal.userId : undefined
  const isGuest = principal.kind === 'guest'
  const mapper = new ChatStreamMapper({
    history,
    cfg,
    requestId,
    startedAt,
    redactToolArguments: isGuest,
  })

  let firstEventMs: number | null = null
  let firstTokenMs: number | null = null
  let sourceCount = 0
  let finishReason = 'stop'
  let doneReason: 'stop' | 'length' = 'stop'
  let promptTokens: number | undefined
  let completionTokens: number | undefined
  let errorCode: string | null = null
  let closed = false
  let finishLogged = false
  let emittedAnyEvent = false
  let doneEmitted = false
  let clientAborted = false
  let finalized = false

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
      finishReason,
      promptTokens,
      completionTokens,
      errorCode,
      elapsedMs: Date.now() - startedAt,
    })
  }

  const finalize = async () => {
    if (finalized) return
    finalized = true
    // 游客：扣减后未写出任何 SSE 事件就结束 → 退回 1 次（规格 §4.4）
    if (isGuest && !emittedAnyEvent) {
      await refundGuestOnce()
    }
    // 登录用户：done / aborted 时落库；error 不落库（规格 §2.6）
    if (userId && ctx.persistTurn && !errorCode) {
      if (doneEmitted || clientAborted) {
        const appended = mapper
          .getAppended()
          .map((item): PersistedAppendedMessage => {
            const out: PersistedAppendedMessage = {
              role: typeof item.role === 'string' ? item.role : '',
              content: typeof item.content === 'string' ? item.content : '',
            }
            if (item.tool_calls !== undefined) out.tool_calls = item.tool_calls
            if (item.tool_call_id !== undefined) {
              out.tool_call_id = item.tool_call_id as string | null
            }
            return out
          })
        const answer = mapper.getAnswer()
        const usage = mapper.getUsage()
        const sources = mapper.getSources()
        const finish: 'stop' | 'length' | 'aborted' = doneEmitted
          ? doneReason
          : 'aborted'
        try {
          await ctx.persistTurn({
            conversationId,
            requestId,
            userMessage: lastUserContent(history),
            appended,
            assistant:
              answer.trim() !== '' || sources.length > 0
                ? {
                    content: answer,
                    model: cfg.model,
                    finishReason: finish,
                    usage: usage ?? null,
                    sources: sources.length > 0 ? sources : null,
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
    // 用量明细：通过门禁的每一轮在结束时写 1 行（登录与游客；done / aborted / error 都写；
    // 风控拒掉的请求不进到这里）。写库失败由 recordUsageSafely 记日志，不改变响应。
    const recordedUsage = mapper.getUsage()
    const usagePrompt = recordedUsage?.promptTokens ?? null
    const usageCompletion = recordedUsage?.completionTokens ?? null
    const usageTotal =
      mapper.getTotalTokens() ??
      (usagePrompt !== null && usageCompletion !== null
        ? usagePrompt + usageCompletion
        : null)
    const usageFinish: ChatUsageFinishReason = doneEmitted
      ? doneReason
      : clientAborted
        ? 'aborted'
        : 'error'
    await recordUsageSafely(ctx, requestId, {
      ...usageIdentityOf(principal, conversationId),
      model: cfg.model,
      promptTokens: usagePrompt,
      completionTokens: usageCompletion,
      totalTokens: usageTotal,
      finishReason: usageFinish,
      createdAt: new Date(startedAt),
    })
    await release()
    finishLog()
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let totalTimedOut = false
      const totalTimer = setTimeout(() => {
        totalTimedOut = true
        upstream.abort()
      }, cfg.totalTimeoutMs)

      const onAbort = () => {
        clientAborted = true
        upstream.abort()
        void upstream.reader.cancel()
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
            finishReason = event.reason
            doneReason = event.reason
            doneEmitted = true
            if (event.usage) {
              promptTokens = event.usage.promptTokens
              completionTokens = event.usage.completionTokens
            }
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

      try {
        emit(mapper.handleData(upstream.firstDataLine))

        while (!closed && !mapper.isFinished()) {
          if (totalTimedOut) {
            emit([
              {
                type: 'error',
                code: 'upstream_timeout',
                message: '回答超时了，已停止生成',
                retryable: true,
                requestId,
              },
            ])
            break
          }
          let line: string | null
          try {
            const remainingTotal = Math.max(
              1,
              cfg.totalTimeoutMs - (Date.now() - startedAt),
            )
            const timeoutMs = Math.min(cfg.idleTimeoutMs, remainingTotal)
            line = await upstream.reader.readLine(timeoutMs)
          } catch (error) {
            if (ctx.requestSignal?.aborted || clientAborted) {
              clientAborted = true
              break
            }
            const isTimeout =
              totalTimedOut ||
              (error instanceof DOMException && error.name === 'TimeoutError')
            emit([
              {
                type: 'error',
                code: isTimeout ? 'upstream_timeout' : 'upstream_unavailable',
                message: isTimeout
                  ? '回答超时了，已停止生成'
                  : '回答中断了，请重试',
                retryable: true,
                requestId,
              },
            ])
            break
          }
          if (line === null) {
            emit(mapper.finishOnEof())
            break
          }
          if (!line.startsWith('data:')) continue
          const events = mapper.handleData(line.slice(5).trim())
          emit(events)
          if (mapper.isFinished()) break
        }
      } catch (error) {
        if (!closed && !ctx.requestSignal?.aborted) {
          emit([
            {
              type: 'error',
              code: 'internal_error',
              message: '出了点问题，请稍后再试',
              retryable: true,
              requestId,
            },
          ])
          errorCode = 'internal_error'
        }
        console.error(
          JSON.stringify({
            tag: 'chat',
            requestId,
            error: 'stream_relay_error',
            message: error instanceof Error ? error.message : String(error),
          }),
        )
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
        await upstream.reader.cancel().catch(() => {})
      }
    },
    cancel() {
      closed = true
      clientAborted = true
      upstream.abort()
      void upstream.reader.cancel()
      void finalize()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: buildSseHeaders(),
  })
}
