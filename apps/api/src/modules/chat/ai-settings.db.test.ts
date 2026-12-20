import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * galrc_ai_chat_settings 的真实 PostgreSQL 集成测试（无 DATABASE_URL 时自动跳过）。
 * 覆盖：三态保存（不传保留 / 空串清空 / 非空覆盖）落库结果，以及 GET 视图不含明文 apiKey。
 */
const hasDb = !!process.env.DATABASE_URL
const dtest = hasDb ? test : test.skip

let db: any
let sqlMod: any
let aiChatSettings: any
let mod: any
let original: any = null

beforeAll(async () => {
  if (!hasDb) return
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'
  db = (await import('../../db/client')).db
  sqlMod = (await import('drizzle-orm')).sql
  aiChatSettings = (await import('../../db/schema/chat')).aiChatSettings
  mod = await import('./ai-settings-service')
  const rows = await db
    .select()
    .from(aiChatSettings)
    .where(sqlMod`${aiChatSettings.id} = 1`)
  original = rows[0] ?? null
})

afterAll(async () => {
  if (!hasDb || !db) return
  try {
    await db.delete(aiChatSettings).where(sqlMod`${aiChatSettings.id} = 1`)
    if (original) await db.insert(aiChatSettings).values(original)
  } catch {
    /* 清理失败不影响断言 */
  }
})

const readRow = async () => {
  const rows = await db
    .select()
    .from(aiChatSettings)
    .where(sqlMod`${aiChatSettings.id} = 1`)
  return rows[0] ?? null
}

describe('Chat 配置三态保存（PostgreSQL 落库，与 Embedders 分离）', () => {
  dtest('不传 apiKey 保留原值；空串清空为 null；非空覆盖', async () => {
    await mod.saveChatAiSettingsRow({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1/',
      apiKey: 'sk-first',
      chatModel: 'model-1',
    })
    let row = await readRow()
    expect(row.apiKey).toBe('sk-first')
    expect(row.apiBase).toBe('https://gateway.example.com/v1')
    expect(row.chatModel).toBe('model-1')

    await mod.saveChatAiSettingsRow({ chatModel: 'model-2' })
    row = await readRow()
    expect(row.apiKey).toBe('sk-first')
    expect(row.chatModel).toBe('model-2')
    expect(row.apiBase).toBe('https://gateway.example.com/v1')

    await mod.saveChatAiSettingsRow({ apiKey: '' })
    row = await readRow()
    expect(row.apiKey).toBeNull()

    await mod.saveChatAiSettingsRow({ apiKey: '  sk-second  ' })
    row = await readRow()
    expect(row.apiKey).toBe('sk-second')
  })

  dtest(
    'GET 视图只回 hasApiKey，序列化结果不含明文密钥，运行期覆盖包含 apiBase/apiKey/chatModel',
    async () => {
      await mod.saveChatAiSettingsRow({
        enabled: true,
        apiBase: 'https://gateway.example.com/v1',
        apiKey: 'sk-view-secret',
        chatModel: 'view-model',
      })
      const view = await mod.ChatAiSettingsService.getView({})
      expect(view.hasApiKey).toBe(true)
      expect(view.configured).toBe(true)
      expect(view.chatModel).toBe('view-model')
      expect(view.sync).toEqual({ ok: true, issues: [] })
      expect(JSON.stringify(view)).not.toContain('sk-view-secret')
      expect(view).not.toHaveProperty('apiKey')

      const overrides = await mod.ChatAiSettingsService.loadConfigOverrides()
      expect(overrides).toEqual({
        enabled: true,
        apiBase: 'https://gateway.example.com/v1',
        apiKey: 'sk-view-secret',
        chatModel: 'view-model',
      })
    },
  )
})
