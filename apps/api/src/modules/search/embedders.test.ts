import { describe, expect, test } from 'bun:test'
import { Meilisearch, type Task } from 'meilisearch'
import {
  buildRestEmbedders,
  DEFAULT_EMBEDDER_NAME,
  normalizeEmbedders,
  waitForEmbeddersTask,
} from './embedders'

const input = {
  url: 'https://example.com/v1/embeddings',
  embeddingApiKey: 'sk-test',
  model: 'text-embedding-3-small',
  documentTemplateMaxBytes: 1024,
  documentTemplate: '{{doc.title}}',
}

describe('buildRestEmbedders', () => {
  test('嵌入器名是 default 而非多包一层的 body', () => {
    const embedders = buildRestEmbedders(input)
    expect(Object.keys(embedders ?? {})).toEqual([DEFAULT_EMBEDDER_NAME])
    expect(DEFAULT_EMBEDDER_NAME).toBe('default')
    expect(embedders).not.toHaveProperty('body')
  })

  test('鉴权走官方 apiKey 字段而非 headers.Authorization', () => {
    expect(buildRestEmbedders(input)).toEqual({
      default: {
        source: 'rest',
        url: input.url,
        apiKey: input.embeddingApiKey,
        request: { model: input.model, input: ['{{text}}', '{{..}}'] },
        documentTemplateMaxBytes: input.documentTemplateMaxBytes,
        response: { data: [{ embedding: '{{embedding}}' }, '{{..}}'] },
        documentTemplate: input.documentTemplate,
      },
    })
    expect(buildRestEmbedders(input)?.default).not.toHaveProperty('headers')
  })

  test('apiKey 去掉用户习惯带上的 Bearer 前缀，避免双前缀', () => {
    const embedders = buildRestEmbedders({
      ...input,
      embeddingApiKey: 'Bearer sk-test',
    })
    expect(embedders?.default).toMatchObject({ apiKey: 'sk-test' })
    expect(embedders?.default).not.toHaveProperty('headers')
  })

  test('apiKey 为空/未传时省略该字段（部分更新保留旧密钥）', () => {
    const { embeddingApiKey: _omit, ...withoutKey } = input
    expect(
      buildRestEmbedders({ ...input, embeddingApiKey: '  ' })?.default,
    ).not.toHaveProperty('apiKey')
    expect(buildRestEmbedders(withoutKey)?.default).not.toHaveProperty('apiKey')
  })

  test('文档模板为空/未传时省略该字段回落 Meilisearch 默认值', () => {
    const { documentTemplate: _omit, ...withoutTemplate } = input
    const empty = buildRestEmbedders({ ...input, documentTemplate: '' })
    const omitted = buildRestEmbedders(withoutTemplate)
    expect(empty?.default).not.toHaveProperty('documentTemplate')
    expect(omitted?.default).not.toHaveProperty('documentTemplate')
  })

  test('可指定其它嵌入器名', () => {
    expect(Object.keys(buildRestEmbedders(input, 'custom') ?? {})).toEqual([
      'custom',
    ])
  })
})

describe('normalizeEmbedders', () => {
  test('REST 形状（apiKey/request.model）归一化为前端扁平形状，密钥不回显', () => {
    const raw = {
      default: {
        source: 'rest',
        url: input.url,
        apiKey: input.embeddingApiKey,
        request: { model: input.model, input: ['{{text}}', '{{..}}'] },
        response: { data: [{ embedding: '{{embedding}}' }, '{{..}}'] },
        documentTemplateMaxBytes: input.documentTemplateMaxBytes,
        documentTemplate: input.documentTemplate,
      },
    }
    expect(normalizeEmbedders(raw)).toEqual({
      default: {
        source: 'rest',
        url: input.url,
        apiKey: '',
        hasApiKey: true,
        model: input.model,
        documentTemplateMaxBytes: input.documentTemplateMaxBytes,
        documentTemplate: input.documentTemplate,
      },
    })
  })

  test('Meilisearch 掩码 apiKey 不会被当作真实密钥返回（只标记 hasApiKey）', () => {
    const masked = normalizeEmbedders({
      default: {
        source: 'rest',
        url: input.url,
        apiKey: 'sk-xxxxxxxx...',
        request: { model: input.model },
      },
    })
    expect(masked.default?.apiKey).toBe('')
    expect(masked.default?.apiKey).not.toContain('...')
    expect(masked.default?.hasApiKey).toBe(true)
  })

  test('兼容历史 headers.Authorization 写入（含 Bearer 前缀与裸 key），同样不回显', () => {
    const bare = normalizeEmbedders({
      default: {
        source: 'rest',
        url: input.url,
        headers: { Authorization: input.embeddingApiKey },
        request: { model: input.model },
      },
    })
    expect(bare.default?.apiKey).toBe('')
    expect(bare.default?.hasApiKey).toBe(true)
    expect(bare.default?.model).toBe(input.model)
    expect(bare.default?.documentTemplate).toBe('')

    const bearer = normalizeEmbedders({
      default: {
        source: 'rest',
        url: input.url,
        headers: { authorization: 'Bearer sk-legacy' },
        request: { model: input.model },
      },
    })
    expect(bearer.default?.apiKey).toBe('')
    expect(bearer.default?.hasApiKey).toBe(true)

    const none = normalizeEmbedders({
      default: {
        source: 'rest',
        url: input.url,
        request: { model: input.model },
      },
    })
    expect(none.default?.hasApiKey).toBe(false)
  })

  test('写入形状经归一化可回填 url/model/模板/maxBytes 并标记密钥已配置', () => {
    const written = buildRestEmbedders({
      url: input.url,
      embeddingApiKey: input.embeddingApiKey,
      model: input.model,
      documentTemplateMaxBytes: input.documentTemplateMaxBytes,
      documentTemplate: input.documentTemplate,
    })
    expect(normalizeEmbedders(written)).toEqual({
      default: {
        source: 'rest',
        url: input.url,
        apiKey: '',
        hasApiKey: true,
        model: input.model,
        documentTemplateMaxBytes: input.documentTemplateMaxBytes,
        documentTemplate: input.documentTemplate,
      },
    })
  })

  test('空/异常输入返回空对象，不抛错', () => {
    expect(normalizeEmbedders(null)).toEqual({})
    expect(normalizeEmbedders(undefined)).toEqual({})
    expect(normalizeEmbedders({})).toEqual({})
    expect(normalizeEmbedders({ default: null })).toEqual({})
  })
})

function task(overrides: Partial<Task>): Task {
  return {
    uid: 7,
    batchUid: null,
    canceledBy: null,
    error: null,
    duration: null,
    startedAt: null,
    finishedAt: null,
    indexUid: 'galzy_games',
    status: 'succeeded',
    type: 'settingsUpdate',
    enqueuedAt: '2026-12-19T00:00:00Z',
    ...overrides,
  } as Task
}

describe('waitForEmbeddersTask', () => {
  test('任务 succeeded 时返回任务结果', async () => {
    const succeeded = task({ status: 'succeeded' })
    const result = await waitForEmbeddersTask(
      { waitForTask: async () => succeeded },
      7,
    )
    expect(result).toBe(succeeded)
  })

  test('任务 failed 时抛错并透传 Meilisearch 错误消息', async () => {
    const failed = task({
      status: 'failed',
      error: {
        message: 'Invalid API key',
        code: 'invalid_api_key',
        type: 'invalid_request',
        link: 'https://docs.meilisearch.com',
      },
    })
    await expect(
      waitForEmbeddersTask({ waitForTask: async () => failed }, 7),
    ).rejects.toThrow('Embedders 更新失败：Invalid API key')
  })

  test('任务 canceled 时抛错', async () => {
    const canceled = task({ status: 'canceled' })
    await expect(
      waitForEmbeddersTask({ waitForTask: async () => canceled }, 7),
    ).rejects.toThrow(/Embedders 更新失败/)
  })

  test('等待任务本身超时/网络失败时抛错', async () => {
    await expect(
      waitForEmbeddersTask(
        {
          waitForTask: async () => {
            throw new Error('Task timed out')
          },
        },
        7,
      ),
    ).rejects.toThrow('Embedders 更新任务未完成：Task timed out')
  })
})

describe('HTTP 往返（stub Meilisearch）', () => {
  test('PATCH 请求体用 apiKey 字段，failed 任务抛出 Meilisearch 消息', async () => {
    let received: unknown = null
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (
          req.method === 'PATCH' &&
          url.pathname === '/indexes/galzy_games/settings/embedders'
        ) {
          received = await req.json()
          return Response.json({
            taskUid: 9,
            indexUid: 'galzy_games',
            status: 'enqueued',
            type: 'settingsUpdate',
            enqueuedAt: '2026-12-19T00:00:00Z',
          })
        }
        if (req.method === 'GET' && url.pathname === '/tasks/9') {
          return Response.json({
            uid: 9,
            batchUid: null,
            canceledBy: null,
            indexUid: 'galzy_games',
            status: 'failed',
            type: 'settingsUpdate',
            enqueuedAt: '2026-12-19T00:00:00Z',
            error: {
              message: 'invalid_api_key',
              code: 'invalid_api_key',
              type: 'invalid_request',
              link: 'https://docs.meilisearch.com',
            },
          })
        }
        return new Response('not found', { status: 404 })
      },
    })
    try {
      const client = new Meilisearch({
        host: server.url.origin,
        apiKey: 'master-key-for-test',
      })
      const enqueued = await client
        .index('galzy_games')
        .updateEmbedders(buildRestEmbedders(input))
      expect(received).toEqual(
        buildRestEmbedders(input) && {
          default: expect.objectContaining({
            source: 'rest',
            url: input.url,
            apiKey: input.embeddingApiKey,
          }),
        },
      )
      await expect(
        waitForEmbeddersTask(client.tasks, enqueued.taskUid, {
          timeout: 2000,
          interval: 10,
        }),
      ).rejects.toThrow('Embedders 更新失败：invalid_api_key')
    } finally {
      server.stop(true)
    }
  })
})
