import { afterEach, describe, expect, test } from 'bun:test'
import { autoTitle, cleanTitleInput, countGraphemes } from './conversations'
import {
  checkGuestIpRateLimit,
  GuestQuotaUnavailableError,
  hasBetterAuthCookie,
  hashGuestIp,
  isValidGuestId,
  resetGuestMemoryWindows,
  resolveBrowserId,
  shortKey,
} from './guest'
import {
  type ChatPrincipal,
  type GuestQuotaPort,
  getChatConfig,
  handleChatStream,
  type StreamRequestContext,
} from './service'
import { secondsUntilNextShanghaiMidnight, startOfShanghaiDay } from './usage'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  resetGuestMemoryWindows()
})

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

function guestConfig(overrides: Record<string, string> = {}) {
  return getChatConfig({
    CHAT_ENABLED: 'true',
    MEILISEARCH_HOST: 'http://meili.test',
    MEILISEARCH_MASTER: 'master-key',
    CHAT_MAX_RETRIES: '0',
    CHAT_RETRY_BASE_MS: '0',
    CHAT_GUEST_IP_PER_MIN: '1000',
    CHAT_GUEST_IP_DAILY_LIMIT: '1000',
    ...overrides,
  })
}

function guestPrincipal(
  suffix = 'one',
): Extract<ChatPrincipal, { kind: 'guest' }> {
  return {
    kind: 'guest',
    browserId: `browser-${suffix}`,
    ipHash: `ip-${suffix}`,
    guestKey: shortKey(`browser-${suffix}`),
    ipKey: shortKey(`ip-${suffix}`),
  }
}

const validBody = (conversationId = 'conv-0001') => ({
  conversationId,
  history: [{ role: 'user', content: '有没有时间循环题材的游戏' }],
})

describe('游客身份纯函数', () => {
  test('cookie 中的浏览器 ID 校验与回落', () => {
    const valid = '11111111-1111-4111-8111-111111111111'
    expect(isValidGuestId(valid)).toBe(true)
    expect(isValidGuestId('not-a-uuid')).toBe(false)
    expect(isValidGuestId('11111111-1111-1111-8111-111111111111')).toBe(false)
    expect(resolveBrowserId(`a=b; galzy_guest_id=${valid}`)).toBe(valid)
    const fallback = resolveBrowserId(null)
    expect(fallback.startsWith('ephemeral:')).toBe(true)
    expect(fallback.length).toBeGreaterThan(20)
  })

  test('better-auth cookie 识别与 ip 哈希', () => {
    expect(hasBetterAuthCookie('a=b; better-auth.session_token=xyz')).toBe(true)
    expect(
      hasBetterAuthCookie('a=b; __Secure-better-auth.session_token=xyz'),
    ).toBe(true)
    expect(hasBetterAuthCookie('a=b; galzy_guest_id=xxx')).toBe(false)
    expect(hashGuestIp('1.2.3.4', 'salt')).toHaveLength(64)
    expect(hashGuestIp('1.2.3.4', 'salt')).toBe(hashGuestIp('1.2.3.4', 'salt'))
    expect(hashGuestIp('1.2.3.5', 'salt')).not.toBe(
      hashGuestIp('1.2.3.4', 'salt'),
    )
    expect(shortKey('browser-x')).toHaveLength(16)
  })
})

describe('会话标题工具（N4）', () => {
  test('自动标题最多 30 个字形，截断时末位为省略号', () => {
    expect(autoTitle('短问题')).toBe('短问题')
    const long = '一'.repeat(35)
    const title = autoTitle(long)
    expect(Array.from(title)).toHaveLength(30)
    expect(title.endsWith('…')).toBe(true)
    expect(title).toBe(`${'一'.repeat(29)}…`)
  })

  test('重命名标题清洗：去控制字符、trim、字形计数', () => {
    expect(cleanTitleInput('  标题\u0000\u001f  ')).toBe('标题')
    expect(countGraphemes('一'.repeat(60))).toBe(60)
    expect(countGraphemes('一'.repeat(61))).toBe(61)
  })
})

describe('配置默认值（每分钟 50、注册用户每日 150 次成功请求）', () => {
  test('默认 CHAT_RATE_LIMIT_PER_MIN=50、CHAT_RATE_LIMIT_PER_DAY=150、CHAT_GUEST_IP_PER_MIN=50、游客配额 20', () => {
    const cfg = getChatConfig({})
    expect(cfg.rateLimitPerMin).toBe(50)
    expect(cfg.rateLimitPerDay).toBe(150)
    expect(cfg.guestIpPerMin).toBe(50)
    expect(cfg.guestIpDailyLimit).toBe(60)
    expect(cfg.guestQuotaLimit).toBe(20)
    expect(cfg.guestEnabled).toBe(true)
  })

  test('Asia/Shanghai 日界计算与注册用户每日 150 次成功请求限额', async () => {
    // 2026-01-02 01:00:00+08:00 === 2026-01-01 17:00:00Z
    const now = Date.UTC(2026, 0, 1, 17, 0, 0)
    expect(startOfShanghaiDay(now).toISOString()).toBe(
      '2026-01-01T16:00:00.000Z',
    )
    expect(secondsUntilNextShanghaiMidnight(now)).toBe(23 * 3600)

    const cfg = getChatConfig({
      CHAT_ENABLED: 'true',
      CHAT_API_BASE: 'https://llm.test/v1',
      CHAT_API_KEY: 'sk-test',
    })
    const blocked = await handleChatStream({
      principal: { kind: 'user', userId: 'u-daily-cap' },
      requestId: 'req-cap-150',
      conversationId: 'conv_12345678',
      body: {
        conversationId: 'conv_12345678',
        history: [{ role: 'user', content: '你好' }],
      },
      cfg,
      checkConversationOwnership: async () => true,
      countUserDailySuccess: async () => 150,
    })
    expect(blocked.status).toBe(429)
    const payload = (await blocked.json()) as {
      code: string
      limit: number
      used: number
    }
    expect(payload.code).toBe('user_daily_limit_reached')
    expect(payload.limit).toBe(150)
    expect(payload.used).toBe(150)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  test('默认 IP 每分钟 50：第 50 次放行、第 51 次拒绝（G6）', async () => {
    const cfg = getChatConfig({})
    const now = Date.UTC(2026, 0, 1, 0, 0, 10)
    const ipHash = `rate-default50-${Math.random()}`
    for (let i = 0; i < 50; i++) {
      expect((await checkGuestIpRateLimit(ipHash, cfg, now)).allowed).toBe(true)
    }
    const blocked = await checkGuestIpRateLimit(ipHash, cfg, now)
    expect(blocked.allowed).toBe(false)
    if (!blocked.allowed) expect(blocked.retryAfter).toBe(50)
  })
})

describe('游客 IP 维度限流（Redis 未启用时进程内固定窗口）', () => {
  test('同一 IP 每分钟第 11 次被拒并返回剩余秒数', async () => {
    const cfg = { guestIpPerMin: 10, guestIpDailyLimit: 1000 }
    const now = Date.UTC(2026, 0, 1, 0, 0, 10)
    const ipHash = `rate-min-${Math.random()}`
    for (let i = 0; i < 10; i++) {
      const res = await checkGuestIpRateLimit(ipHash, cfg, now)
      expect(res.allowed).toBe(true)
    }
    const blocked = await checkGuestIpRateLimit(ipHash, cfg, now)
    expect(blocked.allowed).toBe(false)
    if (!blocked.allowed) {
      expect(blocked.retryAfter).toBe(50)
    }
  })

  test('同一 IP 的 UTC 日上限：超限返回到下一个 UTC 0 点的秒数', async () => {
    const cfg = { guestIpPerMin: 100, guestIpDailyLimit: 2 }
    const now = Date.UTC(2026, 0, 1, 12, 0, 0)
    const ipHash = `rate-day-${Math.random()}`
    expect((await checkGuestIpRateLimit(ipHash, cfg, now)).allowed).toBe(true)
    expect((await checkGuestIpRateLimit(ipHash, cfg, now)).allowed).toBe(true)
    const blocked = await checkGuestIpRateLimit(ipHash, cfg, now)
    expect(blocked.allowed).toBe(false)
    if (!blocked.allowed) expect(blocked.retryAfter).toBe(12 * 3600)
  })
})

describe('handleChatStream 游客限额与失败退回', () => {
  test('第 20 次成功并带 done.guestQuota，第 21 次 429 guest_limit_reached（带次日零点 Retry-After）', async () => {
    const cfg = guestConfig()
    let used = 0
    const refunds: number[] = []
    const quota: GuestQuotaPort = {
      async consume(limit) {
        if (used >= limit) return null
        used += 1
        return used
      },
      async refund() {
        refunds.push(used)
        used = Math.max(0, used - 1)
      },
    }
    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '答' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch

    const principal = guestPrincipal('quota')
    for (let i = 1; i <= 20; i++) {
      const res = await handleChatStream({
        principal,
        requestId: `r${i}`,
        conversationId: 'conv-0001',
        body: validBody(),
        cfg,
        guestQuota: quota,
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      const done = text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => JSON.parse(l.slice(6)))
        .find((e) => e.type === 'done')
      expect(done.guestQuota).toEqual({
        limit: 20,
        used: i,
        remaining: 20 - i,
      })
    }
    expect(used).toBe(20)

    const rejected = await handleChatStream({
      principal,
      requestId: 'r21',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: quota,
    })
    expect(rejected.status).toBe(429)
    expect(Number(rejected.headers.get('retry-after'))).toBeGreaterThan(0)
    const body = (await rejected.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      code: 'guest_limit_reached',
      limit: 20,
      used: 20,
    })
    expect(typeof body.requestId).toBe('string')
    expect(refunds).toEqual([])
  })

  test('默认配置下（每分钟 50）连续 20 次成功、第 21 次 guest_limit_reached（G2 / B1）', async () => {
    const cfg = getChatConfig({
      CHAT_ENABLED: 'true',
      MEILISEARCH_HOST: 'http://meili.test',
      MEILISEARCH_MASTER: 'master-key',
      CHAT_MAX_RETRIES: '0',
      CHAT_RETRY_BASE_MS: '0',
    })
    let used = 0
    const quota: GuestQuotaPort = {
      async consume(limit) {
        if (used >= limit) return null
        used += 1
        return used
      },
      async refund() {},
    }
    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '答' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const principal = guestPrincipal(`default-${Math.random()}`)
    for (let i = 1; i <= 20; i++) {
      const res = await handleChatStream({
        principal,
        requestId: `rd${i}`,
        conversationId: 'conv-0001',
        body: validBody(),
        cfg,
        guestQuota: quota,
      })
      expect(res.status).toBe(200)
      await res.text()
    }
    const rejected = await handleChatStream({
      principal,
      requestId: 'rd21',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: quota,
    })
    expect(rejected.status).toBe(429)
    expect(await rejected.json()).toMatchObject({
      code: 'guest_limit_reached',
      limit: 20,
      used: 20,
    })
  })

  test('登录用户不消耗游客配额', async () => {
    const cfg = guestConfig()
    let consumed = 0
    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '答' }, finish_reason: 'stop' }] })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: {
        async consume() {
          consumed += 1
          return 1
        },
        async refund() {},
      },
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('guestQuota')
    expect(consumed).toBe(0)
  })

  test('首个 SSE 事件写出前上游失败 → 退回 1 次；已写出事件后失败不退回', async () => {
    const cfg = guestConfig()
    let used = 0
    let refundCalls = 0
    const quota: GuestQuotaPort = {
      async consume(limit) {
        if (used >= limit) return null
        used += 1
        return used
      },
      async refund() {
        refundCalls += 1
        used = Math.max(0, used - 1)
      },
    }
    globalThis.fetch = (async () =>
      new Response('bad gateway', { status: 502 })) as unknown as typeof fetch
    const failed = await handleChatStream({
      principal: guestPrincipal('refund'),
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: quota,
    })
    expect(failed.status).toBe(502)
    expect(refundCalls).toBe(1)
    expect(used).toBe(0)

    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '部分' } }] })}\n\n`,
        `data: ${JSON.stringify({ type: 'error', error: { type: 'transport_error' } })}\n\n`,
      ])) as unknown as typeof fetch
    const partial = await handleChatStream({
      principal: guestPrincipal('partial'),
      requestId: 'r2',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: quota,
    })
    expect(partial.status).toBe(200)
    await partial.text()
    expect(refundCalls).toBe(1)
    expect(used).toBe(1)
  })

  test('前置门禁被拒（400）不计次；配额存储故障返回 503 不静默放行', async () => {
    const cfg = guestConfig()
    let consumed = 0
    const quota: GuestQuotaPort = {
      async consume() {
        consumed += 1
        return 1
      },
      async refund() {},
    }
    const bad = await handleChatStream({
      principal: guestPrincipal('bad'),
      requestId: 'r1',
      conversationId: 'bad id!',
      body: validBody('bad id!'),
      cfg,
      guestQuota: quota,
    })
    expect(bad.status).toBe(400)
    expect(consumed).toBe(0)

    globalThis.fetch = realFetch
    const down = await handleChatStream({
      principal: guestPrincipal('down'),
      requestId: 'r2',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: {
        async consume() {
          throw new GuestQuotaUnavailableError('db down')
        },
        async refund() {},
      },
    })
    expect(down.status).toBe(503)
    expect(await down.json()).toMatchObject({ code: 'guest_quota_unavailable' })
  })

  test('游客路径 tool_call_unresolved 日志只记长度与哈希，不输出参数原文', async () => {
    const cfg = guestConfig()
    const warnings: string[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    }
    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    function: {
                      name: '_meiliSearchProgress',
                      arguments:
                        '{"call_id":"c1","function_parameters":"{\\"q\\":\\"SECRET_QUERY_TEXT',
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    try {
      const res = await handleChatStream({
        principal: guestPrincipal('redact'),
        requestId: 'r-redact',
        conversationId: 'conv-0001',
        body: validBody(),
        cfg,
        guestQuota: {
          async consume() {
            return 1
          },
          async refund() {},
        },
      })
      expect(res.status).toBe(200)
      await res.text()
    } finally {
      console.warn = realWarn
    }
    const warnLine = warnings.find((w) => w.includes('tool_call_unresolved'))
    expect(warnLine).toBeTruthy()
    expect(warnLine).toContain('argumentsLength')
    expect(warnLine).not.toContain('SECRET_QUERY_TEXT')
  })

  test('登录用户会话归属校验失败 → 404 conversation_not_found，不调上游', async () => {
    const cfg = guestConfig()
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls += 1
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-other',
      body: validBody('conv-other'),
      cfg,
      checkConversationOwnership: async () => false,
    })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'conversation_not_found' })
    expect(fetchCalls).toBe(0)
  })

  test('登录用户 done 落库经 persistTurn 回调传入 assistant/sources/usage', async () => {
    const cfg = guestConfig()
    globalThis.fetch = (async () =>
      sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 't1',
                    function: {
                      name: '_meiliSearchSources',
                      arguments: JSON.stringify({
                        call_id: 'c1',
                        sources: [
                          { id: 'v9', titles_obj: [], olang: 'ja', rating: 8 },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: { content: '推荐' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const persisted: Array<Record<string, unknown>> = []
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      checkConversationOwnership: async () => true,
      persistTurn: async (payload) => {
        persisted.push(payload as unknown as Record<string, unknown>)
      },
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({
      conversationId: 'conv-0001',
      userMessage: '有没有时间循环题材的游戏',
      assistant: {
        content: '推荐',
        model: cfg.model,
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 3 },
      },
    })
    const sources = (persisted[0].assistant as { sources: unknown[] }).sources
    expect(sources).toHaveLength(1)
  })
})
