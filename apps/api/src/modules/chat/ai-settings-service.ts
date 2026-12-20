import { aiChatSettings, db } from '@api/libs'
import { eq } from 'drizzle-orm'
import {
  type AiSettingsSyncResult,
  type ChatAiSettingsEffective,
  type ChatAiSettingsGetResult,
  type ChatAiSettingsHttpErrorInfo,
  type ChatAiSettingsInput,
  type ChatAiSettingsRow,
  type ChatAiSettingsUpdateResult,
  combineSyncErrors,
  configSyncIssues,
  effectiveSettings,
  mergeSettingsValues,
  toConfigOverrides,
  toSettingsView,
  validateSettingsUpdate,
} from './ai-settings'

/**
 * Chat 对话大模型配置服务：仅管理 Chat 自身的开关、API 地址、API Key 与对话模型，
 * 与 Meilisearch Embedders 完全分离（不再推送或覆盖 Meilisearch embedders / workspace）。
 */

export class ChatAiSettingsHttpError extends Error {
  readonly status: 400
  readonly code: ChatAiSettingsHttpErrorInfo['code']
  constructor(info: ChatAiSettingsHttpErrorInfo) {
    super(info.message)
    this.name = 'ChatAiSettingsHttpError'
    this.status = info.status
    this.code = info.code
  }
}

export function checkChatConfigStatus(
  effective: ChatAiSettingsEffective,
): AiSettingsSyncResult {
  const issues = configSyncIssues(effective)
  return combineSyncErrors(issues, effective.apiKey)
}

async function readRow(): Promise<ChatAiSettingsRow | null> {
  const [row] = await db
    .select()
    .from(aiChatSettings)
    .where(eq(aiChatSettings.id, 1))
    .limit(1)
  return row ?? null
}

/** 只写 DB：upsert 单行配置，不提供的字段保持原值（apiKey 三态见 mergeSettingsValues）。 */
export async function saveChatAiSettingsRow(
  input: ChatAiSettingsInput,
): Promise<ChatAiSettingsRow | null> {
  const values = mergeSettingsValues(input)
  await db
    .insert(aiChatSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: aiChatSettings.id, set: values })
  return readRow()
}

export const ChatAiSettingsService = {
  /** 后台读取：永不回显明文 apiKey，只回 hasApiKey；附带配置完整性状态。 */
  async getView(
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsGetResult> {
    const row = await readRow()
    const effective = effectiveSettings(env, row)
    const sync = checkChatConfigStatus(effective)
    return { ...toSettingsView(env, row), sync }
  },

  /**
   * 后台保存（部分更新）：先过门禁再写 DB，立即对下一次提问生效。
   */
  async updateSettings(
    input: ChatAiSettingsInput,
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsUpdateResult> {
    const guard = validateSettingsUpdate(input)
    if (guard) throw new ChatAiSettingsHttpError(guard)

    const row = await saveChatAiSettingsRow(input)
    const effective = effectiveSettings(env, row)
    const sync = checkChatConfigStatus(effective)
    return { ...toSettingsView(env, row), sync }
  },

  /** 运行期覆盖：每次请求实时读 DB（不缓存），DB 无行返回 null（走 env 回落）。 */
  async loadConfigOverrides(): Promise<{
    enabled?: boolean
    apiBase?: string
    apiKey?: string
    chatModel?: string
    systemPrompt?: string
    siteKnowledge?: string
  } | null> {
    return toConfigOverrides(await readRow())
  },
}
