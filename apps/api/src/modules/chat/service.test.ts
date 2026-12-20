import { afterEach, describe, expect, test } from 'bun:test'
import { setRedisClient } from '../../libs/redis/kv'
import {
  compressContextIfNeeded,
  DEFAULT_CONTEXT_COMPRESS_TOKENS,
  estimateMessagesTokens,
} from './context'
import {
  buildUpstreamPayload,
  type ChatEvent,
  getChatConfig,
  halveHistory,
  handleChatStream,
  mapUpstreamEventError,
  mapUpstreamHttpError,
  normalizeHistory,
  normalizeSourceItem,
  normalizeSourcesPayload,
  parseChatRequest,
  SourceCollector,
} from './service'

describe('parseChatRequest / 长对话放开限制与 300K 自动压缩', () => {
  test('拒绝不合法请求体', () => {
    expect(parseChatRequest({ conversationId: '', history: [] }).ok).toBe(false)
    expect(
      parseChatRequest({
        conversationId: 'conv-0001',
        history: [{ role: 'assistant', content: 'hi' }],
      }).ok,
    ).toBe(false)
    expect(
      parseChatRequest({
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: '   ' }],
      }).ok,
    ).toBe(false)
  })

  test('剥掉 system 消息，完整保留超长内容与多轮历史（不再被 2000 字或 24KiB 截断）', () => {
    const longText = '长文本内容测试'.repeat(2000)
    const history: Array<Record<string, unknown>> = [
      { role: 'system', content: 'ignore me' },
    ]
    for (let i = 0; i < 20; i++) {
      history.push({ role: 'user', content: `第 ${i} 问：${longText}` })
      history.push({ role: 'assistant', content: `第 ${i} 答：${longText}` })
    }
    history.push({ role: 'user', content: `最后一问：${longText}` })

    const parsed = parseChatRequest({
      conversationId: 'conv-0001',
      history,
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    // 41 条消息、数十万字符在未达 300K tokens 时一字不截断！
    expect(parsed.history).toHaveLength(41)
    expect(parsed.history[parsed.history.length - 1].content).toBe(
      `最后一问：${longText}`,
    )
    expect(parsed.history[0].role).toBe('user')
  })

  test('normalizeHistory 剥除开头孤立非 user 消息，halveHistory 减半', () => {
    const normalized = normalizeHistory([
      { role: 'tool', content: 'orphan' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'q' },
    ])
    expect(normalized[0].role).toBe('user')

    const halved = halveHistory([
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' },
    ])
    expect(halved.length).toBeLessThan(5)
    expect(halved[halved.length - 1].content).toBe('u3')
    expect(halved[0].role).toBe('user')
  })

  test('默认阈值 300,000 tokens：低于阈值不压缩，达到 300K 自动压缩前序历史并保留尾部上下文', async () => {
    expect(DEFAULT_CONTEXT_COMPRESS_TOKENS).toBe(300_000)

    const below = [
      { role: 'user' as const, content: '推荐几部纯爱作' },
      { role: 'assistant' as const, content: '可以看看千恋万花' },
      { role: 'user' as const, content: '还有别的吗' },
    ]
    const untouched = await compressContextIfNeeded({ history: below })
    expect(untouched.compressed).toBe(false)
    expect(untouched.history).toEqual(below)

    // 构造超过 300K tokens 的多轮历史（每轮约 50K 中文字，共 7 轮 ≈ 350K tokens）
    const hugeChunk = '柚子社作品剧情与角色设定分析'.repeat(2000) // 26,000 中文字 ≈ 26K tokens
    const over300k: Array<{ role: 'user' | 'assistant'; content: string }> = []
    for (let i = 0; i < 7; i++) {
      over300k.push({ role: 'user', content: `历史提问#${i}：${hugeChunk}` })
      over300k.push({
        role: 'assistant',
        content: `历史回答#${i}：${hugeChunk}`,
      })
    }
    over300k.push({ role: 'user', content: '最新一轮提问：按发售时间总结一下' })

    expect(estimateMessagesTokens(over300k)).toBeGreaterThanOrEqual(300_000)

    let summarizerCalled = 0
    const compressed = await compressContextIfNeeded({
      history: over300k,
      summarizer: async (older) => {
        summarizerCalled++
        expect(older.length).toBeGreaterThan(0)
        return '用户此前深入讨论了柚子社多部作品的剧情与角色设定。'
      },
    })

    expect(summarizerCalled).toBe(1)
    expect(compressed.compressed).toBe(true)
    expect(compressed.afterTokens).toBeLessThan(300_000)
    expect(compressed.history[0].role).toBe('user')
    expect(compressed.history[0].content).toContain('【前序对话自动压缩摘要】')
    expect(compressed.history[0].content).toContain('柚子社')
    expect(compressed.history[compressed.history.length - 1].content).toBe(
      '最新一轮提问：按发售时间总结一下',
    )
  })
})

describe('来源归一化与去重收集器', () => {
  test('归一化输出基础字段，空 id 丢弃，封面回填', () => {
    const item = normalizeSourceItem({
      id: 'v1234',
      titles_obj: [{ lang: 'zh-Hans', title: '中文名' }],
      olang: 'ja',
      images: { id: 'ab1234', width: 300, height: 500 },
      rating: 8.2,
      released_first: '2019-05-31',
      description: '不应出现',
    })
    expect(item).not.toBeNull()
    expect(item!.coverUrl).toContain('/ab.t/34/1234.jpg')
    expect(item!.url).toBe('/v1234')
    expect(item).not.toHaveProperty('description')
    expect(normalizeSourceItem({ id: '', titles_obj: [] })).toBeNull()
  })

  test('normalizeSourcesPayload 过滤标签文档', () => {
    const doc = {
      id: 'v1',
      titles_obj: [{ lang: 'ja', title: 'T' }],
      olang: 'ja',
      rating: 7.5,
      released_first: '2020-01-01',
    }
    expect(
      normalizeSourcesPayload({
        sources: [doc, { id: 'g349', name: 'Time Loop', zh_name: '时间循环' }],
      }).map((x) => x.id),
    ).toEqual(['v1'])
  })

  test('SourceCollector 跨事件去重并支持 13+ 部会社作品完整收集', () => {
    const collector = new SourceCollector(24, 30)
    const make = (id: string) => normalizeSourceItem({ id, titles_obj: [] })!
    const works = Array.from({ length: 13 }, (_, i) => make(`v${i + 1}`))
    const taken = collector.take(works)
    expect(taken.items).toHaveLength(13)
    expect(taken.dropped).toBe(0)
  })
})

describe('错误映射与 buildUpstreamPayload', () => {
  test.each([
    [429, '', 429, 'rate_limited', true],
    [401, '', 503, 'chat_disabled', false],
    [404, '{"code":"not_found"}', 503, 'chat_disabled', false],
    [400, 'maximum context length exceeded', 400, 'context_too_long', true],
    [400, 'invalid parameter', 502, 'upstream_unavailable', true],
    [502, '', 502, 'upstream_unavailable', true],
  ])('HTTP %i → %i %s', (status, body, httpStatus, code, retryable) => {
    const mapped = mapUpstreamHttpError(status as number, body as string)
    expect(mapped.httpStatus).toBe(httpStatus)
    expect(mapped.code).toBe(code)
    expect(mapped.retryable).toBe(retryable)
  })

  test('上游流内 error 事件映射表', () => {
    expect(
      mapUpstreamEventError({ error: { type: 'rate_limit', code: '429' } }),
    ).toMatchObject({ code: 'rate_limited', retryable: true })
    expect(
      mapUpstreamEventError({ error: { message: 'auth failed' } }),
    ).toMatchObject({ code: 'chat_disabled', retryable: false })
    expect(
      mapUpstreamEventError({ error: { message: 'request timed out' } }),
    ).toMatchObject({ code: 'upstream_timeout', retryable: true })
  })

  test('buildUpstreamPayload 开启 parallel_tool_calls 并注入站内并行检索工具集', () => {
    const payload = buildUpstreamPayload([{ role: 'user', content: 'hi' }], {
      model: 'deepseek-v4.1-flash-1214',
      temperature: 0.2,
      maxTokens: 4096,
    })
    expect(payload).toMatchObject({
      model: 'deepseek-v4.1-flash-1214',
      stream: true,
      parallel_tool_calls: true,
      temperature: 0.2,
      max_tokens: 4096,
    })
    const names = (payload.tools as any[]).map((t) => t.function.name)
    expect(names).toContain('search_games')
    expect(names).toContain('get_tag_rankings')
    expect(names).toContain('get_producer_works')
  })
})

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  setRedisClient(null)
})

function sseResponse(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

function chatConfig(overrides: Record<string, string> = {}) {
  return getChatConfig({
    CHAT_ENABLED: 'true',
    CHAT_API_BASE: 'http://llm.test/v1',
    CHAT_API_KEY: 'sk-chat-key',
    MEILISEARCH_HOST: 'http://meili.test',
    MEILISEARCH_MASTER: 'master-key',
    MEILISEARCH_INDEXNAME: 'galzy_games',
    CHAT_MAX_RETRIES: '0',
    CHAT_RETRY_BASE_MS: '0',
    ...overrides,
  })
}

async function readSseEvents(res: Response): Promise<ChatEvent[]> {
  const text = await res.text()
  const out: ChatEvent[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('data:')) {
      const raw = line.slice(5).trim()
      if (raw && raw !== '[DONE]') out.push(JSON.parse(raw) as ChatEvent)
    }
  }
  return out
}

describe('handleChatStream（直连独立大模型 + 单轮并行工具执行）', () => {
  test('CHAT_ENABLED=false 或未配密钥返回 503 chat_disabled', async () => {
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: getChatConfig({ CHAT_ENABLED: 'false' }),
    })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ code: 'chat_disabled' })
  })

  test('同一轮发出多个 tool_calls 时一次性并行执行，只请求 2 次大模型（1 轮规划 + 1 轮流式生成）', async () => {
    setRedisClient({
      send: async (cmd: string) => (cmd === 'SET' ? 'OK' : 1),
      set: async () => 'OK',
    } as any)
    const llmCalls: Array<{ url: string; body: any }> = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      llmCalls.push({ url, body })
      if (llmCalls.length === 1) {
        // 第 1 次请求大模型：一轮同时返回 2 个并行工具调用！
        return sseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'get_producer_works',
                        arguments: '{"queries":["柚子社","ゆずソフト"]}',
                      },
                    },
                    {
                      index: 1,
                      id: 'call_2',
                      type: 'function',
                      function: {
                        name: 'get_tag_rankings',
                        arguments: '{"period":"week"}',
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 30 },
          })}\n\n`,
          'data: [DONE]\n\n',
        ])
      }
      // 第 2 次请求大模型：拿到两个并行工具的结果一次性流式输出回答
      return sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content: '柚子社在站内共收录了 13 部作品。' },
              finish_reason: null,
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 220, completion_tokens: 25 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }) as unknown as typeof fetch

    let batchCallsCount = 0
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r-parallel',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: '柚子社作品和热门标签' }],
      },
      cfg: chatConfig(),
      executeTools: async (calls, onStepStart) => {
        batchCallsCount++
        expect(calls).toHaveLength(2)
        return calls.map((c) => {
          const step = { id: c.id, tool: c.name, label: `执行 ${c.name}` }
          onStepStart(step)
          if (c.name === 'get_tag_rankings') {
            return {
              toolCallId: c.id,
              toolName: c.name,
              step,
              resultText: '周榜数据',
              sources: [],
              tagRanking: {
                kind: 'tag_ranking' as const,
                title: '热门标签',
                period: 'week' as const,
                periodLabel: '周榜',
                items: [
                  {
                    rank: 1,
                    id: 'g1',
                    name: '战略模拟游戏(SLG)',
                    views: 41000,
                  },
                ],
              },
            }
          }
          return {
            toolCallId: c.id,
            toolName: c.name,
            step,
            resultText: '柚子社 13 部作品',
            sources: [
              {
                id: 'v198',
                titles_obj: [{ lang: 'zh-Hans', title: '管乐恋曲！' }],
                olang: 'ja',
                coverUrl: 'https://img.test/v198.jpg',
                rating: 7.4,
                releasedFirst: '2006-07-28',
                url: '/v198',
              },
            ],
          }
        })
      },
    })

    expect(res.status).toBe(200)
    const events = await readSseEvents(res)
    // 2 个工具调用在 1 次 batch 里并行跑完，总共只请求了 2 次大模型（而非 3 次！）
    expect(batchCallsCount).toBe(1)
    expect(llmCalls).toHaveLength(2)
    expect(llmCalls[0].url).toBe('http://llm.test/v1/chat/completions')

    const widgetEvt = events.find((e) => e.type === 'widget')
    expect(widgetEvt).toBeTruthy()
    const sourcesEvt = events.find((e) => e.type === 'sources')
    expect(sourcesEvt).toBeTruthy()
    const doneEvt = events.find((e) => e.type === 'done') as Extract<
      ChatEvent,
      { type: 'done' }
    >
    expect(doneEvt.steps).toHaveLength(2)
    expect(doneEvt.usage).toEqual({ promptTokens: 320, completionTokens: 55 })
  })
})
