import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * 需要真实 PostgreSQL 的集成测试（无 DATABASE_URL 时自动跳过）。
 * 覆盖 galrc_chat_usage：登录/游客每轮写一行、token 与 done.usage 一致、
 * 删除会话/用户后行保留（ON DELETE SET NULL）、中断 aborted、usage 缺失 NULL、
 * 会话已删时的外键降级重试。
 */
const hasDb = !!process.env.DATABASE_URL
const dtest = hasDb ? test : test.skip

let db: any
let sqlMod: any
let users: any
let chatUsage: any
let chatGuestQuota: any
let recordChatUsage: any
let conversationsMod: any
let serviceMod: any
let guestMod: any

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const userA = `test-chat-usage-a-${runId}`
const tempUser = `test-chat-usage-b-${runId}`
const MODEL_PREFIX = `usage-db-test-${runId}`
const modelFor = (name: string) => `${MODEL_PREFIX}-${name}`

const realFetch = globalThis.fetch

beforeAll(async () => {
  if (!hasDb) return
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'
  db = (await import('../../db/client')).db
  sqlMod = (await import('drizzle-orm')).sql
  users = (await import('../../db/schema/auth')).users
  const chatSchema = await import('../../db/schema/chat')
  chatUsage = chatSchema.chatUsage
  chatGuestQuota = chatSchema.chatGuestQuota
  ;({ recordChatUsage } = await import('./usage'))
  conversationsMod = await import('./conversations')
  serviceMod = await import('./service')
  guestMod = await import('./guest')
  await db.insert(users).values({
    id: userA,
    name: 'Chat Usage Test A',
    email: `chat-usage-a-${runId}@test.local`,
  })
})

afterAll(async () => {
  globalThis.fetch = realFetch
  if (!hasDb || !db) return
  try {
    await db.delete(users).where(sqlMod`${users.id} in (${userA}, ${tempUser})`)
    await db
      .delete(chatUsage)
      .where(sqlMod`${chatUsage.model} LIKE ${`${MODEL_PREFIX}%`}`)
  } catch {
    /* 清理失败不影响断言 */
  }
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

const upstreamChunk = (payload: Record<string, unknown>) =>
  `data: ${JSON.stringify(payload)}\n\n`

function parseSseEvents(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data === '[DONE]' || !data) continue
    try {
      out.push(JSON.parse(data) as Record<string, unknown>)
    } catch {
      /* 非 JSON 行忽略 */
    }
  }
  return out
}

function findDone(text: string): Record<string, unknown> | undefined {
  return parseSseEvents(text).find((event) => event.type === 'done')
}

function cfgFor(name: string) {
  return serviceMod.getChatConfig({
    CHAT_ENABLED: 'true',
    MEILISEARCH_HOST: 'http://meili.test',
    MEILISEARCH_MASTER: 'master-key',
    CHAT_MODEL: modelFor(name),
    CHAT_MAX_RETRIES: '0',
    CHAT_RETRY_BASE_MS: '0',
    CHAT_GUEST_IP_PER_MIN: '1000',
    CHAT_GUEST_IP_DAILY_LIMIT: '1000',
  })
}

async function rowsForModel(model: string): Promise<any[]> {
  return await db
    .select()
    .from(chatUsage)
    .where(sqlMod`${chatUsage.model} = ${model}`)
}

describe('galrc_chat_usage 落库（真实 PostgreSQL）', () => {
  dtest('登录用户 done：落一行且 token 与 done.usage 一致', async () => {
    const conv = await conversationsMod.createConversation(userA, '新对话')
    const cfg = cfgFor('loggedin')
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '推荐' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    try {
      const res = await serviceMod.handleChatStream({
        principal: { kind: 'user', userId: userA },
        requestId: 'r-db-loggedin',
        conversationId: conv.id,
        body: {
          conversationId: conv.id,
          history: [{ role: 'user', content: '有没有时间循环题材的游戏' }],
        },
        cfg,
        checkConversationOwnership: async () => true,
        persistTurn: (payload: any) =>
          conversationsMod.persistChatTurn({ userId: userA, ...payload }),
        recordUsage: recordChatUsage,
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      const done = findDone(text)
      expect(done?.usage).toEqual({ promptTokens: 12, completionTokens: 4 })

      const rows = await rowsForModel(cfg.model)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: userA,
        guestKeyHash: null,
        conversationId: conv.id,
        model: cfg.model,
        promptTokens: 12,
        completionTokens: 4,
        totalTokens: 16,
        finishReason: 'stop',
      })
      expect(rows[0].createdAt).toBeInstanceOf(Date)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  dtest(
    '游客（路由层 /chat/stream）：user_id NULL、guest_key_hash 非空、conversation_id NULL，token 与 done.usage 一致',
    async () => {
      const { chat } = await import('./index')
      const browserId = crypto.randomUUID()
      const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`
      const savedEnv = {
        CHAT_ENABLED: process.env.CHAT_ENABLED,
        MEILISEARCH_HOST: process.env.MEILISEARCH_HOST,
        MEILISEARCH_MASTER: process.env.MEILISEARCH_MASTER,
        CHAT_MODEL: process.env.CHAT_MODEL,
        CHAT_MAX_RETRIES: process.env.CHAT_MAX_RETRIES,
        CHAT_GUEST_IP_PER_MIN: process.env.CHAT_GUEST_IP_PER_MIN,
        CHAT_GUEST_IP_DAILY_LIMIT: process.env.CHAT_GUEST_IP_DAILY_LIMIT,
      }
      const model = modelFor('guest-route')
      process.env.CHAT_ENABLED = 'true'
      process.env.MEILISEARCH_HOST = 'http://meili.test'
      process.env.MEILISEARCH_MASTER = 'master-key'
      process.env.CHAT_MODEL = model
      process.env.CHAT_MAX_RETRIES = '0'
      process.env.CHAT_GUEST_IP_PER_MIN = '1000'
      process.env.CHAT_GUEST_IP_DAILY_LIMIT = '1000'
      const cfg = serviceMod.getChatConfig()
      const ipHash = guestMod.hashGuestIp(ip, cfg.guestHashSalt)
      globalThis.fetch = (async () =>
        sseResponse([
          upstreamChunk({
            choices: [{ delta: { content: '答' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 9, completion_tokens: 2 },
          }),
          'data: [DONE]\n\n',
        ])) as unknown as typeof fetch
      try {
        const res = await chat.handle(
          new Request('http://api.test/chat/stream', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: `galzy_guest_id=${browserId}`,
              'x-client-ip': ip,
            },
            body: JSON.stringify({
              conversationId: crypto.randomUUID(),
              history: [{ role: 'user', content: '你好' }],
            }),
          }),
        )
        expect(res.status).toBe(200)
        const text = await res.text()
        const done = findDone(text)
        expect(done?.usage).toEqual({ promptTokens: 9, completionTokens: 2 })

        const rows = await rowsForModel(model)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          userId: null,
          conversationId: null,
          guestKeyHash: guestMod.fullKey(browserId),
          model,
          promptTokens: 9,
          completionTokens: 2,
          totalTokens: 11,
          finishReason: 'stop',
        })
        expect(rows[0].guestKeyHash).toHaveLength(64)
      } finally {
        globalThis.fetch = realFetch
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        await db
          .delete(chatGuestQuota)
          .where(sqlMod`${chatGuestQuota.ipHash} = ${ipHash}`)
      }
    },
  )

  dtest('删除会话后用量行仍在（conversation_id 置 NULL）', async () => {
    const conv = await conversationsMod.createConversation(userA, '新对话')
    const model = modelFor('conv-delete')
    await recordChatUsage({
      userId: userA,
      guestKeyHash: null,
      conversationId: conv.id,
      model,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      finishReason: 'stop',
      createdAt: new Date(),
    })
    expect(await conversationsMod.deleteConversation(userA, conv.id)).toBe(true)
    const rows = await rowsForModel(model)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      userId: userA,
      conversationId: null,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      finishReason: 'stop',
    })
  })

  dtest('中断的回答（客户端中止）：落一行 finish_reason=aborted', async () => {
    const conv = await conversationsMod.createConversation(userA, '新对话')
    const cfg = cfgFor('abort')
    const abortController = new AbortController()
    const encoder = new TextEncoder()
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              upstreamChunk({
                choices: [{ delta: { content: '部分回答' } }],
              }),
            ),
          )
          // 保持打开，等客户端中止
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    try {
      const res = await serviceMod.handleChatStream({
        principal: { kind: 'user', userId: userA },
        requestId: 'r-db-abort',
        conversationId: conv.id,
        body: {
          conversationId: conv.id,
          history: [{ role: 'user', content: '问题' }],
        },
        cfg,
        requestSignal: abortController.signal,
        checkConversationOwnership: async () => true,
        recordUsage: recordChatUsage,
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
      const rows = await rowsForModel(cfg.model)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: userA,
        conversationId: conv.id,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        finishReason: 'aborted',
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  dtest('usage 缺失：落 NULL 行（token 三列为 NULL，不写 0）', async () => {
    const conv = await conversationsMod.createConversation(userA, '新对话')
    const cfg = cfgFor('no-usage')
    globalThis.fetch = (async () =>
      sseResponse([
        upstreamChunk({
          choices: [{ delta: { content: '无用量' }, finish_reason: 'stop' }],
        }),
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    try {
      const res = await serviceMod.handleChatStream({
        principal: { kind: 'user', userId: userA },
        requestId: 'r-db-no-usage',
        conversationId: conv.id,
        body: {
          conversationId: conv.id,
          history: [{ role: 'user', content: '问题' }],
        },
        cfg,
        checkConversationOwnership: async () => true,
        recordUsage: recordChatUsage,
      })
      expect(res.status).toBe(200)
      await res.text()
      const rows = await rowsForModel(cfg.model)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: userA,
        model: cfg.model,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        finishReason: 'stop',
      })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  dtest(
    '会话不存在导致外键冲突：降级 conversation_id=NULL 重试一次并落行',
    async () => {
      const model = modelFor('fk-fallback')
      await recordChatUsage({
        userId: userA,
        guestKeyHash: null,
        conversationId: `ghost-${runId}`,
        model,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        finishReason: 'stop',
        createdAt: new Date(),
      })
      const rows = await rowsForModel(model)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: userA,
        conversationId: null,
        finishReason: 'stop',
      })
    },
  )

  dtest(
    '删除用户：用量行保留（user_id 与可空的 conversation_id 置 NULL）',
    async () => {
      await db.insert(users).values({
        id: tempUser,
        name: 'Chat Usage Test B',
        email: `chat-usage-b-${runId}@test.local`,
      })
      const conv = await conversationsMod.createConversation(tempUser, '新对话')
      const model = modelFor('user-delete')
      await recordChatUsage({
        userId: tempUser,
        guestKeyHash: null,
        conversationId: conv.id,
        model,
        promptTokens: 3,
        completionTokens: 2,
        totalTokens: 5,
        finishReason: 'stop',
        createdAt: new Date(),
      })
      await db.delete(users).where(sqlMod`${users.id} = ${tempUser}`)
      const rows = await rowsForModel(model)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: null,
        conversationId: null,
        promptTokens: 3,
        completionTokens: 2,
        totalTokens: 5,
      })
    },
  )
})
