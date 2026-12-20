import { db } from '../../db/client'
import { chatUsage } from '../../db/schema/chat'

/** 一轮提问的结束原因（与 galrc_chat_usage.finishReason 的 CHECK 一致）。 */
export type ChatUsageFinishReason = 'stop' | 'length' | 'aborted' | 'error'

/**
 * 写入 galrc_chat_usage 的一行（docs/chat-history-spec.md §2.8 / §15.1.1）。
 * 不存问题/回答文本、来源、原始 IP 或原始 browserId；游客只记 guestKeyHash。
 */
export type ChatUsageRecord = {
  userId: string | null
  guestKeyHash: string | null
  conversationId: string | null
  model: string
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  finishReason: ChatUsageFinishReason
  /** 请求受理时刻（提问发生时间），不是写行时刻。 */
  createdAt: Date
}

/**
 * 独立 INSERT（不绑会话落库事务）。会话在流式期间被删导致外键冲突时，
 * 降级为 conversationId = NULL 再写一次（规格 §2.8）。
 * 失败向上抛出，由调用方记 chat_usage_write_failed 日志，不影响已完成的响应。
 */
export async function recordChatUsage(input: ChatUsageRecord): Promise<void> {
  const row = {
    userId: input.userId,
    guestKeyHash: input.guestKeyHash,
    conversationId: input.conversationId,
    model: input.model.slice(0, 128),
    promptTokens: input.promptTokens,
    completionTokens: input.completionTokens,
    totalTokens: input.totalTokens,
    finishReason: input.finishReason,
    createdAt: input.createdAt,
  }
  try {
    await db.insert(chatUsage).values(row)
  } catch (error) {
    if (!row.conversationId) throw error
    await db.insert(chatUsage).values({ ...row, conversationId: null })
  }
}
