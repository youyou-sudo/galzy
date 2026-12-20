import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * 保存后推送 Meilisearch 的 HTTP 往返测试（stub 一个 Meilisearch 实例）。
 *
 * 覆盖：
 * - workspace（source openAi 的 baseUrl/apiKey）与 default embedder（url/apiKey/model）
 *   的请求形状与 DB 一致（acceptance 4 的载荷层验证）；
 * - 推之前幂等开启 chatCompletions 实验特性（PATCH /experimental-features）；
 * - 收到 feature_not_enabled 时开启并重试一次推送；开启失败则 sync.ok=false 且
 *   issues 给出可定位原因，不泄露 apiKey。
 */

type StubState = {
  experimentalCalls: Array<Record<string, unknown>>
  chatCalls: Array<Record<string, unknown>>
  embedderCalls: Array<Record<string, unknown>>
  chatFeatureReady: boolean
  /** 前 N 次 /experimental-features 请求失败（模拟开启失败） */
  failExperimentalFirstN: number
  experimentalCallsCount: number
}

function createStub() {
  const state: StubState = {
    experimentalCalls: [],
    chatCalls: [],
    embedderCalls: [],
    chatFeatureReady: false,
    failExperimentalFirstN: 0,
    experimentalCallsCount: 0,
  }
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (req.method === 'PATCH' && url.pathname === '/experimental-features') {
        state.experimentalCallsCount++
        const body = (await req.json()) as Record<string, unknown>
        state.experimentalCalls.push(body)
        if (state.experimentalCallsCount <= state.failExperimentalFirstN) {
          return Response.json(
            {
              message: 'temporarily unavailable',
              code: 'internal',
              type: 'internal',
              link: '',
            },
            { status: 503 },
          )
        }
        if (body.chatCompletions === true) state.chatFeatureReady = true
        return Response.json({ chatCompletions: state.chatFeatureReady })
      }
      if (req.method === 'PATCH' && url.pathname === '/chats/galzy/settings') {
        const body = (await req.json()) as Record<string, unknown>
        state.chatCalls.push(body)
        if (!state.chatFeatureReady) {
          return Response.json(
            {
              message:
                'Feature `chatCompletions` is not enabled. Enable it with PATCH /experimental-features.',
              code: 'feature_not_enabled',
              type: 'invalid_request',
              link: '',
            },
            { status: 400 },
          )
        }
        return Response.json({
          source: 'openAi',
          baseUrl: body.baseUrl,
          apiKey: '••••',
          prompts: {},
        })
      }
      if (
        req.method === 'GET' &&
        url.pathname === '/indexes/galzy_games/settings/embedders'
      ) {
        return Response.json({
          default: {
            source: 'rest',
            url: 'https://old.example.com/v1/embeddings',
            apiKey: 'sk-xxxx...',
            request: { model: 'old-model', input: ['{{text}}', '{{..}}'] },
            documentTemplateMaxBytes: 600,
            documentTemplate: '{{ doc.titles }} {{ doc.description }}',
            response: { data: [{ embedding: '{{embedding}}' }, '{{..}}'] },
          },
        })
      }
      if (
        req.method === 'PATCH' &&
        url.pathname === '/indexes/galzy_games/settings/embedders'
      ) {
        state.embedderCalls.push((await req.json()) as Record<string, unknown>)
        return Response.json({
          taskUid: 7,
          indexUid: 'galzy_games',
          status: 'enqueued',
          type: 'settingsUpdate',
          enqueuedAt: '2026-12-19T00:00:00Z',
        })
      }
      if (req.method === 'GET' && url.pathname === '/tasks/7') {
        return Response.json({
          uid: 7,
          batchUid: null,
          canceledBy: null,
          indexUid: 'galzy_games',
          status: 'succeeded',
          type: 'settingsUpdate',
          enqueuedAt: '2026-12-19T00:00:00Z',
        })
      }
      return new Response('not found', { status: 404 })
    },
  })
  return { server, state }
}

const EFFECTIVE = {
  enabled: true,
  apiBase: 'https://gateway.example.com/v1',
  apiKey: 'sk-test-only-redaction-check',
  chatModel: 'db-chat-model',
  embeddingModel: 'BAAI/bge-m3',
}

let syncMod: typeof import('./ai-settings-service')
let stub: ReturnType<typeof createStub>

beforeAll(async () => {
  // 先起 stub，再设置 Meili 环境变量并动态 import（MeiliClient 在模块加载时读取 host/key）
  stub = createStub()
  process.env.MEILISEARCH_HOST = stub.server.url.origin
  process.env.MEILISEARCH_MASTER = 'stub-master-key'
  process.env.MEILISEARCH_INDEXNAME = 'galzy_games'
  process.env.CHAT_WORKSPACE = 'galzy'
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'
  syncMod = await import('./ai-settings-service')
})

afterAll(() => {
  stub?.server.stop(true)
})

function resetStub() {
  stub.state.experimentalCalls.length = 0
  stub.state.chatCalls.length = 0
  stub.state.embedderCalls.length = 0
  stub.state.chatFeatureReady = false
  stub.state.failExperimentalFirstN = 0
  stub.state.experimentalCallsCount = 0
}

describe('syncToMeilisearch（stub Meilisearch）', () => {
  test('成功：workspace 与 default embedder 的推送值取自生效配置，且先开启 chatCompletions', async () => {
    resetStub()
    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result).toEqual({ ok: true })

    // 推之前幂等开启 chatCompletions 实验特性
    expect(stub.state.experimentalCalls).toContainEqual({
      chatCompletions: true,
    })

    // workspace：source openAi + baseUrl + apiKey（与 DB 一致）
    expect(stub.state.chatCalls).toHaveLength(1)
    expect(stub.state.chatCalls[0]).toEqual({
      source: 'openAi',
      baseUrl: EFFECTIVE.apiBase,
      apiKey: EFFECTIVE.apiKey,
    })

    // default embedder：url = api_base + /embeddings，apiKey、model = embedding_model，
    // 并保留现有文档模板与最大字节数
    expect(stub.state.embedderCalls).toHaveLength(1)
    const embedder = (
      stub.state.embedderCalls[0] as {
        default: Record<string, unknown>
      }
    ).default
    expect(embedder).toMatchObject({
      source: 'rest',
      url: `${EFFECTIVE.apiBase}/embeddings`,
      apiKey: EFFECTIVE.apiKey,
      request: { model: EFFECTIVE.embeddingModel },
      documentTemplateMaxBytes: 600,
      documentTemplate: '{{ doc.titles }} {{ doc.description }}',
    })
  })

  test('feature_not_enabled：开启实验特性后重试一次推送并成功', async () => {
    resetStub()
    // 第一次（推之前的幂等开启）失败 → 推送收到 feature_not_enabled → 重试开启成功 → 重试推送成功
    stub.state.failExperimentalFirstN = 1

    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result).toEqual({ ok: true })
    // 第一次 chat PATCH 被 feature_not_enabled 拒绝，重试后成功
    expect(stub.state.chatCalls).toHaveLength(2)
    expect(stub.state.experimentalCallsCount).toBeGreaterThanOrEqual(2)
    expect(stub.state.embedderCalls).toHaveLength(1)
  })

  test('开启实验特性也失败：sync.ok=false，issues 写明 feature_not_enabled 且不含 apiKey', async () => {
    resetStub()
    // 所有 /experimental-features 请求都失败（模拟 Meilisearch 不允许开启）
    stub.state.failExperimentalFirstN = 99

    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result.ok).toBe(false)
    expect(result.issues ?? []).toHaveLength(1)
    expect(result.issues?.[0]).toContain('feature_not_enabled')
    expect(result.issues?.[0]).toContain('workspace 设置')
    expect(JSON.stringify(result)).not.toContain(EFFECTIVE.apiKey)
    // 开启失败后 workspace 推送并未成功；embedder 仍尝试推送并成功（它不依赖该特性）
    expect(stub.state.embedderCalls).toHaveLength(1)
  })
})
