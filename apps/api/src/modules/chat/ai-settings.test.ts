import { describe, expect, test } from 'bun:test'
import {
  type ChatAiSettingsRow,
  combineSyncErrors,
  configSyncIssues,
  DEFAULT_CHAT_MODEL,
  effectiveSettings,
  mergeSettingsValues,
  normalizeApiKey,
  redactSecret,
  SYNC_ISSUE_NO_API_KEY,
  SYNC_ISSUE_NO_BASE,
  toConfigOverrides,
  toSettingsView,
  validateSettingsUpdate,
} from './ai-settings'
import { buildUpstreamPayload, getChatConfig } from './service'
import { buildChatSystemPrompt, DEFAULT_CHAT_SYSTEM_PROMPT } from './tool-defs'

function row(over: Partial<ChatAiSettingsRow> = {}): ChatAiSettingsRow {
  return {
    id: 1,
    enabled: true,
    apiBase: '',
    apiKey: null,
    chatModel: '',
    embeddingModel: '',
    systemPrompt: '',
    siteKnowledge: '',
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  }
}

const emptyEnv: Record<string, string | undefined> = {}

describe('Chat 配置视图（与 Embedders 独立，GET 只回 hasApiKey 不回明文）', () => {
  test('DB 无行：回落环境变量，configured=false，不含 embeddingModel', () => {
    const env = {
      CHAT_ENABLED: 'true',
      NEWAPI_BASE_URL: 'https://gateway.example.com/v1/',
      NEWAPI_API_KEY: 'sk-test-env-key',
      CHAT_MODEL: 'env-chat-model',
    }
    const view = toSettingsView(env, null)
    expect(view).toEqual({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1',
      chatModel: 'env-chat-model',
      systemPrompt: '',
      siteKnowledge: '',
      defaultSystemPrompt: DEFAULT_CHAT_SYSTEM_PROMPT,
      hasApiKey: true,
      configured: false,
      updatedAt: null,
    })
    expect(JSON.stringify(view)).not.toContain('sk-test-env-key')
    expect(view).not.toHaveProperty('apiKey')
    expect(view).not.toHaveProperty('embeddingModel')
  })

  test('DB 有行：DB 值优先于 env；支持 CHAT_API_BASE / CHAT_API_KEY 独立环境变量', () => {
    const env = {
      CHAT_ENABLED: 'false',
      CHAT_API_BASE: 'http://localhost:8080/v1',
      CHAT_API_KEY: 'sk-chat-env-key',
      NEWAPI_BASE_URL: 'https://gateway.example.com/v1',
      NEWAPI_API_KEY: 'sk-newapi-env-key',
      CHAT_MODEL: 'env-chat-model',
    }
    expect(effectiveSettings(env, null)).toMatchObject({
      enabled: false,
      apiBase: 'http://localhost:8080/v1',
      apiKey: 'sk-chat-env-key',
      chatModel: 'env-chat-model',
    })

    const view = toSettingsView(
      env,
      row({
        enabled: true,
        apiBase: 'http://localhost:9000/v1',
        apiKey: 'sk-test-db-key',
        chatModel: 'db-chat-model',
      }),
    )
    expect(view).toMatchObject({
      enabled: true,
      apiBase: 'http://localhost:9000/v1',
      chatModel: 'db-chat-model',
      hasApiKey: true,
      configured: true,
    })
    expect(JSON.stringify(view)).not.toContain('sk-test-db-key')
  })

  test('DB 行为空串的列回落环境变量 / 默认值', () => {
    const effective = effectiveSettings(
      { CHAT_MODEL: 'env-chat-model' },
      row({ apiBase: '', chatModel: '', apiKey: null }),
    )
    expect(effective.chatModel).toBe('env-chat-model')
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

  test('apiKey 保存前去掉粘贴的 Bearer 前缀', () => {
    expect(normalizeApiKey('  Bearer sk-test-key  ')).toBe('sk-test-key')
    expect(normalizeApiKey('sk-test-key')).toBe('sk-test-key')
    expect(normalizeApiKey('')).toBe('')
    expect(
      effectiveSettings({}, row({ apiKey: 'Bearer sk-test-key' })).apiKey,
    ).toBe('sk-test-key')
  })
})

describe('三态保存（不传=保留 / 空串=清空 / 非空=覆盖）', () => {
  test('不传 apiKey：values 不含 apiKey 键', () => {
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

describe('PUT 门禁与运行期配置合并', () => {
  test('apiBase 非空必须以 http:// 或 https:// 开头，否则 400 bad_request', () => {
    const bad = validateSettingsUpdate({ apiBase: 'localhost:8080/v1' })
    expect(bad).toMatchObject({ status: 400, code: 'bad_request' })
    expect(
      validateSettingsUpdate({ apiBase: 'https://gateway.example.com/v1' }),
    ).toBeNull()
    expect(
      validateSettingsUpdate({ apiBase: 'http://localhost:8080/v1' }),
    ).toBeNull()
    expect(validateSettingsUpdate({ apiBase: '' })).toBeNull()
  })

  test('configSyncIssues / redactSecret / toConfigOverrides', () => {
    expect(configSyncIssues({ apiBase: '', apiKey: '' })).toEqual([
      SYNC_ISSUE_NO_BASE,
      SYNC_ISSUE_NO_API_KEY,
    ])
    expect(
      combineSyncErrors(['请求失败 key=sk-secret-123'], 'sk-secret-123'),
    ).toEqual({
      ok: false,
      issues: ['请求失败 key=[REDACTED]'],
    })
    expect(redactSecret('Bearer sk-secret-123', 'Bearer sk-secret-123')).toBe(
      '[REDACTED]',
    )

    const overrides = toConfigOverrides(
      row({
        enabled: true,
        apiBase: 'https://gateway.example.com/v1/',
        apiKey: 'Bearer sk-chat-1',
        chatModel: 'deepseek-chat',
      }),
    )
    expect(overrides).toEqual({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1',
      apiKey: 'sk-chat-1',
      chatModel: 'deepseek-chat',
    })
    const cfg = getChatConfig({}, overrides)
    expect(cfg.enabled).toBe(true)
    expect(cfg.apiBase).toBe('https://gateway.example.com/v1')
    expect(cfg.apiKey).toBe('sk-chat-1')
    expect(cfg.model).toBe('deepseek-chat')
  })

  test('自定义系统提示词与站点资料（如解压码）可独立配置并拼入 system prompt', () => {
    // 1. 全空：使用内置默认提示词，不追加站点资料段落
    expect(buildChatSystemPrompt()).toBe(DEFAULT_CHAT_SYSTEM_PROMPT)

    // 2. 仅配置站点资料：保留默认提示词 + 追加站点资料
    const withKnowledge = buildChatSystemPrompt({
      siteKnowledge: '本站通用解压密码：玖辞',
    })
    expect(withKnowledge).toContain(DEFAULT_CHAT_SYSTEM_PROMPT)
    expect(withKnowledge).toContain('【站点资料与补充知识】')
    expect(withKnowledge).toContain('本站通用解压密码：玖辞')

    // 3. 同时配置自定义提示词 + 站点资料：走完整配置链路并注入上游 payload
    const overrides = toConfigOverrides(
      row({
        enabled: true,
        apiBase: 'https://gateway.example.com/v1',
        apiKey: 'sk-test',
        chatModel: 'deepseek-chat',
        systemPrompt: '你是 GalZY 专属客服喵。',
        siteKnowledge: '解压码：玖辞',
      }),
    )
    expect(overrides?.systemPrompt).toBe('你是 GalZY 专属客服喵。')
    expect(overrides?.siteKnowledge).toBe('解压码：玖辞')

    const cfg = getChatConfig({}, overrides)
    const payload = buildUpstreamPayload(
      [{ role: 'user', content: '解压码是多少' }],
      cfg,
    )
    const sysMsg = (
      payload.messages as Array<{ role: string; content: string }>
    )[0]
    expect(sysMsg.role).toBe('system')
    expect(sysMsg.content).toContain('你是 GalZY 专属客服喵。')
    expect(sysMsg.content).not.toContain(DEFAULT_CHAT_SYSTEM_PROMPT)
    expect(sysMsg.content).toContain('解压码：玖辞')
  })
})
