import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * 保存后推送 Meilisearch 与 GET 比对的 HTTP 往返测试（stub 一个 Meilisearch 实例）。
 *
 * 覆盖：
 * - workspace（source openAi 的 baseUrl/apiKey）与 default embedder（url/apiKey/model）的请求形状；
 * - 推之前幂等开启 chatCompletions 实验特性；feature_not_enabled 开启后重试一次；开启失败 issues；
 * - 生效 apiKey 为空时继续推送但不带 apiKey，sync.ok=false 且 issues 写「未配置 API Key」；
 * - 生效 apiBase 为空时跳过推送，issues 写「未配置网关地址」；
 * - GET sync 三态：一致 / 不一致 / Meilisearch 不可达仍返回结果（不抛错）；
 * - 结果/错误里不含 apiKey。
 */

type StubState = {
  experimentalCalls: Array<Record<string, unknown>>
  chatCalls: Array<Record<string, unknown>>
  embedderCalls: Array<Record<string, unknown>>
  chatFeatureReady: boolean
  /** 前 N 次 /experimental-features 请求失败（模拟开启失败） */
  failExperimentalFirstN: number
  experimentalCallsCount: number
  /** GET 用：当前 workspace / embedder 配置 */
  workspaceBaseUrl: string
  workspaceApiKey: string
  embedderUrl: string
  embedderModel: string
  embedderApiKey: string
  chatsGetFails: boolean
  embeddersGetFails: boolean
}

function createStub() {
  const state: StubState = {
    experimentalCalls: [],
    chatCalls: [],
    embedderCalls: [],
    chatFeatureReady: false,
    failExperimentalFirstN: 0,
    experimentalCallsCount: 0,
    workspaceBaseUrl: '',
    workspaceApiKey: '',
    embedderUrl: '',
    embedderModel: '',
    embedderApiKey: '',
    chatsGetFails: false,
    embeddersGetFails: false,
  }
  const unreachableBody = {
    message: 'service unavailable',
    code: 'internal',
    type: 'internal',
    link: '',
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
          return Response.json(unreachableBody, { status: 503 })
        }
        if (body.chatCompletions === true) state.chatFeatureReady = true
        return Response.json({ chatCompletions: state.chatFeatureReady })
      }
      if (req.method === 'GET' && url.pathname === '/chats/galzy/settings') {
        if (state.chatsGetFails) {
          return Response.json(unreachableBody, { status: 503 })
        }
        return Response.json({
          source: 'openAi',
          baseUrl: state.workspaceBaseUrl,
          apiKey: state.workspaceApiKey,
          prompts: {},
        })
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
        if (state.embeddersGetFails) {
          return Response.json(unreachableBody, { status: 503 })
        }
        return Response.json({
          default: {
            source: 'rest',
            url: state.embedderUrl,
            apiKey: state.embedderApiKey,
            request: {
              model: state.embedderModel,
              input: ['{{text}}', '{{..}}'],
            },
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
  apiKey: 'sk-test-api-key',
  chatModel: 'db-chat-model',
  embeddingModel: 'BAAI/bge-m3',
}

let syncMod: typeof import('./ai-settings-service')
let stub: ReturnType<typeof createStub>
let originalFetch: typeof fetch

const ENV_KEYS = [
  'MEILISEARCH_HOST',
  'MEILISEARCH_MASTER',
  'MEILISEARCH_INDEXNAME',
  'CHAT_WORKSPACE',
  'EMAIL_KEY',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
] as const
const originalEnv: Record<string, string | undefined> = {}

beforeAll(async () => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key]
  // 先起 stub，再设置 Meili 环境变量并动态 import（MeiliClient 在模块加载时读取 host/key）
  stub = createStub()
  // 同一进程里其它测试文件可能已先 import @api/libs 创建了 MeiliClient（host 默认为
  // localhost:7700）：把发往 Meilisearch 默认地址的请求重写到 stub，保证结果与执行顺序无关。
  originalFetch = globalThis.fetch
  const stubOrigin = stub.server.url.origin
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    if (url.startsWith('http://localhost:7700')) {
      const rewritten = stubOrigin + url.slice('http://localhost:7700'.length)
      return originalFetch(
        typeof input === 'string' || input instanceof URL
          ? rewritten
          : new Request(rewritten, input),
        init,
      )
    }
    return originalFetch(input, init)
  }) as typeof fetch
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
  if (originalFetch) globalThis.fetch = originalFetch
  stub?.server.stop(true)
  // 还原环境变量，避免污染同进程的其它测试文件（如 DB 集成测试的 DATABASE_URL 门控）
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
})

function resetStub() {
  stub.state.experimentalCalls.length = 0
  stub.state.chatCalls.length = 0
  stub.state.embedderCalls.length = 0
  stub.state.chatFeatureReady = false
  stub.state.failExperimentalFirstN = 0
  stub.state.experimentalCallsCount = 0
  stub.state.workspaceBaseUrl = ''
  stub.state.workspaceApiKey = ''
  stub.state.embedderUrl = ''
  stub.state.embedderModel = ''
  stub.state.embedderApiKey = ''
  stub.state.chatsGetFails = false
  stub.state.embeddersGetFails = false
}

describe('syncToMeilisearch（stub Meilisearch）', () => {
  test('成功：workspace 与 default embedder 的推送值取自生效配置，且先开启 chatCompletions', async () => {
    resetStub()
    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result).toEqual({ ok: true, issues: [] })

    expect(stub.state.experimentalCalls).toContainEqual({
      chatCompletions: true,
    })

    expect(stub.state.chatCalls).toHaveLength(1)
    expect(stub.state.chatCalls[0]).toEqual({
      source: 'openAi',
      baseUrl: EFFECTIVE.apiBase,
      apiKey: EFFECTIVE.apiKey,
    })

    expect(stub.state.embedderCalls).toHaveLength(1)
    const embedder = (
      stub.state.embedderCalls[0] as { default: Record<string, unknown> }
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

  test('生效 apiKey 为空：继续推送（不带 apiKey 字段），sync.ok=false 且 issues 写「未配置 API Key」', async () => {
    resetStub()
    const result = await syncMod.syncToMeilisearch({
      ...EFFECTIVE,
      apiKey: '',
    })
    expect(result.ok).toBe(false)
    expect(result.issues).toContain('未配置 API Key')
    // 推送继续但请求体不带 apiKey（保留 Meilisearch 旧 key）
    expect(stub.state.chatCalls).toHaveLength(1)
    expect(stub.state.chatCalls[0]).not.toHaveProperty('apiKey')
    const embedder = (
      stub.state.embedderCalls[0] as { default: Record<string, unknown> }
    ).default
    expect(embedder).not.toHaveProperty('apiKey')
    expect(JSON.stringify(result)).not.toContain('sk-')
  })

  test('生效 apiBase 为空：跳过推送，issues 写「未配置网关地址」', async () => {
    resetStub()
    const result = await syncMod.syncToMeilisearch({
      ...EFFECTIVE,
      apiBase: '',
    })
    expect(result).toEqual({ ok: false, issues: ['未配置网关地址'] })
    expect(stub.state.chatCalls).toHaveLength(0)
    expect(stub.state.embedderCalls).toHaveLength(0)
    expect(stub.state.experimentalCalls).toHaveLength(0)
  })

  test('feature_not_enabled：开启实验特性后重试一次推送并成功', async () => {
    resetStub()
    // 第一次（推之前的幂等开启）失败 → 推送收到 feature_not_enabled → 重试开启成功 → 重试推送成功
    stub.state.failExperimentalFirstN = 1

    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result).toEqual({ ok: true, issues: [] })
    expect(stub.state.chatCalls).toHaveLength(2)
    expect(stub.state.experimentalCallsCount).toBeGreaterThanOrEqual(2)
    expect(stub.state.embedderCalls).toHaveLength(1)
  })

  test('开启实验特性也失败：sync.ok=false，issues 写明 feature_not_enabled 且不含 apiKey', async () => {
    resetStub()
    stub.state.failExperimentalFirstN = 99

    const result = await syncMod.syncToMeilisearch(EFFECTIVE)
    expect(result.ok).toBe(false)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toContain('feature_not_enabled')
    expect(result.issues[0]).toContain('workspace 设置')
    expect(JSON.stringify(result)).not.toContain(EFFECTIVE.apiKey)
    expect(stub.state.embedderCalls).toHaveLength(1)
  })
})

describe('checkMeilisearchSync（GET 的 sync 三态）', () => {
  test('一致：sync.ok=true, issues=[]', async () => {
    resetStub()
    stub.state.workspaceBaseUrl = EFFECTIVE.apiBase
    stub.state.workspaceApiKey = 'sk-xxxx...'
    stub.state.embedderUrl = `${EFFECTIVE.apiBase}/embeddings`
    stub.state.embedderModel = EFFECTIVE.embeddingModel
    stub.state.embedderApiKey = 'sk-xxxx...'

    const result = await syncMod.checkMeilisearchSync(EFFECTIVE)
    expect(result).toEqual({ ok: true, issues: [] })
  })

  test('不一致：列出 workspace.baseUrl 与 default embedder url/模型差异', async () => {
    resetStub()
    stub.state.workspaceBaseUrl = 'https://other.example.com/v1'
    stub.state.workspaceApiKey = 'sk-xxxx...'
    stub.state.embedderUrl = 'https://other.example.com/v1/embeddings'
    stub.state.embedderModel = 'old-model'
    stub.state.embedderApiKey = 'sk-xxxx...'

    const result = await syncMod.checkMeilisearchSync(EFFECTIVE)
    expect(result.ok).toBe(false)
    expect(result.issues).toContain('workspace.baseUrl 与保存值不一致')
    expect(result.issues).toContain('default embedder.url 与保存值不一致')
    expect(result.issues).toContain('default embedder 的模型与保存值不一致')
    expect(JSON.stringify(result)).not.toContain(EFFECTIVE.apiKey)
  })

  test('Meilisearch 不可达：不抛错，issues 写「Meilisearch 不可达：<原因>」', async () => {
    resetStub()
    stub.state.chatsGetFails = true
    stub.state.embeddersGetFails = true

    const result = await syncMod.checkMeilisearchSync(EFFECTIVE)
    expect(result.ok).toBe(false)
    expect(
      result.issues.filter((i) => i.startsWith('Meilisearch 不可达')).length,
    ).toBe(1)
    expect(result.issues[0]).toContain('Meilisearch 不可达：')
    // 无法比对，不应误报差异
    expect(result.issues).not.toContain('workspace.baseUrl 与保存值不一致')
  })
})
