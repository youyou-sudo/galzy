import { and, eq, gte, sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { chatGuestQuota } from '../../db/schema/chat'
import { GuestQuotaUnavailableError } from './guest'
import { startOfShanghaiDay } from './usage'

/**
 * 原子扣减游客每日硬配额（按 Asia/Shanghai 日界重置，无需改表结构）。
 * 若该 (browserId, ipHash) 上次使用早于当日零点，则将 used 重置为 1；
 * 否则在未达上限时自增。返回扣减后的 `used`；今日已到上限返回 `null`。
 * 数据库故障统一抛 `GuestQuotaUnavailableError`（调用方转 503）。
 */
export async function consumeGuestQuota(
  browserId: string,
  ipHash: string,
  limit: number,
  now: number = Date.now(),
): Promise<number | null> {
  const effectiveLimit = Math.max(1, Math.floor(limit))
  const dayStart = startOfShanghaiDay(now)
  const nowDate = new Date(now)
  try {
    const rows = await db
      .insert(chatGuestQuota)
      .values({ browserId, ipHash, used: 1, firstUsedAt: nowDate, lastUsedAt: nowDate })
      .onConflictDoUpdate({
        target: [chatGuestQuota.browserId, chatGuestQuota.ipHash],
        set: {
          used: sql`case when ${chatGuestQuota.lastUsedAt} < ${dayStart} then 1 else ${chatGuestQuota.used} + 1 end`,
          lastUsedAt: nowDate,
        },
        setWhere: sql`${chatGuestQuota.lastUsedAt} < ${dayStart} or ${chatGuestQuota.used} < ${effectiveLimit}`,
      })
      .returning({ used: chatGuestQuota.used })
    return rows[0]?.used ?? null
  } catch (error) {
    throw new GuestQuotaUnavailableError(
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** 写出任何 SSE 事件前失败时退回 1 次（仅退回当日计数）。 */
export async function refundGuestQuota(
  browserId: string,
  ipHash: string,
  now: number = Date.now(),
): Promise<void> {
  const dayStart = startOfShanghaiDay(now)
  try {
    await db
      .update(chatGuestQuota)
      .set({ used: sql`greatest(${chatGuestQuota.used} - 1, 0)` })
      .where(
        and(
          eq(chatGuestQuota.browserId, browserId),
          eq(chatGuestQuota.ipHash, ipHash),
          gte(chatGuestQuota.lastUsedAt, dayStart),
        ),
      )
  } catch (error) {
    console.error(
      JSON.stringify({
        tag: 'chat',
        error: 'guest_quota_refund_failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

/** 读取游客今日（Asia/Shanghai）已使用次数；跨日未重置的旧记录按 0 返回。 */
export async function readGuestQuotaUsed(
  browserId: string,
  ipHash: string,
  now: number = Date.now(),
): Promise<number> {
  const dayStart = startOfShanghaiDay(now)
  try {
    const rows = await db
      .select({
        used: chatGuestQuota.used,
        lastUsedAt: chatGuestQuota.lastUsedAt,
      })
      .from(chatGuestQuota)
      .where(
        and(
          eq(chatGuestQuota.browserId, browserId),
          eq(chatGuestQuota.ipHash, ipHash),
        ),
      )
      .limit(1)
    const row = rows[0]
    if (!row || row.lastUsedAt < dayStart) return 0
    return row.used
  } catch (error) {
    throw new GuestQuotaUnavailableError(
      error instanceof Error ? error.message : String(error),
    )
  }
}
