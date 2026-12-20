import type { ChatMessage } from './service'

/**
 * 默认自动压缩上下文的阈值：300K tokens（300,000）。
 * 未达到阈值前完整保留全部对话消息、不做截断；达到或超过阈值时自动将较早轮次
 * 压缩为紧凑摘要，保留最近对话轮次，避免“请求内容过长”或上游上下文溢出。
 */
export const DEFAULT_CONTEXT_COMPRESS_TOKENS = 300_000
/** 压缩后目标保留的尾部原始消息预算（留足余量，避免下一轮立刻再次触发压缩）。 */
export const TARGET_RECENT_TAIL_TOKENS = 80_000
/** 单条极端超长消息的兜底上限（保留首尾核心内容，防止单条超过 300K）。 */
const SINGLE_MESSAGE_MAX_TOKENS = 240_000

const CJK_RE =
  /[\u2E80-\u2FFF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/g

/**
 * 快速估算文本 token 数：
 * - 中日韩字符约 1 字 ≈ 1 token（主流 BPE 分词器在 0.6~1.1 之间，取 1 保守安全）；
 * - 其余 ASCII / 代码 / JSON 约 3.5 字符 ≈ 1 token。
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  const cjkMatches = text.match(CJK_RE)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const otherCount = Math.max(0, text.length - cjkCount)
  return Math.ceil(cjkCount + otherCount / 3.5)
}

/** 估算单条消息（含 tool_calls / tool_call_id 结构开销）的 token 数。 */
export function estimateMessageTokens(msg: ChatMessage): number {
  let total = 6 + estimateTextTokens(msg.content ?? '')
  if (msg.tool_calls && msg.tool_calls.length > 0) {
    try {
      total += estimateTextTokens(JSON.stringify(msg.tool_calls))
    } catch {
      total += 32
    }
  }
  if (msg.tool_call_id) {
    total += estimateTextTokens(msg.tool_call_id)
  }
  return total
}

/** 估算整个消息数组的 token 总数。 */
export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let sum = 0
  for (const msg of messages) {
    sum += estimateMessageTokens(msg)
  }
  return sum
}

/** 单条消息极端超过上限时保留首尾并标注省略。 */
function clampSingleMessageContent(content: string, maxTokens: number): string {
  const tokens = estimateTextTokens(content)
  if (tokens <= maxTokens || maxTokens <= 0) return content
  const ratio = maxTokens / tokens
  const targetChars = Math.max(200, Math.floor(content.length * ratio * 0.92))
  const headChars = Math.floor(targetChars * 0.7)
  const tailChars = Math.max(0, targetChars - headChars)
  return `${content.slice(0, headChars)}\n\n…（中间过长内容已自动折叠）…\n\n${content.slice(content.length - tailChars)}`
}

/** 按 user 消息起点把历史切分为完整轮次（每轮以 user 开头）。 */
function splitIntoTurns(messages: ChatMessage[]): ChatMessage[][] {
  const turns: ChatMessage[][] = []
  let current: ChatMessage[] = []
  for (const msg of messages) {
    if (msg.role === 'user' && current.length > 0) {
      turns.push(current)
      current = [msg]
    } else {
      current.push(msg)
    }
  }
  if (current.length > 0) turns.push(current)
  return turns
}

/**
 * 确定性摘要兜底（不依赖网络或当大模型摘要失败时使用）：
 * 提取旧轮次中的用户提问与助手核心结论，丢弃体积庞大的中间 tool JSON。
 */
export function buildDeterministicSummary(
  olderMessages: ChatMessage[],
  maxSummaryTokens = 8_000,
): string {
  const lines: string[] = []
  for (const msg of olderMessages) {
    if (msg.role === 'tool') continue
    const raw = (msg.content ?? '').trim()
    if (!raw) continue
    const compact = raw.replace(/\s+/g, ' ')
    const snippet = compact.length > 400 ? `${compact.slice(0, 400)}…` : compact
    const prefix = msg.role === 'user' ? '用户' : '助手'
    lines.push(`- ${prefix}：${snippet}`)
  }
  let joined = lines.join('\n')
  if (estimateTextTokens(joined) > maxSummaryTokens) {
    joined = clampSingleMessageContent(joined, maxSummaryTokens)
  }
  return joined || '（前序对话包含多轮站内检索与讨论）'
}

export type SummarizerFn = (
  olderMessages: ChatMessage[],
  signal?: AbortSignal,
) => Promise<string | null>

export function resolveCompletionsEndpoint(apiBase: string): string {
  const clean = apiBase.trim().replace(/\/+$/, '')
  if (clean.endsWith('/chat/completions')) return clean
  return `${clean}/chat/completions`
}

/** 调用当前对话大模型把较早历史压缩为结构化摘要；失败时返回 null 交由确定性摘要兜底。 */
export async function summarizeWithLlm(options: {
  apiBase: string
  apiKey: string
  model: string
  olderMessages: ChatMessage[]
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<string | null> {
  const {
    apiBase,
    apiKey,
    model,
    olderMessages,
    signal,
    timeoutMs = 20_000,
  } = options
  if (!apiBase || !apiKey) return null

  const digestSource = buildDeterministicSummary(olderMessages, 24_000)
  if (!digestSource.trim()) return null

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal

  try {
    const res = await fetch(resolveCompletionsEndpoint(apiBase), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        stream: false,
        temperature: 0.1,
        max_tokens: 2000,
        messages: [
          {
            role: 'system',
            content:
              '你是对话上下文压缩器。请将给定的前序对话浓缩为精炼的简体中文摘要，保留：1) 用户的核心需求与偏好/排雷条件；2) 已提及或推荐过的游戏名、会社、标签及对应 ID/关键事实；3) 已达成的结论与尚未解决的问题。直接输出摘要要点，不要寒暄。',
          },
          {
            role: 'user',
            content: digestSource,
          },
        ],
      }),
      signal: combinedSignal,
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>
    }
    const content = data?.choices?.[0]?.message?.content
    return typeof content === 'string' && content.trim() ? content.trim() : null
  } catch {
    return null
  }
}

export type CompressContextResult = {
  history: ChatMessage[]
  compressed: boolean
  beforeTokens: number
  afterTokens: number
}

/**
 * 当上下文估算达到或超过 thresholdTokens（默认 300,000 tokens）时自动压缩：
 * - 未达阈值（且 force !== true）：原样返回，不裁剪任何消息或字符；
 * - 达到阈值（或上游报上下文超限触发 force=true）：
 *   保留最近轮次（约 80K tokens 以内，且至少保留最后一轮用户提问），
 *   将更早轮次通过大模型（或确定性兜底）压缩成一对摘要背景消息。
 */
export async function compressContextIfNeeded(options: {
  history: ChatMessage[]
  thresholdTokens?: number
  targetTailTokens?: number
  force?: boolean
  summarizer?: SummarizerFn
  signal?: AbortSignal
}): Promise<CompressContextResult> {
  const threshold = Math.max(
    1_000,
    options.thresholdTokens ?? DEFAULT_CONTEXT_COMPRESS_TOKENS,
  )
  const targetTail = Math.min(
    Math.floor(threshold * 0.5),
    options.targetTailTokens ?? TARGET_RECENT_TAIL_TOKENS,
  )

  // 确保开头为 user
  let normalized = [...options.history]
  while (normalized.length > 0 && normalized[0].role !== 'user') {
    normalized = normalized.slice(1)
  }

  const beforeTokens = estimateMessagesTokens(normalized)
  if (!options.force && beforeTokens < threshold) {
    return {
      history: normalized,
      compressed: false,
      beforeTokens,
      afterTokens: beforeTokens,
    }
  }

  const turns = splitIntoTurns(normalized)
  if (turns.length <= 1) {
    // 只有单轮对话却超限：对单条超长文本做首尾保留折叠
    const clamped = normalized.map((m) => ({
      ...m,
      content: clampSingleMessageContent(
        m.content,
        Math.min(SINGLE_MESSAGE_MAX_TOKENS, Math.floor(threshold * 0.8)),
      ),
    }))
    const afterTokens = estimateMessagesTokens(clamped)
    return {
      history: clamped,
      compressed: afterTokens < beforeTokens,
      beforeTokens,
      afterTokens,
    }
  }

  // 从最后一轮往前挑保留的完整轮次（至少保留最后一轮）
  const keptTurns: ChatMessage[][] = []
  let tailTokens = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i].map((m) => ({
      ...m,
      content: clampSingleMessageContent(
        m.content,
        Math.min(SINGLE_MESSAGE_MAX_TOKENS, Math.floor(threshold * 0.65)),
      ),
    }))
    const turnTokens = estimateMessagesTokens(turn)
    if (keptTurns.length === 0) {
      keptTurns.unshift(turn)
      tailTokens += turnTokens
      continue
    }
    // force 模式下至少压缩掉最早的一半轮次
    if (options.force && i < Math.ceil(turns.length / 2)) {
      break
    }
    if (tailTokens + turnTokens > targetTail) {
      break
    }
    keptTurns.unshift(turn)
    tailTokens += turnTokens
  }

  const cutTurnCount = turns.length - keptTurns.length
  if (cutTurnCount <= 0) {
    const afterTokens = estimateMessagesTokens(keptTurns.flat())
    return {
      history: keptTurns.flat(),
      compressed: afterTokens < beforeTokens,
      beforeTokens,
      afterTokens,
    }
  }

  const olderMessages = turns.slice(0, cutTurnCount).flat()
  let summaryText: string | null = null
  if (options.summarizer) {
    summaryText = await options
      .summarizer(olderMessages, options.signal)
      .catch(() => null)
  }
  if (!summaryText) {
    summaryText = buildDeterministicSummary(olderMessages)
  }

  const summaryPair: ChatMessage[] = [
    {
      role: 'user',
      content: `【前序对话自动压缩摘要】\n${summaryText}`,
    },
    {
      role: 'assistant',
      content: '已了解前序对话的上下文摘要，请继续。',
    },
  ]

  const nextHistory = [...summaryPair, ...keptTurns.flat()]
  const afterTokens = estimateMessagesTokens(nextHistory)
  return {
    history: nextHistory,
    compressed: true,
    beforeTokens,
    afterTokens,
  }
}
