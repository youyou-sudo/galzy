import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { chatUsage } from '../../db/schema/chat'

/** 一轮提问的结束原因（与 galrc_chat_usage.finishReason 的 CHECK 一致）。 */
export type ChatUsageFinishReason = 'stop' | 'length' | 'aborted' | 'error'

/** 计入每日成功配额的结束原因（失败与主动取消不计入）。 */
export const SUCCESSFUL_FINISH_REASONS: readonly ChatUsageFinishReason[] = [
  'stop',
  'length',
]

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 86_400_000

/** 返回 Asia/Shanghai 时区当日 00:00:00 对应的 UTC Date（与统计页日界口径一致）。 */
export function startOfShanghaiDay(now: number = Date.now()): Date {
  const shifted = now + SHANGHAI_OFFSET_MS
  const dayStartShifted = Math.floor(shifted / DAY_MS) * DAY_MS
  return new Date(dayStartShifted - SHANGHAI_OFFSET_MS)
}

/** 距离下一个 Asia/Shanghai 零点还剩多少秒（至少 1 秒）。 */
export function secondsUntilNextShanghaiMidnight(
  now: number = Date.now(),
): number {
  const nextMidnightMs = startOfShanghaiDay(now).getTime() + DAY_MS
  return Math.max(1, Math.ceil((nextMidnightMs - now) / 1000))
}

/** 统计注册用户今日已成功的 AI 问答请求次数（仅统计 finishReason 为 stop/length）。 */
export async function countUserDailySuccessfulUsage(
  userId: string,
  now: number = Date.now(),
): Promise<number> {
  const dayStart = startOfShanghaiDay(now)
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(chatUsage)
    .where(
      and(
        eq(chatUsage.userId, userId),
        inArray(chatUsage.finishReason, ['stop', 'length']),
        gte(chatUsage.createdAt, dayStart),
      ),
    )
  return Number(rows[0]?.count ?? 0)
}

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
