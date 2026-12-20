import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * 需要真实 PostgreSQL 的集成测试（bun test 在无 DATABASE_URL 时自动跳过）。
 * 覆盖：游客硬配额 20/21 边界与并发原子性、logout 用户名下会话 CRUD、
 * 越权 404、每轮落库与级联删除、游客不写会话/消息表。
 */
const hasDb = !!process.env.DATABASE_URL
const dtest = hasDb ? test : test.skip

let db: any
let sqlMod: any
let users: any
let chatConversations: any
let chatMessages: any
let chatGuestQuota: any
let conversationsMod: any
let guestQuotaMod: any

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const userA = `test-chat-a-${runId}`
const userB = `test-chat-b-${runId}`
const guestBrowser = `test-guest-browser-${runId}`
const guestIp = `test-guest-ip-${runId}`
const concBrowser = `test-conc-browser-${runId}`
const concIp = `test-conc-ip-${runId}`

beforeAll(async () => {
  if (!hasDb) return
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'
  db = (await import('../../db/client')).db
  sqlMod = (await import('drizzle-orm')).sql
  const authSchema = await import('../../db/schema/auth')
  users = authSchema.users
  const chatSchema = await import('../../db/schema/chat')
  chatConversations = chatSchema.chatConversations
  chatMessages = chatSchema.chatMessages
  chatGuestQuota = chatSchema.chatGuestQuota
  conversationsMod = await import('./conversations')
  guestQuotaMod = await import('./guest-quota')
  await db.insert(users).values([
    { id: userA, name: 'Chat Test A', email: `chat-a-${runId}@test.local` },
    { id: userB, name: 'Chat Test B', email: `chat-b-${runId}@test.local` },
  ])
})

afterAll(async () => {
  if (!hasDb || !db) return
  try {
    await db.delete(users).where(sqlMod`${users.id} in (${userA}, ${userB})`)
    await db
      .delete(chatGuestQuota)
      .where(
        sqlMod`${chatGuestQuota.browserId} in (${guestBrowser}, ${concBrowser})`,
      )
  } catch {
    /* 清理失败不影响断言 */
  }
})

describe('游客硬配额（PostgreSQL 原子 upsert）', () => {
  dtest('第 1–20 次成功、第 21 次返回 null；退款 -1；读取 used', async () => {
    const { consumeGuestQuota, refundGuestQuota, readGuestQuotaUsed } =
      guestQuotaMod
    for (let i = 1; i <= 20; i++) {
      expect(await consumeGuestQuota(guestBrowser, guestIp, 20)).toBe(i)
    }
    expect(await consumeGuestQuota(guestBrowser, guestIp, 20)).toBeNull()
    expect(await readGuestQuotaUsed(guestBrowser, guestIp)).toBe(20)
    await refundGuestQuota(guestBrowser, guestIp)
    expect(await readGuestQuotaUsed(guestBrowser, guestIp)).toBe(19)
  })

  dtest(
    '并发：used=18 时并发 5 个请求恰好 2 个成功、3 个拒绝，最终 used=20',
    async () => {
      const { consumeGuestQuota } = guestQuotaMod
      for (let i = 1; i <= 18; i++) {
        expect(await consumeGuestQuota(concBrowser, concIp, 20)).toBe(i)
      }
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          consumeGuestQuota(concBrowser, concIp, 20),
        ),
      )
      const ok = results.filter((v: number | null) => v !== null)
      const rejected = results.filter((v: number | null) => v === null)
      expect(ok.length).toBe(2)
      expect(rejected.length).toBe(3)
      expect(ok.sort((a: number, b: number) => a - b)).toEqual([19, 20])
      const rows = await db
        .select({ used: chatGuestQuota.used })
        .from(chatGuestQuota)
        .where(
          sqlMod`${chatGuestQuota.browserId} = ${concBrowser} AND ${chatGuestQuota.ipHash} = ${concIp}`,
        )
      expect(rows[0].used).toBe(20)
    },
  )
})

describe('登录用户会话 CRUD、隔离与落库', () => {
  dtest(
    '新建/列表/读取/重命名/删除，按 userId 隔离（越权命中 null/false）',
    async () => {
      const {
        createConversation,
        listConversations,
        findConversation,
        renameConversation,
        deleteConversation,
        getConversationWithMessages,
      } = conversationsMod
      const created = await createConversation(userA, '新对话')
      expect(created.id).toBeTruthy()
      expect(created.title).toBe('新对话')

      const listed = await listConversations(userA, 20, null)
      expect(
        listed.items.some((c: { id: string }) => c.id === created.id),
      ).toBe(true)
      expect(
        (await listConversations(userB, 20, null)).items.some(
          (c: { id: string }) => c.id === created.id,
        ),
      ).toBe(false)

      // 越权统一 null/false
      expect(await findConversation(userB, created.id)).toBeNull()
      expect(await renameConversation(userB, created.id, '越权')).toBeNull()
      expect(await deleteConversation(userB, created.id)).toBe(false)
      expect(
        await getConversationWithMessages(userB, created.id, 200),
      ).toBeNull()

      const renamed = await renameConversation(
        userA,
        created.id,
        '时间循环推荐',
      )
      expect(renamed?.title).toBe('时间循环推荐')
      expect(await deleteConversation(userA, created.id)).toBe(true)
      expect(await findConversation(userA, created.id)).toBeNull()
    },
  )

  dtest(
    'persistChatTurn 写 user/tool/assistant、自动标题、重试去重、删除级联',
    async () => {
      const {
        createConversation,
        persistChatTurn,
        getConversationWithMessages,
        deleteConversation,
        findConversation,
      } = conversationsMod
      const conv = await createConversation(userA, '新对话')
      const question = '有没有时间循环题材的纯爱游戏？'
      await persistChatTurn({
        userId: userA,
        conversationId: conv.id,
        requestId: 'r1',
        userMessage: question,
        appended: [
          { role: 'tool', content: '检索结果', tool_call_id: 'call_1' },
          {
            role: 'assistant',
            content: '内部说明',
            tool_calls: [{ id: 'call_1' }],
          },
        ],
        assistant: {
          content: '推荐《命运石之门》',
          model: 'test-model',
          finishReason: 'stop',
          usage: { promptTokens: 12, completionTokens: 4 },
          sources: [
            {
              id: 'v9',
              titles_obj: [{ lang: 'zh', title: '某作' }],
              olang: 'ja',
              coverUrl: 'https://img.test/a.png',
              rating: 8.5,
              releasedFirst: '2023-01-01',
              url: '/v9',
            },
          ],
        },
      })
      const detail = await getConversationWithMessages(userA, conv.id, 200)
      expect(detail).not.toBeNull()
      expect(detail.conversation.title).toBe(question)
      expect(detail.messages.map((m: { seq: number }) => m.seq)).toEqual([
        1, 2, 3, 4,
      ])
      expect(detail.messages[0]).toMatchObject({
        role: 'user',
        content: question,
      })
      expect(detail.messages[1]).toMatchObject({
        role: 'tool',
        toolCallId: 'call_1',
        tool_call_id: 'call_1',
      })
      expect(detail.messages[1].toolCalls).toBeNull()
      expect(detail.messages[2]).toMatchObject({
        role: 'assistant',
        content: '内部说明',
      })
      expect(detail.messages[2].toolCalls).toEqual([{ id: 'call_1' }])
      expect(detail.messages[3]).toMatchObject({
        role: 'assistant',
        content: '推荐《命运石之门》',
        model: 'test-model',
        finishReason: 'stop',
        usage: { promptTokens: 12, completionTokens: 4 },
      })
      expect(detail.messages[3].sources).toHaveLength(1)
      expect(detail.messages[3].sources[0].coverUrl).toBe(
        'https://img.test/a.png',
      )

      // 重试同一问题：最后一条已存消息是 assistant，不会重复插 user 同文？
      // 按规格 §2.6：仅「最后一条已存消息就是同文的 user」才跳过（防止上一轮失败/中止后重试）
      await persistChatTurn({
        userId: userA,
        conversationId: conv.id,
        requestId: 'r2',
        userMessage: question,
        appended: [],
        assistant: {
          content: '部分回答',
          model: 'test-model',
          finishReason: 'aborted',
          usage: null,
          sources: null,
        },
      })
      const afterSecond = await getConversationWithMessages(userA, conv.id, 200)
      expect(afterSecond.hasMore).toBe(false)
      expect(afterSecond.messages.length).toBe(6)
      expect(afterSecond.messages[5]).toMatchObject({
        role: 'assistant',
        finishReason: 'aborted',
      })

      // 删除会话级联消息
      expect(await deleteConversation(userA, conv.id)).toBe(true)
      const remaining = await db
        .select()
        .from(chatMessages)
        .where(sqlMod`${chatMessages.conversationId} = ${conv.id}`)
      expect(remaining.length).toBe(0)
      expect(await findConversation(userA, conv.id)).toBeNull()
    },
  )

  dtest(
    '会话已被删除时 persistChatTurn 跳过落库（不抛错、不写行）',
    async () => {
      const { persistChatTurn } = conversationsMod
      const ghostId = `ghost-${runId}`
      await persistChatTurn({
        userId: userA,
        conversationId: ghostId,
        requestId: 'r-ghost',
        userMessage: '问题',
        appended: [],
        assistant: null,
      })
      const rows = await db
        .select()
        .from(chatMessages)
        .where(sqlMod`${chatMessages.conversationId} = ${ghostId}`)
      expect(rows.length).toBe(0)
    },
  )

  dtest('删除用户级联删除其会话与消息', async () => {
    const { createConversation, persistChatTurn, findConversation } =
      conversationsMod
    const tempUser = `test-chat-c-${runId}`
    await db.insert(users).values({
      id: tempUser,
      name: 'Chat Test C',
      email: `chat-c-${runId}@test.local`,
    })
    const conv = await createConversation(tempUser, '新对话')
    await persistChatTurn({
      userId: tempUser,
      conversationId: conv.id,
      requestId: 'r-c',
      userMessage: '会被级联删除的问题',
      appended: [],
      assistant: {
        content: '回答',
        model: 'm',
        finishReason: 'stop',
        usage: null,
        sources: null,
      },
    })
    await db.delete(users).where(sqlMod`${users.id} = ${tempUser}`)
    expect(await findConversation(tempUser, conv.id)).toBeNull()
    const msgs = await db
      .select()
      .from(chatMessages)
      .where(sqlMod`${chatMessages.conversationId} = ${conv.id}`)
    expect(msgs.length).toBe(0)
  })

  dtest('游客配额扣减不写会话/消息表（游客数据不入库）', async () => {
    const countOf = async (table: any) => {
      const rows = await db.select({ c: sqlMod`count(*)::int` }).from(table)
      return Number(rows[0].c)
    }
    const beforeConv = await countOf(chatConversations)
    const beforeMsg = await countOf(chatMessages)
    await guestQuotaMod.consumeGuestQuota(
      `${guestBrowser}-g`,
      `${guestIp}-g`,
      20,
    )
    expect(await countOf(chatConversations)).toBe(beforeConv)
    expect(await countOf(chatMessages)).toBe(beforeMsg)
  })
})

describe('路由层（/chat/*）', () => {
  dtest(
    '游客 GET /chat/quota 返回剩余次数；POST /chat/stream 成功写配额并带 guestQuota',
    async () => {
      const { chat } = await import('./index')
      const { hashGuestIp } = await import('./guest')
      const savedEnv = {
        CHAT_ENABLED: process.env.CHAT_ENABLED,
        MEILISEARCH_HOST: process.env.MEILISEARCH_HOST,
        MEILISEARCH_MASTER: process.env.MEILISEARCH_MASTER,
        CHAT_MAX_RETRIES: process.env.CHAT_MAX_RETRIES,
      }
      process.env.CHAT_ENABLED = 'true'
      process.env.MEILISEARCH_HOST = 'http://meili.test'
      process.env.MEILISEARCH_MASTER = 'master-key'
      process.env.CHAT_MAX_RETRIES = '0'
      const cfg = (await import('./service')).getChatConfig()
      const browserId = '22222222-2222-4222-8222-222222222222'
      const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`
      const ipHash = hashGuestIp(ip, cfg.guestHashSalt)

      const quotaRes = await chat.handle(
        new Request('http://api.test/chat/quota', {
          method: 'GET',
          headers: {
            cookie: `galzy_guest_id=${browserId}`,
            'x-client-ip': ip,
          },
        }),
      )
      expect(quotaRes.status).toBe(200)
      expect(quotaRes.headers.get('cache-control')).toBe('no-store')
      const quota = (await quotaRes.json()) as Record<string, unknown>
      expect(quota).toMatchObject({ limit: 20, used: 0, remaining: 20 })

      const realFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: '答' }, finish_reason: 'stop' }] })}\n\n`,
              ),
            )
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as unknown as typeof fetch
      try {
        const streamRes = await chat.handle(
          new Request('http://api.test/chat/stream', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: `galzy_guest_id=${browserId}`,
              'x-client-ip': ip,
            },
            body: JSON.stringify({
              conversationId: 'conv-0001',
              history: [{ role: 'user', content: '你好' }],
            }),
          }),
        )
        expect(streamRes.status).toBe(200)
        const text = await streamRes.text()
        expect(text).toContain('"type":"done"')
        expect(text).toContain('"guestQuota"')
        expect(text).toContain('"used":1')

        const quotaRes2 = await chat.handle(
          new Request('http://api.test/chat/quota', {
            method: 'GET',
            headers: {
              cookie: `galzy_guest_id=${browserId}`,
              'x-client-ip': ip,
            },
          }),
        )
        expect(await quotaRes2.json()).toMatchObject({ used: 1, remaining: 19 })
      } finally {
        globalThis.fetch = realFetch
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        await db
          .delete(chatGuestQuota)
          .where(
            sqlMod`${chatGuestQuota.browserId} = ${browserId} AND ${chatGuestQuota.ipHash} = ${ipHash}`,
          )
      }
    },
  )

  dtest('未登录访问会话 CRUD 一律 401；非法请求体 400 不计次', async () => {
    const { chat } = await import('./index')
    const listRes = await chat.handle(
      new Request('http://api.test/chat/conversations', { method: 'GET' }),
    )
    expect(listRes.status).toBe(401)
    expect(await listRes.json()).toMatchObject({ code: 'unauthenticated' })

    const patchRes = await chat.handle(
      new Request('http://api.test/chat/conversations/conv-0001', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'x' }),
      }),
    )
    expect(patchRes.status).toBe(401)

    const delRes = await chat.handle(
      new Request('http://api.test/chat/conversations/conv-0001', {
        method: 'DELETE',
      }),
    )
    expect(delRes.status).toBe(401)

    // 失效的 better-auth cookie 视为 unauthenticated
    const staleRes = await chat.handle(
      new Request('http://api.test/chat/conversations', {
        method: 'GET',
        headers: {
          cookie: [
            '__Secure-',
            'better-auth.',
            'session_token=',
            'invalid-token',
          ].join(''),
        },
      }),
    )
    expect([401, 500]).toContain(staleRes.status)
    if (staleRes.status === 401) {
      expect(await staleRes.json()).toMatchObject({ code: 'unauthenticated' })
    }
  })
})

describe('路由层：IP 维度兜底（清 cookie 后同 IP 仍被拦）', () => {
  dtest(
    '换新 guest cookie 的第三个请求在同 IP 分钟内被 429 guest_ip_rate_limited',
    async () => {
      const { chat } = await import('./index')
      const { resetGuestMemoryWindows, hashGuestIp } = await import('./guest')
      const savedEnv = {
        CHAT_ENABLED: process.env.CHAT_ENABLED,
        MEILISEARCH_HOST: process.env.MEILISEARCH_HOST,
        MEILISEARCH_MASTER: process.env.MEILISEARCH_MASTER,
        CHAT_MAX_RETRIES: process.env.CHAT_MAX_RETRIES,
        CHAT_GUEST_IP_PER_MIN: process.env.CHAT_GUEST_IP_PER_MIN,
        CHAT_GUEST_IP_DAILY_LIMIT: process.env.CHAT_GUEST_IP_DAILY_LIMIT,
      }
      process.env.CHAT_ENABLED = 'true'
      process.env.MEILISEARCH_HOST = 'http://meili.test'
      process.env.MEILISEARCH_MASTER = 'master-key'
      process.env.CHAT_MAX_RETRIES = '0'
      process.env.CHAT_GUEST_IP_PER_MIN = '2'
      process.env.CHAT_GUEST_IP_DAILY_LIMIT = '100'
      resetGuestMemoryWindows()

      const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`
      const browserA = '33333333-3333-4333-8333-333333333333'
      const browserB = '44444444-4444-4444-8444-444444444444'
      const cfg = (await import('./service')).getChatConfig()
      const ipHash = hashGuestIp(ip, cfg.guestHashSalt)
      const realFetch = globalThis.fetch
      globalThis.fetch = (async () => {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: '答' }, finish_reason: 'stop' }] })}\n\n`,
              ),
            )
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as unknown as typeof fetch

      const send = (browser: string) =>
        chat.handle(
          new Request('http://api.test/chat/stream', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: `galzy_guest_id=${browser}`,
              'x-client-ip': ip,
            },
            body: JSON.stringify({
              conversationId: 'conv-0001',
              history: [{ role: 'user', content: '你好' }],
            }),
          }),
        )

      try {
        const r1 = await send(browserA)
        expect(r1.status).toBe(200)
        await r1.text()
        const r2 = await send(browserA)
        expect(r2.status).toBe(200)
        await r2.text()
        // 清掉本地存储 / cookie → 新浏览器 ID，同一 IP，第 3 次被 IP 分钟窗口拦下
        const r3 = await send(browserB)
        expect(r3.status).toBe(429)
        expect(r3.headers.get('retry-after')).toBeTruthy()
        expect(await r3.json()).toMatchObject({ code: 'guest_ip_rate_limited' })
      } finally {
        globalThis.fetch = realFetch
        resetGuestMemoryWindows()
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        await db
          .delete(chatGuestQuota)
          .where(
            sqlMod`${chatGuestQuota.ipHash} = ${ipHash} OR ${chatGuestQuota.browserId} in (${browserA}, ${browserB})`,
          )
      }
    },
  )
})
