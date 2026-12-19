import { and, eq, sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { chatGuestQuota } from '../../db/schema/chat'
import { GuestQuotaUnavailableError } from './guest'

/**
 * 原子扣减游客硬配额（规格 §4.3）。返回扣减后的 `used`；已到上限返回 `null`。
 * 数据库故障统一抛 `GuestQuotaUnavailableError`（调用方转 503）。
 */
export async function consumeGuestQuota(
  browserId: string,
  ipHash: string,
  limit: number,
): Promise<number | null> {
  const effectiveLimit = Math.max(1, Math.floor(limit))
  try {
    const rows = await db
      .insert(chatGuestQuota)
      .values({ browserId, ipHash, used: 1 })
      .onConflictDoUpdate({
        target: [chatGuestQuota.browserId, chatGuestQuota.ipHash],
        set: {
          used: sql`${chatGuestQuota.used} + 1`,
          lastUsedAt: sql`now()`,
        },
        setWhere: sql`${chatGuestQuota.used} < ${effectiveLimit}`,
      })
      .returning({ used: chatGuestQuota.used })
    return rows[0]?.used ?? null
  } catch (error) {
    throw new GuestQuotaUnavailableError(
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** 写出任何 SSE 事件前失败时退回 1 次（规格 §4.4）。 */
export async function refundGuestQuota(
  browserId: string,
  ipHash: string,
): Promise<void> {
  try {
    await db
      .update(chatGuestQuota)
      .set({ used: sql`greatest(${chatGuestQuota.used} - 1, 0)` })
      .where(
        and(
          eq(chatGuestQuota.browserId, browserId),
          eq(chatGuestQuota.ipHash, ipHash),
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

export async function readGuestQuotaUsed(
  browserId: string,
  ipHash: string,
): Promise<number> {
  try {
    const rows = await db
      .select({ used: chatGuestQuota.used })
      .from(chatGuestQuota)
      .where(
        and(
          eq(chatGuestQuota.browserId, browserId),
          eq(chatGuestQuota.ipHash, ipHash),
        ),
      )
      .limit(1)
    return rows[0]?.used ?? 0
  } catch (error) {
    throw new GuestQuotaUnavailableError(
      error instanceof Error ? error.message : String(error),
    )
  }
}
