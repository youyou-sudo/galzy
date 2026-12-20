import { createHash, createHmac } from 'node:crypto'
import { incrKvStrict } from '../../libs/redis/kv'
import type { ChatConfig } from './service'

/** 游客身份 cookie（见 docs/chat-history-spec.md §3.1）。 */
export const GUEST_ID_COOKIE = 'galzy_guest_id'

export const GUEST_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isValidGuestId(
  value: string | null | undefined,
): value is string {
  return typeof value === 'string' && GUEST_ID_RE.test(value)
}

export function parseCookieHeader(cookie: string | null): Map<string, string> {
  const out = new Map<string, string>()
  if (!cookie) return out
  for (const part of cookie.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const name = part.slice(0, index).trim()
    if (!name) continue
    out.set(name, part.slice(index + 1).trim())
  }
  return out
}

export function hasBetterAuthCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false
  return /(?:^|;\s*)(?:__Secure-)?better-auth\./.test(cookieHeader)
}

/**
 * 只认 cookie 里的浏览器 ID；缺失或不合法时为每次请求一个新的 `ephemeral:<uuid>`
 * （规格 §3.2：不接受请求体里的浏览器 ID 字段）。
 */
export function resolveBrowserId(cookieHeader: string | null): string {
  const raw = parseCookieHeader(cookieHeader).get(GUEST_ID_COOKIE)
  if (isValidGuestId(raw)) return raw
  return `ephemeral:${crypto.randomUUID()}`
}

export function hashGuestIp(ip: string, salt: string): string {
  return createHmac('sha256', salt).update(ip).digest('hex')
}

export function fullKey(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function shortKey(value: string): string {
  return fullKey(value).slice(0, 16)
}

export class GuestQuotaUnavailableError extends Error {
  constructor(message = 'guest quota store unavailable') {
    super(message)
    this.name = 'GuestQuotaUnavailableError'
  }
}

// ============================================================
// IP 维度限流（规格 §4.1 / §4.6）
// Redis 已启用：走 incrKvStrict，失败抛 GuestQuotaUnavailableError（不静默放行）。
// Redis 未启用（开发模式）：进程内固定窗口 Map，上限 10000 键，超限淘汰最旧。
// ============================================================

type MemoryWindow = { count: number; expiresAt: number }
const memoryWindows = new Map<string, MemoryWindow>()
const MEMORY_WINDOW_CAP = 10_000

function incrMemoryWindow(key: string, ttlSec: number, now: number): number {
  const existing = memoryWindows.get(key)
  if (existing && existing.expiresAt > now) {
    existing.count += 1
    return existing.count
  }
  if (memoryWindows.size >= MEMORY_WINDOW_CAP) {
    const oldest = memoryWindows.keys().next().value
    if (oldest !== undefined) memoryWindows.delete(oldest)
  }
  memoryWindows.set(key, { count: 1, expiresAt: now + ttlSec * 1000 })
  return 1
}

export type GuestIpRateResult =
  { allowed: true } | { allowed: false; retryAfter: number }

/**
 * 游客 IP 维度固定窗口限流：先分钟、后 UTC 日。
 * Redis 已启用但操作失败时抛 `GuestQuotaUnavailableError`。
 */
export async function checkGuestIpRateLimit(
  ipHash: string,
  cfg: Pick<ChatConfig, 'guestIpDailyLimit' | 'guestIpPerMin'>,
  now: number = Date.now(),
): Promise<GuestIpRateResult> {
  const minuteWindow = Math.floor(now / 60_000)
  const minuteKey = `chat:guest:rl:ip:min:${ipHash}:${minuteWindow}`
  const day = new Date(now).toISOString().slice(0, 10)
  const dayKey = `chat:guest:rl:ip:day:${ipHash}:${day}`

  let minuteCount: number
  let dayCount: number
  try {
    const min = await incrKvStrict(minuteKey, 60)
    if (min === null) {
      minuteCount = incrMemoryWindow(minuteKey, 60, now)
      dayCount = incrMemoryWindow(dayKey, 86_400, now)
    } else {
      minuteCount = min
      const dayVal = await incrKvStrict(dayKey, 86_400)
      dayCount = dayVal ?? incrMemoryWindow(dayKey, 86_400, now)
    }
  } catch (error) {
    throw new GuestQuotaUnavailableError(
      error instanceof Error ? error.message : String(error),
    )
  }

  if (minuteCount > cfg.guestIpPerMin) {
    const elapsedSec = Math.floor((now % 60_000) / 1000)
    return { allowed: false, retryAfter: Math.max(1, 60 - elapsedSec) }
  }
  if (dayCount > cfg.guestIpDailyLimit) {
    const nextMidnight = Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((nextMidnight - now) / 1000)),
    }
  }
  return { allowed: true }
}

/** 仅供测试：清空进程内窗口。 */
export function resetGuestMemoryWindows(): void {
  memoryWindows.clear()
}
