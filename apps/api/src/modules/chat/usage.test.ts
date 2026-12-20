import { afterEach, describe, expect, test } from 'bun:test'
import { fullKey, resetGuestMemoryWindows, shortKey } from './guest'
import {
  type ChatPrincipal,
  type GuestQuotaPort,
  getChatConfig,
  handleChatStream,
} from './service'
import type { ChatUsageRecord } from './usage'

/**
 * 用量明细（galrc_chat_usage）的无 DB 单测：只验证 service 层的结束方式映射、
 * 游客哈希、token 取值与「写库抛错不影响对话流」。真实 INSERT 见 usage.db.test.ts。
 */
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

function testConfig(overrides: Record<string, string> = {}) {
  return getChatConfig({
    CHAT_ENABLED: 'true',
    MEILISEARCH_HOST: 'http://meili.test',
    MEILISEARCH_MASTER: 'master-key',
    CHAT_MODEL: 'usage-unit-model',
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

function memoryQuota(): GuestQuotaPort & { used: () => number } {
  let used = 0
  return {
    async consume(limit) {
      if (used >= limit) return null
      used += 1
      return used
    },
    async refund() {
      used = Math.max(0, used - 1)
    },
    used: () => used,
  }
}

const validBody = (conversationId = 'conv-0001') => ({
  conversationId,
  history: [{ role: 'user', content: '有没有时间循环题材的游戏' }],
})

const upstreamChunk = (payload: Record<string, unknown>) =>
  `data: ${JSON.stringify(payload)}\n\n`

describe('galrc_chat_usage 写入回调（service 层，无 DB）', () => {
  test('模拟写库抛错：对话流照常 done，只记 chat_usage_write_failed 日志', async () => {
    const cfg = testConfig()
    const errors: string[] = []
    const realError = console.error
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    }
    const records: ChatUsageRecord[] = []
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '答' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    try {
      const res = await handleChatStream({
        principal: { kind: 'user', userId: 'u1' },
        requestId: 'r-usage-fail',
        conversationId: 'conv-0001',
        body: validBody(),
        cfg,
        checkConversationOwnership: async () => true,
        recordUsage: async (payload) => {
          records.push(payload)
          throw new Error('db down')
        },
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).toContain('"type":"done"')
      expect(text).toContain('"promptTokens":10')
      expect(text).toContain('"completionTokens":3')
    } finally {
      console.error = realError
    }
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      userId: 'u1',
      finishReason: 'stop',
      promptTokens: 10,
      completionTokens: 3,
      totalTokens: 13,
    })
    const line = errors.find((e) => e.includes('chat_usage_write_failed'))
    expect(line).toBeTruthy()
    expect(line).toContain('r-usage-fail')
  })

  test('游客 done：guestKeyHash 为 sha256(browserId) 全 64 位、userId/conversationId 为 NULL、token 与 done.usage 一致', async () => {
    const cfg = testConfig()
    const principal = guestPrincipal('done')
    const records: ChatUsageRecord[] = []
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '答' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal,
      requestId: 'r-guest-done',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: memoryQuota(),
      recordUsage: async (payload) => {
        records.push(payload)
      },
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(records).toHaveLength(1)
    const record = records[0]
    expect(record.userId).toBeNull()
    expect(record.conversationId).toBeNull()
    expect(record.guestKeyHash).toBe(fullKey(principal.browserId))
    expect(record.guestKeyHash).toHaveLength(64)
    expect(record).toMatchObject({
      model: cfg.model,
      promptTokens: 10,
      completionTokens: 3,
      totalTokens: 13,
      finishReason: 'stop',
    })
    expect(record.createdAt).toBeInstanceOf(Date)
  })

  test('usage 缺失：仍写一行，三个 token 列为 NULL（不写成 0），finishReason=stop', async () => {
    const cfg = testConfig()
    const records: ChatUsageRecord[] = []
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '答' }, finish_reason: 'stop' }],
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-no-usage',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      checkConversationOwnership: async () => true,
      recordUsage: async (payload) => {
        records.push(payload)
      },
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      finishReason: 'stop',
    })
  })

  test('finish_reason=length → finishReason=length；上游单独给 total_tokens 时取上游值', async () => {
    const cfg = testConfig()
    const records: ChatUsageRecord[] = []
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '答' }, finish_reason: 'length' }],
          usage: { total_tokens: 42 },
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-length',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      checkConversationOwnership: async () => true,
      recordUsage: async (payload) => {
        records.push(payload)
      },
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      promptTokens: null,
      completionTokens: null,
      totalTokens: 42,
      finishReason: 'length',
    })
  })

  test('客户端中止：finishReason=aborted，已收到的 usage 仍记入行', async () => {
    const cfg = testConfig()
    const records: ChatUsageRecord[] = []
    const abortController = new AbortController()
    const encoder = new TextEncoder()
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              upstreamChunk({
                choices: [{ delta: { content: '部分' } }],
                usage: { prompt_tokens: 7, completion_tokens: 2 },
              }),
            ),
          )
          // 保持打开，等待客户端中止
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-abort',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      requestSignal: abortController.signal,
      checkConversationOwnership: async () => true,
      recordUsage: async (payload) => {
        records.push(payload)
      },
    })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('"delta"')
    abortController.abort()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
    }
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      finishReason: 'aborted',
      promptTokens: 7,
      completionTokens: 2,
      totalTokens: 9,
    })
  })

  test('通过门禁后上游失败：游客配额退回但仍写一行 finishReason=error，token 为 NULL', async () => {
    const cfg = testConfig()
    const quota = memoryQuota()
    const principal = guestPrincipal('upstream-502')
    const records: ChatUsageRecord[] = []
    globalThis.fetch = (async () =>
      new Response('bad gateway', { status: 502 })) as unknown as typeof fetch
    const res = await handleChatStream({
      principal,
      requestId: 'r-upstream-error',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: quota,
      recordUsage: async (payload) => {
        records.push(payload)
      },
    })
    expect(res.status).toBe(502)
    expect(quota.used()).toBe(0)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      userId: null,
      conversationId: null,
      guestKeyHash: fullKey(principal.browserId),
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      finishReason: 'error',
    })
  })

  test('前置门禁拒绝（400 / 404 / 401）不写用量行', async () => {
    const cfg = testConfig()
    const records: ChatUsageRecord[] = []
    const recordUsage = async (payload: ChatUsageRecord) => {
      records.push(payload)
    }
    const bad = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-bad',
      conversationId: 'bad id!',
      body: validBody('bad id!'),
      cfg,
      checkConversationOwnership: async () => true,
      recordUsage,
    })
    expect(bad.status).toBe(400)

    const notOwned = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-404',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      checkConversationOwnership: async () => false,
      recordUsage,
    })
    expect(notOwned.status).toBe(404)

    const guest = await handleChatStream({
      principal: guestPrincipal('quota-0'),
      requestId: 'r-quota',
      conversationId: 'conv-0001',
      body: validBody(),
      cfg,
      guestQuota: {
        async consume() {
          return null
        },
        async refund() {},
      },
      recordUsage,
    })
    expect(guest.status).toBe(429)
    expect(records).toHaveLength(0)
  })
})
