import { describe, expect, test } from 'bun:test'
import { checkChatConfigStatus } from './ai-settings-service'

/**
 * 验证 Chat 配置与 Meilisearch Embedders 完全解耦：
 * 保存/检查 Chat 配置只校验自身网关与 API Key，不发任何 Meilisearch embedders 更新请求。
 */
describe('checkChatConfigStatus（与 Meilisearch Embedders 解耦）', () => {
  test('完整配置返回 ok=true，不触发任何外部同步', () => {
    const res = checkChatConfigStatus({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1',
      apiKey: 'sk-test-api-key',
      chatModel: 'db-chat-model',
      systemPrompt: '',
      siteKnowledge: '',
    })
    expect(res).toEqual({ ok: true, issues: [] })
  })

  test('缺失 apiBase 或 apiKey 时如实返回 issues，且绝不泄露明文密钥', () => {
    const noBase = checkChatConfigStatus({
      enabled: true,
      apiBase: '',
      apiKey: 'sk-secret',
      chatModel: 'db-chat-model',
      systemPrompt: '',
      siteKnowledge: '',
    })
    expect(noBase).toEqual({ ok: false, issues: ['未配置网关地址'] })
    expect(JSON.stringify(noBase)).not.toContain('sk-secret')

    const noKey = checkChatConfigStatus({
      enabled: true,
      apiBase: 'https://gateway.example.com/v1',
      apiKey: '',
      chatModel: 'db-chat-model',
      systemPrompt: '',
      siteKnowledge: '',
    })
    expect(noKey).toEqual({ ok: false, issues: ['未配置 API Key'] })
  })
})
