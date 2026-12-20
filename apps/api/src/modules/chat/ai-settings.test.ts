import { describe, expect, test } from 'bun:test'
import {
  buildEmbedderSyncInput,
  buildWorkspaceSettingsPayload,
  type ChatAiSettingsRow,
  combineSyncErrors,
  compareEmbedderSync,
  compareSyncState,
  compareWorkspaceSync,
  configSyncIssues,
  DEFAULT_CHAT_MODEL,
  DEFAULT_EMBEDDING_MODEL,
  describeSyncError,
  EMBEDDING_CHANGE_CONFIRM_MESSAGE,
  effectiveSettings,
  isFeatureNotEnabled,
  mergeSettingsValues,
  normalizeApiKey,
  redactSecret,
  SYNC_ISSUE_NO_API_KEY,
  SYNC_ISSUE_NO_BASE,
  toConfigOverrides,
  toSettingsView,
  validateSettingsUpdate,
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
      NEWAPI_API_KEY: 'sk-test-env-key',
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
    expect(JSON.stringify(view)).not.toContain('sk-test-env-key')
    expect(view).not.toHaveProperty('apiKey')
  })

  test('DB 有行：DB 值优先于 env；hasApiKey=true 但不泄露明文', () => {
    const env = {
      CHAT_ENABLED: 'false',
      NEWAPI_BASE_URL: 'https://env.example.com/v1',
      NEWAPI_API_KEY: 'sk-test-env-key',
      CHAT_MODEL: 'env-chat-model',
    }
    const view = toSettingsView(
      env,
      row({
        enabled: true,
        apiBase: 'https://db.example.com/v1',
        apiKey: 'sk-test-db-key',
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
    expect(JSON.stringify(view)).not.toContain('sk-test-db-key')
    expect(JSON.stringify(view)).not.toContain('sk-test-env-key')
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

  test('apiKey 保存前去掉粘贴的 Bearer 前缀（DB 与 env 均归一化）', () => {
    expect(normalizeApiKey('  Bearer sk-test-key  ')).toBe('sk-test-key')
    expect(normalizeApiKey('sk-test-key')).toBe('sk-test-key')
    expect(normalizeApiKey('')).toBe('')
    expect(
      effectiveSettings({}, row({ apiKey: 'Bearer sk-test-key' })).apiKey,
    ).toBe('sk-test-key')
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

  test('apiKey 非空：trim + 去 Bearer 前缀后覆盖', () => {
    expect(mergeSettingsValues({ apiKey: '  sk-new-key  ' }).apiKey).toBe(
      'sk-new-key',
    )
    expect(mergeSettingsValues({ apiKey: 'Bearer sk-new-key' }).apiKey).toBe(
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

describe('PUT 门禁（validateSettingsUpdate）', () => {
  test('apiBase 非空必须以 http:// 或 https:// 开头，否则 400 bad_request', () => {
    const bad = validateSettingsUpdate(
      { apiBase: 'api.example.com/v1' },
      null,
      emptyEnv,
    )
    expect(bad).toMatchObject({ status: 400, code: 'bad_request' })
    expect(
      validateSettingsUpdate({ apiBase: 'https://a.example.com/v1' }, null, {}),
    ).toBeNull()
    expect(
      validateSettingsUpdate({ apiBase: 'http://a.example.com/v1' }, null, {}),
    ).toBeNull()
    // 空串清空允许
    expect(validateSettingsUpdate({ apiBase: '' }, null, {})).toBeNull()
  })

  test('生效 embeddingModel 变化未带 confirm 返回 409，带 confirm 或未变化放行', () => {
    const before = row({ embeddingModel: 'BAAI/bge-m3' })
    const unconfirmed = validateSettingsUpdate(
      { embeddingModel: 'text-embedding-3-small' },
      before,
      emptyEnv,
    )
    expect(unconfirmed).toEqual({
      status: 409,
      code: 'embedding_model_change_unconfirmed',
      message: EMBEDDING_CHANGE_CONFIRM_MESSAGE,
    })
    expect(
      validateSettingsUpdate(
        {
          embeddingModel: 'text-embedding-3-small',
          confirmEmbeddingModelChange: true,
        },
        before,
        emptyEnv,
      ),
    ).toBeNull()
    // 未变化：不需要确认
    expect(
      validateSettingsUpdate(
        { embeddingModel: 'BAAI/bge-m3' },
        before,
        emptyEnv,
      ),
    ).toBeNull()
    // 不传 embeddingModel：不需要确认
    expect(
      validateSettingsUpdate({ chatModel: 'x' }, before, emptyEnv),
    ).toBeNull()
  })

  test('对比的是保存前生效值：DB 空串回落 env，改 env 同值不需要确认', () => {
    const rowEmpty = row({ embeddingModel: '' })
    const env = { CHAT_EMBED_MODEL: 'BAAI/bge-m3' }
    // 保存前生效值 = env 的 BAAI/bge-m3；提交同值 → 无变化
    expect(
      validateSettingsUpdate({ embeddingModel: 'BAAI/bge-m3' }, rowEmpty, env),
    ).toBeNull()
    // 提交不同值 → 需确认
    expect(
      validateSettingsUpdate({ embeddingModel: 'other-model' }, rowEmpty, env),
    ).toMatchObject({ status: 409 })
  })
})

describe('运行期覆盖（getChatConfig：DB 有值用 DB，DB 空回落 env）', () => {
  test('acceptance 1：删掉 NEWAPI_*/CHAT_MODEL env，DB 有配置时对话配置仍可用', () => {
    const env = {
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
        apiKey: 'sk-test-db-key',
      }),
    ).toEqual({
      source: 'openAi',
      baseUrl: 'https://gateway.example.com/v1',
      apiKey: 'sk-test-db-key',
    })
  })

  test('workspace：密钥为空时不带 apiKey 字段（保留 Meilisearch 旧 key）', () => {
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
          apiKey: 'sk-test-db-key',
          embeddingModel: 'BAAI/bge-m3',
        },
        { documentTemplate: '{{ doc.titles }}', documentTemplateMaxBytes: 600 },
      ),
    ).toEqual({
      url: 'https://gateway.example.com/v1/embeddings',
      embeddingApiKey: 'sk-test-db-key',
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

describe('GET sync 比对（compareSyncState）', () => {
  const effective = {
    apiBase: 'https://gateway.example.com/v1',
    apiKey: 'sk-test-db-key',
    embeddingModel: 'BAAI/bge-m3',
  }
  const workspaceOk = {
    source: 'openAi',
    baseUrl: 'https://gateway.example.com/v1',
    apiKey: 'sk-xxxx...',
  }
  const embedderOk = {
    url: 'https://gateway.example.com/v1/embeddings',
    model: 'BAAI/bge-m3',
    hasApiKey: true,
  }

  test('一致：issues 为空', () => {
    expect(compareSyncState(effective, workspaceOk, embedderOk)).toEqual([])
  })

  test('不一致：baseUrl / url / model / 缺密钥分别列出', () => {
    expect(
      compareWorkspaceSync(effective, {
        ...workspaceOk,
        baseUrl: 'https://other.example.com/v1',
      }),
    ).toEqual(['workspace.baseUrl 与保存值不一致'])
    expect(compareEmbedderSync(effective, null)).toEqual([
      'default embedder 未配置',
    ])
    expect(
      compareEmbedderSync(effective, {
        ...embedderOk,
        url: 'https://gateway.example.com/v1/old/embeddings',
        model: 'old-model',
      }),
    ).toEqual([
      'default embedder.url 与保存值不一致',
      'default embedder 的模型与保存值不一致',
    ])
    expect(
      compareSyncState(
        effective,
        { ...workspaceOk, apiKey: '' },
        {
          ...embedderOk,
          hasApiKey: false,
        },
      ),
    ).toEqual(['workspace.apiKey 未配置', 'default embedder.apiKey 未配置'])
  })

  test('生效密钥为空时不报 apiKey 未配置（清空密钥后 Meilisearch 旧 key 保留）', () => {
    const noKey = { ...effective, apiKey: '' }
    expect(
      compareSyncState(
        noKey,
        { ...workspaceOk, apiKey: '' },
        {
          ...embedderOk,
          hasApiKey: false,
        },
      ),
    ).toEqual([])
  })

  test('configSyncIssues：生效 apiBase / apiKey 缺失的 issues 文案', () => {
    expect(configSyncIssues({ apiBase: '', apiKey: '' })).toEqual([
      SYNC_ISSUE_NO_BASE,
      SYNC_ISSUE_NO_API_KEY,
    ])
    expect(SYNC_ISSUE_NO_BASE).toBe('未配置网关地址')
    expect(SYNC_ISSUE_NO_API_KEY).toBe('未配置 API Key')
  })
})

describe('密钥不外泄（日志 / 错误体）', () => {
  test('redactSecret 抹掉密钥与其 Bearer 形式', () => {
    const text = 'upstream failed for key sk-secret-123 (Bearer sk-secret-123)'
    const redacted = redactSecret(text, 'sk-secret-123')
    expect(redacted).not.toContain('sk-secret-123')
    expect(redacted).toContain('[REDACTED]')
  })

  test('combineSyncErrors：issues 抹掉密钥；无错返回 { ok:true, issues:[] }', () => {
    expect(combineSyncErrors([], 'sk-secret-123')).toEqual({
      ok: true,
      issues: [],
    })
    const result = combineSyncErrors(
      ['workspace 设置：401 invalid apiKey sk-secret-123'],
      'sk-secret-123',
    )
    expect(result.ok).toBe(false)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).not.toContain('sk-secret-123')
    expect(result.issues[0]).toContain('workspace 设置')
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
    expect(JSON.stringify(redacted)).not.toContain('sk-secret-123')
  })
})
