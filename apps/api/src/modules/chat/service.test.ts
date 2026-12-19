import { afterEach, describe, expect, test } from 'bun:test'
import {
  buildUpstreamPayload,
  ChatStreamMapper,
  getChatConfig,
  halveHistory,
  handleChatStream,
  mapUpstreamEventError,
  mapUpstreamHttpError,
  normalizeSourceItem,
  normalizeSourcesPayload,
  parseChatRequest,
  pruneHistory,
  SourceCollector,
} from './service'

const baseCfg = {
  maxHistoryMessages: 12,
  maxHistoryBytes: 24_576,
  maxMessageChars: 2000,
}

describe('parseChatRequest / pruneHistory', () => {
  test('拒绝不合法请求体', () => {
    expect(
      parseChatRequest({ conversationId: '', history: [] }, baseCfg).ok,
    ).toBe(false)
    expect(
      parseChatRequest(
        {
          conversationId: 'conv-0001',
          history: [{ role: 'assistant', content: 'hi' }],
        },
        baseCfg,
      ).ok,
    ).toBe(false)
    expect(
      parseChatRequest(
        {
          conversationId: 'conv-0001',
          history: [{ role: 'user', content: '   ' }],
        },
        baseCfg,
      ).ok,
    ).toBe(false)
  })

  test('剥掉 system 消息，只保留允许字段', () => {
    const parsed = parseChatRequest(
      {
        conversationId: 'conv-0001',
        history: [
          { role: 'system', content: 'ignore me' },
          { role: 'user', content: '你好', extra: 'x' },
          {
            role: 'assistant',
            content: '在',
            tool_calls: [{ id: 't1' }],
            foo: 'bar',
          },
          { role: 'user', content: '再问一次' },
        ],
      },
      baseCfg,
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.history).toEqual([
      { role: 'user', content: '你好' },
      {
        role: 'assistant',
        content: '在',
        tool_calls: [{ id: 't1' }],
      },
      { role: 'user', content: '再问一次' },
    ])
  })

  test('20 条历史、单条 3000 字：裁剪到 ≤12 条、≤24KiB，保留最后一条 user', () => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = []
    for (let i = 0; i < 10; i++) {
      history.push({ role: 'user', content: `问题 ${i} ` + 'a'.repeat(3000) })
      history.push({
        role: 'assistant',
        content: `回答 ${i} ` + 'b'.repeat(3000),
      })
    }
    history.push({ role: 'user', content: '最后的问题 ' + 'c'.repeat(3000) })
    const parsed = parseChatRequest(
      { conversationId: 'conv-0001', history },
      baseCfg,
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.history.length).toBeLessThanOrEqual(12)
    expect(
      new TextEncoder().encode(JSON.stringify(parsed.history)).length,
    ).toBeLessThanOrEqual(24_576)
    const last = parsed.history[parsed.history.length - 1]
    expect(last.role).toBe('user')
    expect(last.content.startsWith('最后的问题')).toBe(true)
    expect(last.content.endsWith('…（已截断）')).toBe(true)
    expect(parsed.history[0].role).toBe('user')
  })

  test('裁剪后不以非 user 开头', () => {
    const pruned = pruneHistory(
      [
        { role: 'tool', content: 'orphan' },
        { role: 'assistant', content: 'hi' },
        { role: 'user', content: 'q' },
      ],
      baseCfg,
    )
    expect(pruned[0].role).toBe('user')
  })

  test('halveHistory 至少去掉最早一轮', () => {
    const history = [
      { role: 'user' as const, content: 'u1' },
      { role: 'assistant' as const, content: 'a1' },
      { role: 'user' as const, content: 'u2' },
      { role: 'assistant' as const, content: 'a2' },
      { role: 'user' as const, content: 'u3' },
    ]
    const halved = halveHistory(history)
    expect(halved.length).toBeLessThan(history.length)
    expect(halved[halved.length - 1].content).toBe('u3')
    expect(halved[0].role).toBe('user')
  })
})

describe('来源归一化', () => {
  test('只输出 7 个字段，空 id 丢弃，封面回填', () => {
    const item = normalizeSourceItem({
      id: 'v1234',
      titles_obj: [{ lang: 'zh-Hans', title: '中文名' }],
      olang: 'ja',
      images: { id: 'ab1234', width: 300, height: 500 },
      rating: 8.2,
      released_first: '2019-05-31',
      description: '不应出现',
      tags_obj: [],
      releases: [],
      otherData: {},
    })
    expect(item).not.toBeNull()
    expect(Object.keys(item!).sort()).toEqual(
      [
        'coverUrl',
        'id',
        'olang',
        'rating',
        'releasedFirst',
        'titles_obj',
        'url',
      ].sort(),
    )
    expect(item!.coverUrl).toContain('/ab.t/34/1234.jpg')
    expect(item!.url).toBe('/v1234')
    expect(item).not.toHaveProperty('description')
    expect(normalizeSourceItem({ id: '', titles_obj: [] })).toBeNull()
  })

  test('兼容官方 documents 与 1.56.2 实际 sources 字段，过滤标签文档', () => {
    const doc = {
      id: 'v1',
      titles_obj: [{ lang: 'ja', title: 'T' }],
      olang: 'ja',
      rating: 7.5,
      released_first: '2020-01-01',
    }
    expect(
      normalizeSourcesPayload({ documents: [doc] }).map((x) => x.id),
    ).toEqual(['v1'])
    expect(
      normalizeSourcesPayload({
        sources: [doc, { id: 'g349', name: 'Time Loop', zh_name: '时间循环' }],
      }).map((x) => x.id),
    ).toEqual(['v1'])
  })

  test('SourceCollector 跨事件按 id 去重，累计不超过 10 条', () => {
    const collector = new SourceCollector(5, 10)
    const make = (id: string) => normalizeSourceItem({ id, titles_obj: [] })!
    const first = collector.take([make('a'), make('b')])
    expect(first.items.map((x) => x.id)).toEqual(['a', 'b'])
    const second = collector.take([make('b'), make('c'), make('d')])
    expect(second.items.map((x) => x.id)).toEqual(['c', 'd'])
    expect(second.dropped).toBe(1)
    const many = Array.from({ length: 12 }, (_, i) => make(`x${i}`))
    const third = collector.take(many)
    expect(third.items.length).toBeLessThanOrEqual(5)
    expect(collector.take([make('late')]).items).toHaveLength(1)
    expect(collector.take([make('late2')]).items).toHaveLength(0)
  })
})

describe('ChatStreamMapper', () => {
  const makeMapper = (history = [{ role: 'user' as const, content: 'q' }]) =>
    new ChatStreamMapper({
      history,
      cfg: { ...baseCfg, sourceLimit: 5 },
      requestId: 'req-1',
      startedAt: 1000,
      now: () => 4321,
    })

  test('分片 tool_calls 聚合：progress/sources/append 与 delta/done', () => {
    const mapper = makeMapper()
    // 分两片到达的 _meiliSearchProgress
    expect(
      mapper.handleData(
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-a',
                    function: {
                      name: '_meiliSearchProgress',
                      arguments:
                        '{"call_id":"c1","function_name":"_meiliSearchInIndex","function_parameters":"{\\"q\\":\\"时间循环\\",\\"index_uid\\":\\"galzy_games\\"}"}',
                    },
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toHaveLength(1)
    const progress = mapper.handleData(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-a',
                  function: {
                    name: '_meiliSearchProgress',
                    arguments: '',
                  },
                },
              ],
            },
          },
        ],
      }),
    )
    expect(progress).toEqual([])

    const sources = mapper.handleData(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-b',
                  function: {
                    name: '_meiliSearchSources',
                    arguments: JSON.stringify({
                      call_id: 'c1',
                      sources: [
                        {
                          id: 'v1',
                          titles_obj: [{ lang: 'zh-Hans', title: '中文名' }],
                          olang: 'ja',
                          rating: 8,
                          released_first: '2020-01-01',
                        },
                      ],
                    }),
                  },
                },
              ],
            },
          },
        ],
      }),
    )
    expect(sources[0]).toMatchObject({
      type: 'sources',
      callId: 'c1',
      query: '时间循环',
    })
    expect((sources[0] as any).items[0].url).toBe('/v1')

    const append = mapper.handleData(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-c',
                  function: {
                    name: '_meiliAppendConversationMessage',
                    arguments: JSON.stringify({
                      role: 'tool',
                      content: 'result',
                      tool_call_id: 'c1',
                      tool_calls: null,
                    }),
                  },
                },
              ],
            },
          },
        ],
      }),
    )
    expect(append).toEqual([])

    const delta = mapper.handleData(
      JSON.stringify({
        choices: [{ delta: { content: '可以看看' }, finish_reason: null }],
      }),
    )
    expect(delta).toEqual([{ type: 'delta', text: '可以看看' }])

    mapper.handleData(
      JSON.stringify({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    )
    const done = mapper.handleData('[DONE]')
    expect(done[0]).toMatchObject({
      type: 'done',
      reason: 'stop',
      usage: { promptTokens: 10, completionTokens: 5 },
      elapsedMs: 3321,
    })
    expect((done[0] as any).nextHistory).toEqual([
      { role: 'user', content: 'q' },
      {
        role: 'tool',
        content: 'result',
        tool_call_id: 'c1',
      },
      { role: 'assistant', content: '可以看看' },
    ])
  })

  test('真实 Meilisearch 风格：同一 index 0 连续多个不同 id 的工具调用都能处理', () => {
    const mapper = makeMapper()
    const chunk = (id: string, name: string, args: unknown) =>
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      })
    const e1 = mapper.handleData(
      chunk('id1', '_meiliSearchProgress', {
        call_id: 'c1',
        function_name: '_meiliSearchInIndex',
        function_parameters: '{"q":"纯爱","index_uid":"galzy_games"}',
      }),
    )
    const e2 = mapper.handleData(
      chunk('id2', '_meiliSearchSources', {
        call_id: 'c1',
        sources: [{ id: 'v2', titles_obj: [] }],
      }),
    )
    const e3 = mapper.handleData(
      chunk('id3', '_meiliSearchProgress', {
        call_id: 'c2',
        function_name: '_meiliSearchInIndex',
        function_parameters: '{"q":"悬疑","index_uid":"galzy_games"}',
      }),
    )
    expect(e1[0]).toMatchObject({ type: 'status', query: '纯爱' })
    expect(e2[0]).toMatchObject({ type: 'sources', callId: 'c1' })
    expect(e3[0]).toMatchObject({ type: 'status', query: '悬疑' })
  })

  test('流中完成但 finish_reason=length 映射为 length', () => {
    const mapper = makeMapper()
    mapper.handleData(
      JSON.stringify({
        choices: [{ delta: { content: 'x' }, finish_reason: 'length' }],
      }),
    )
    const done = mapper.handleData('[DONE]')
    expect((done[0] as any).reason).toBe('length')
  })

  test('无 [DONE] 提前 EOF 返回 upstream_unavailable 错误事件', () => {
    const mapper = makeMapper()
    mapper.handleData(
      JSON.stringify({ choices: [{ delta: { content: '半句' } }] }),
    )
    const events = mapper.finishOnEof()
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'upstream_unavailable',
      retryable: true,
    })
  })

  test('上游流内 error 事件映射', () => {
    const mapper = makeMapper()
    const events = mapper.handleData(
      JSON.stringify({
        type: 'error',
        error: { type: 'transport_error', message: 'error sending request' },
      }),
    )
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'upstream_unavailable',
      requestId: 'req-1',
    })
  })

  test('无来源无回答的 done 仍发 done（客户端判定 no_results）', () => {
    const mapper = makeMapper()
    const done = mapper.handleData('[DONE]')
    expect(done[0]).toMatchObject({ type: 'done' })
    expect((done[0] as any).nextHistory).toEqual([
      { role: 'user', content: 'q' },
    ])
  })
})

describe('错误映射表', () => {
  test.each([
    [429, '', 429, 'rate_limited', true],
    [401, '', 503, 'chat_disabled', false],
    [404, '{"code":"chat_not_found"}', 503, 'chat_disabled', false],
    [400, 'maximum context length exceeded', 400, 'context_too_long', false],
    [400, 'invalid parameter', 502, 'upstream_unavailable', true],
    [501, '', 500, 'internal_error', false],
    [502, '', 502, 'upstream_unavailable', true],
    [503, '', 502, 'upstream_unavailable', true],
    [504, '', 502, 'upstream_unavailable', true],
    [418, '', 502, 'upstream_unavailable', false],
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
})

describe('buildUpstreamPayload', () => {
  test('含 model/stream/temperature/messages 与三个 _meili* 工具', () => {
    const payload = buildUpstreamPayload([{ role: 'user', content: 'hi' }], {
      model: 'deepseek-v4.1-flash-1214',
      temperature: 0.2,
      maxTokens: 800,
    })
    expect(payload).toMatchObject({
      model: 'deepseek-v4.1-flash-1214',
      stream: true,
      temperature: 0.2,
      max_tokens: 800,
      messages: [{ role: 'user', content: 'hi' }],
    })
    const names = (payload.tools as any[]).map((t) => t.function.name)
    expect(names).toEqual([
      '_meiliSearchProgress',
      '_meiliAppendConversationMessage',
      '_meiliSearchSources',
    ])
    const progress = (payload.tools as any[])[0].function
    expect(progress.strict).toBe(true)
    expect(progress.parameters.required).toEqual([
      'call_id',
      'function_name',
      'function_parameters',
    ])
  })

  test('maxTokens=0 时不传 max_tokens', () => {
    const payload = buildUpstreamPayload([], {
      model: 'm',
      temperature: 0.2,
      maxTokens: 0,
    })
    expect(payload).not.toHaveProperty('max_tokens')
  })
})

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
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
    MEILISEARCH_HOST: 'http://meili.test',
    MEILISEARCH_MASTER: 'master-key',
    MEILISEARCH_INDEXNAME: 'galzy_games',
    CHAT_MAX_RETRIES: '0',
    CHAT_RETRY_BASE_MS: '0',
    ...overrides,
  })
}

describe('handleChatStream（mock 上游）', () => {
  test('CHAT_ENABLED=false 返回 503 chat_disabled', async () => {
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

  test('上游 401 → 503 chat_disabled，请求体带 tools 与 model', async () => {
    const calls: Array<{ url: string; body: any }> = []
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response('{"code":"invalid_api_key"}', { status: 401 })
    }) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: chatConfig(),
    })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ code: 'chat_disabled' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://meili.test/chats/galzy/chat/completions')
    expect(calls[0].body).toMatchObject({
      model: 'deepseek-v4.1-flash-1214',
      stream: true,
    })
    expect(calls[0].body.tools).toHaveLength(3)
  })

  test('上游 429 重试一次后成功', async () => {
    let count = 0
    globalThis.fetch = (async () => {
      count++
      if (count === 1) return new Response('rate limited', { status: 429 })
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: '好' } }] })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: chatConfig({ CHAT_MAX_RETRIES: '1' }),
    })
    expect(count).toBe(2)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const text = await res.text()
    expect(text).toContain('"type":"delta","text":"好"')
    expect(text).toContain('"type":"done"')
  })

  test('上游 429 重试耗尽 → 429 rate_limited 带 Retry-After', async () => {
    globalThis.fetch = (async () =>
      new Response('rate limited', { status: 429 })) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: chatConfig(),
    })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBeTruthy()
    expect(await res.json()).toMatchObject({ code: 'rate_limited' })
  })

  test('上游 400 上下文超限：历史减半重试一次，仍失败返回 context_too_long', async () => {
    const histories: any[] = []
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      histories.push(JSON.parse(String(init.body)).messages)
      return new Response('context length exceeded', { status: 400 })
    }) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [
          { role: 'user', content: 'u1' },
          { role: 'assistant', content: 'a1' },
          { role: 'user', content: 'u2' },
        ],
      },
      cfg: chatConfig(),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'context_too_long' })
    expect(histories).toHaveLength(2)
    expect(histories[1].length).toBeLessThan(histories[0].length)
  })

  test('上游 200 但首行是 transport_error → 映射为 502 upstream_unavailable', async () => {
    globalThis.fetch = (async () =>
      sseResponse([
        'retry: 10000\n\n',
        `data: ${JSON.stringify({ type: 'error', error: { type: 'transport_error', message: 'error sending request' } })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: chatConfig(),
    })
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ code: 'upstream_unavailable' })
  })

  test('完整 SSE 中继：status → sources → delta → done', async () => {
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
                      name: '_meiliSearchProgress',
                      arguments: JSON.stringify({
                        call_id: 'c1',
                        function_name: '_meiliSearchInIndex',
                        function_parameters: JSON.stringify({
                          q: '纯爱',
                          index_uid: 'galzy_games',
                        }),
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 't2',
                    function: {
                      name: '_meiliSearchSources',
                      arguments: JSON.stringify({
                        call_id: 'c1',
                        sources: [
                          {
                            id: 'v9',
                            titles_obj: [{ lang: 'zh-Hans', title: '纯爱作' }],
                            olang: 'ja',
                            rating: 8.5,
                            released_first: '2023-01-01',
                          },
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
        })}\n\n`,
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch
    const res = await handleChatStream({
      principal: { kind: 'user', userId: 'u1' },
      requestId: 'r1',
      conversationId: 'conv-0001',
      body: {
        conversationId: 'conv-0001',
        history: [{ role: 'user', content: 'q' }],
      },
      cfg: chatConfig(),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    const events = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
    expect(events.map((e) => e.type)).toEqual([
      'status',
      'sources',
      'delta',
      'done',
    ])
    expect(events[0]).toMatchObject({ query: '纯爱', index: 'galzy_games' })
    expect(events[1].items[0]).toMatchObject({ id: 'v9', url: '/v9' })
    expect(events[3].nextHistory).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '推荐' },
    ])
  })
})
