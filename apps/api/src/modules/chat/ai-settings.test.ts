import { describe, expect, test } from 'bun:test'
import {
  buildEmbedderSyncInput,
  buildWorkspaceSettingsPayload,
  type ChatAiSettingsRow,
  combineSyncErrors,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  describeSyncError,
  effectiveSettings,
  isFeatureNotEnabled,
  mergeSettingsValues,
  redactSecret,
  toConfigOverrides,
  toSettingsView,
} from './ai-settings'
import { getChatConfig } from './service'

function row(over: Partial<ChatAiSettingsRow> = {}): ChatAiSettingsRow {
  return {
    id: 1,
    enabled: true,
    apiBase: '',
    apiKey: null,
    chatModel: '',
    embeddingModel: '',
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  }
}

const emptyEnv: Record<string, string | undefined> = {}

describe('配置视图（GET 只回 hasApiKey，不回明文）', () => {
  test('DB 无行：回落环境变量，configured=false', () => {
    const env = {
      CHAT_ENABLED: 'true',
      NEWAPI_BASE_URL: 'https://gateway.example.com/v1/',
      NEWAPI_API_KEY: 'sk-env-secret',
      CHAT_MODEL: 'env-chat-model',
      CHAT_EMBED_MODEL: 'env-embed-model',
    }
    const view = toSettingsView(env, null)
    expect(view).toEqual({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1',
      chatModel: 'env-chat-model',
      embeddingModel: 'env-embed-model',
      hasApiKey: true,
      configured: false,
      updatedAt: null,
    })
    // 视图 JSON 里绝不出现密钥明文
    expect(JSON.stringify(view)).not.toContain('sk-env-secret')
    expect(view).not.toHaveProperty('apiKey')
  })

  test('DB 有行：DB 值优先于 env；hasApiKey=true 但不泄露明文', () => {
    const env = {
      CHAT_ENABLED: 'false',
      NEWAPI_BASE_URL: 'https://env.example.com/v1',
      NEWAPI_API_KEY: 'sk-env-secret',
      CHAT_MODEL: 'env-chat-model',
    }
    const view = toSettingsView(
      env,
      row({
        enabled: true,
        apiBase: 'https://db.example.com/v1',
        apiKey: 'sk-db-secret',
        chatModel: 'db-chat-model',
        embeddingModel: 'db-embed-model',
      }),
    )
    expect(view).toMatchObject({
      enabled: true,
      apiBase: 'https://db.example.com/v1',
      chatModel: 'db-chat-model',
      embeddingModel: 'db-embed-model',
      hasApiKey: true,
      configured: true,
    })
    expect(JSON.stringify(view)).not.toContain('sk-db-secret')
    expect(JSON.stringify(view)).not.toContain('sk-env-secret')
  })

  test('DB 行为空串的列回落环境变量 / 默认值', () => {
    const effective = effectiveSettings(
      { CHAT_MODEL: 'env-chat-model' },
      row({ apiBase: '', chatModel: '', embeddingModel: '', apiKey: null }),
    )
    expect(effective.chatModel).toBe('env-chat-model')
    expect(effective.embeddingModel).toBe(DEFAULT_EMBEDDING_MODEL)
    expect(effective.apiKey).toBe('')
    expect(
      effectiveSettings(emptyEnv, row({ chatModel: '', apiKey: null }))
        .chatModel,
    ).toBe(DEFAULT_CHAT_MODEL)
  })

  test('enabled：行存在用行的值（可覆盖 env 的 true/false）', () => {
    expect(
      effectiveSettings({ CHAT_ENABLED: 'true' }, row({ enabled: false }))
        .enabled,
    ).toBe(false)
    expect(
      effectiveSettings({ CHAT_ENABLED: 'false' }, row({ enabled: true }))
        .enabled,
    ).toBe(true)
    expect(effectiveSettings({ CHAT_ENABLED: 'true' }, null).enabled).toBe(true)
  })
})

describe('三态保存（不传=保留 / 空串=清空 / 非空=覆盖）', () => {
  test('不传 apiKey：values 不含 apiKey 键（upsert 不覆盖已有列）', () => {
    const values = mergeSettingsValues({ chatModel: 'new-model' })
    expect('apiKey' in values).toBe(false)
    expect(values.chatModel).toBe('new-model')
    expect('apiBase' in values).toBe(false)
    expect(values.updatedAt).toBeInstanceOf(Date)
  })

  test('apiKey 空串 / 纯空白：清空为 null', () => {
    expect(mergeSettingsValues({ apiKey: '' }).apiKey).toBeNull()
    expect(mergeSettingsValues({ apiKey: '   ' }).apiKey).toBeNull()
  })

  test('apiKey 非空：trim 后覆盖', () => {
    expect(mergeSettingsValues({ apiKey: '  sk-new-key  ' }).apiKey).toBe(
      'sk-new-key',
    )
  })

  test('apiBase 去掉尾部斜杠；空串保留为空串（回落 env）', () => {
    expect(
      mergeSettingsValues({ apiBase: ' https://gateway.example.com/v1/// ' })
        .apiBase,
    ).toBe('https://gateway.example.com/v1')
    expect(mergeSettingsValues({ apiBase: '' }).apiBase).toBe('')
  })
})

describe('运行期覆盖（getChatConfig：DB 有值用 DB，DB 空回落 env）', () => {
  test('acceptance 1：删掉 NEWAPI_*/CHAT_MODEL env，DB 有配置时对话配置仍可用', () => {
    const env = {
      // 模拟运维删除 NEWAPI_BASE_URL / NEWAPI_API_KEY / NEWAPI_CHAT_MODEL / CHAT_MODEL
      MEILISEARCH_HOST: 'https://meili.example.com',
      MEILISEARCH_CHAT_KEY: 'meili-chat-key',
      MEILISEARCH_INDEXNAME: 'galzy_games',
      CHAT_ENABLED: 'false',
    }
    const overrides = toConfigOverrides(
      row({ enabled: true, chatModel: 'db-chat-model' }),
    )
    const cfg = getChatConfig(env, overrides)
    expect(cfg.enabled).toBe(true)
    expect(cfg.model).toBe('db-chat-model')
    // 对话入口依赖的三项均可用
    expect(cfg.host).toBe('https://meili.example.com')
    expect(cfg.chatKey).toBe('meili-chat-key')
  })

  test('acceptance 2：DB 为空（overrides=null）时回落 env，旧行为不变', () => {
    const env = {
      CHAT_ENABLED: 'true',
      CHAT_MODEL: 'env-chat-model',
      NEWAPI_CHAT_MODEL: 'newapi-chat-model',
    }
    expect(getChatConfig(env, null).enabled).toBe(true)
    expect(getChatConfig(env, null).model).toBe('env-chat-model')
    expect(
      getChatConfig({ NEWAPI_CHAT_MODEL: 'newapi-chat-model' }, null).model,
    ).toBe('newapi-chat-model')
    expect(getChatConfig({}, null).model).toBe(DEFAULT_CHAT_MODEL)
  })

  test('acceptance 3：DB 改 chat_model 后下一次读取立即用新值（不缓存）', () => {
    const env = { CHAT_MODEL: 'old-env-model' }
    expect(getChatConfig(env, { chatModel: 'model-v1' }).model).toBe('model-v1')
    expect(getChatConfig(env, { chatModel: 'model-v2' }).model).toBe('model-v2')
  })

  test('DB chat_model 为空串时回落 env', () => {
    const env = { CHAT_MODEL: 'env-chat-model' }
    expect(
      getChatConfig(env, toConfigOverrides(row({ chatModel: '' }))).model,
    ).toBe('env-chat-model')
  })
})

describe('Meilisearch 同步载荷', () => {
  test('workspace：source openAi + baseUrl + apiKey（PATCH 字段级合并）', () => {
    expect(
      buildWorkspaceSettingsPayload({
        apiBase: 'https://gateway.example.com/v1',
        apiKey: 'sk-db-secret',
      }),
    ).toEqual({
      source: 'openAi',
      baseUrl: 'https://gateway.example.com/v1',
      apiKey: 'sk-db-secret',
    })
  })

  test('workspace：密钥为空时不带 apiKey 字段（避免把空值写坏 Meilisearch）', () => {
    const payload = buildWorkspaceSettingsPayload({
      apiBase: 'https://gateway.example.com/v1',
      apiKey: '',
    })
    expect(payload).toEqual({
      source: 'openAi',
      baseUrl: 'https://gateway.example.com/v1',
    })
    expect('apiKey' in payload).toBe(false)
  })

  test('default embedder：url = api_base + /embeddings，model = embedding_model，保留现有模板', () => {
    expect(
      buildEmbedderSyncInput(
        {
          apiBase: 'https://gateway.example.com/v1/',
          apiKey: 'sk-db-secret',
          embeddingModel: 'BAAI/bge-m3',
        },
        { documentTemplate: '{{ doc.titles }}', documentTemplateMaxBytes: 600 },
      ),
    ).toEqual({
      url: 'https://gateway.example.com/v1/embeddings',
      embeddingApiKey: 'sk-db-secret',
      model: 'BAAI/bge-m3',
      documentTemplateMaxBytes: 600,
      documentTemplate: '{{ doc.titles }}',
    })
  })

  test('default embedder：读不到现有 embedder 时用默认模板参数', () => {
    expect(
      buildEmbedderSyncInput(
        {
          apiBase: 'https://gateway.example.com/v1',
          apiKey: '',
          embeddingModel: 'text-embedding-3-small',
        },
        null,
      ),
    ).toMatchObject({
      documentTemplateMaxBytes: 400,
      documentTemplate: '',
      embeddingApiKey: '',
    })
  })
})

describe('密钥不外泄（日志 / 错误体）', () => {
  test('redactSecret 抹掉密钥与其 Bearer 形式', () => {
    const text = 'upstream failed for key sk-secret-123 (Bearer sk-secret-123)'
    const redacted = redactSecret(text, 'sk-secret-123')
    expect(redacted).not.toContain('sk-secret-123')
    expect(redacted).toContain('[REDACTED]')
  })

  test('combineSyncErrors：错误文本含密钥时被抹掉；无错返回 ok', () => {
    expect(combineSyncErrors([], 'sk-secret-123')).toEqual({ ok: true })
    const result = combineSyncErrors(
      ['workspace 设置：401 invalid apiKey sk-secret-123'],
      'sk-secret-123',
    )
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('sk-secret-123')
    expect(result.error).toContain('workspace 设置')
    // issues 逐条给出可定位原因，同样不含密钥
    expect(result.issues).toHaveLength(1)
    expect(result.issues?.[0]).not.toContain('sk-secret-123')
  })
})

describe('feature_not_enabled（chatCompletions 实验特性未开启）', () => {
  const meiliFeatureError = Object.assign(new Error('Feature not enabled'), {
    name: 'MeilisearchApiError',
    cause: {
      message: '`chatCompletions` feature is not enabled',
      code: 'feature_not_enabled',
      type: 'invalid_request',
    },
  })

  test('识别 SDK 错误的 cause.code = feature_not_enabled', () => {
    expect(isFeatureNotEnabled(meiliFeatureError)).toBe(true)
    // 仅凭 message 也能识别
    expect(
      isFeatureNotEnabled(new Error('feature_not_enabled: chatCompletions')),
    ).toBe(true)
    expect(isFeatureNotEnabled(new Error('connection refused'))).toBe(false)
  })

  test('describeSyncError 给出可定位原因，不含密钥', () => {
    const issue = describeSyncError('workspace 设置', meiliFeatureError)
    expect(issue).toContain(
      'Meilisearch 未启用 chatCompletions（feature_not_enabled）',
    )
    expect(issue).toContain('workspace 设置')
    const redacted = combineSyncErrors([issue], 'sk-secret-123')
    expect(redacted.ok).toBe(false)
    expect(redacted.error).not.toContain('sk-secret-123')
  })
})
