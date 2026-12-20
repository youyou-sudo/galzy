import type { aiChatSettings } from '@api/db/schema/chat'
import { DEFAULT_CHAT_SYSTEM_PROMPT } from './tool-defs'

/**
 * Chat 对话大模型 API 配置 —— 纯函数层（不碰 db / 网络，与 Meilisearch Embedders 完全解耦）。
 *
 * 配置存在 galrc_ai_chat_settings 单行表（id 恒为 1）。
 * Meilisearch 的 Embedders 由后台「Meilisearch 管理 → Embedders」独立维护，
 * Chat 配置不再读写或覆盖任何 Meilisearch embedder 设置。
 *
 * 合并规则（DB 有值用 DB，DB 空回落环境变量）：
 *   - enabled：行存在 → 用行的 enabled；行不存在 → CHAT_ENABLED === 'true'
 *   - api_base / api_key / chat_model：DB 列为空串（或 NULL）
 *     → 回落 CHAT_API_BASE（或 NEWAPI_BASE_URL）/ CHAT_API_KEY（或 NEWAPI_API_KEY）
 *     / CHAT_MODEL（或 NEWAPI_CHAT_MODEL）；模型仍为空则用默认值。
 */

export type ChatAiSettingsRow = typeof aiChatSettings.$inferSelect

export const DEFAULT_CHAT_MODEL = 'deepseek-v4.1-flash-1214'
export const SYNC_ISSUE_NO_BASE = '未配置网关地址'
export const SYNC_ISSUE_NO_API_KEY = '未配置 API Key'

/** 部分更新入参；字段省略 = 保持不变（apiKey 三态见 mergeSettingsValues）。 */
export type ChatAiSettingsInput = {
  enabled?: boolean
  apiBase?: string
  apiKey?: string
  chatModel?: string
  systemPrompt?: string
  siteKnowledge?: string
}

/** 合并 DB 与 env 后的生效配置（apiKey 为明文，只在服务端使用，永不进响应）。 */
export type ChatAiSettingsEffective = {
  enabled: boolean
  apiBase: string
  apiKey: string
  chatModel: string
  systemPrompt: string
  siteKnowledge: string
}

/** GET/PUT 返回给前端的视图：永不包含明文 apiKey，只回 hasApiKey。 */
export type ChatAiSettingsView = {
  enabled: boolean
  apiBase: string
  chatModel: string
  systemPrompt: string
  siteKnowledge: string
  /** 代码内置的默认系统提示词（供后台查看或一键填入作为编辑起点）。 */
  defaultSystemPrompt: string
  hasApiKey: boolean
  /** DB 是否已保存过配置行（false = 当前显示的是环境变量回落值） */
  configured: boolean
  updatedAt: Date | null
}

/** 配置自检结果：ok=false 时 issues 已抹掉密钥，可直接展示给管理员。 */
export type AiSettingsSyncResult = {
  ok: boolean
  issues: string[]
}

/** GET /chat/admin/settings 的响应：视图 + 配置完整性状态。 */
export type ChatAiSettingsGetResult = ChatAiSettingsView & {
  sync: AiSettingsSyncResult
}

export type ChatAiSettingsUpdateResult = ChatAiSettingsGetResult

/** 写入 DB 的列值（只含本次提供了的字段 + updatedAt）。 */
export type ChatAiSettingsUpdateValues = {
  updatedAt: Date
  enabled?: boolean
  apiBase?: string
  apiKey?: string | null
  chatModel?: string
  systemPrompt?: string
  siteKnowledge?: string
}

type EnvLike = Record<string, string | undefined>

const trimmed = (value: string | null | undefined): string =>
  (value ?? '').trim()

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, '')

/** 密钥归一化：trim 并去掉粘贴带上的 `Bearer ` 前缀。 */
export function normalizeApiKey(value: string | null | undefined): string {
  if (!value) return ''
  return value.replace(/^\s*Bearer\s+/i, '').trim()
}

/** DB 行 + env → 生效配置。row 为 null（DB 无配置行）时全部回落 env。 */
export function effectiveSettings(
  env: EnvLike,
  row: ChatAiSettingsRow | null,
): ChatAiSettingsEffective {
  return {
    enabled: row ? row.enabled : env.CHAT_ENABLED === 'true',
    apiBase: stripTrailingSlash(
      trimmed(row?.apiBase) ||
        trimmed(env.CHAT_API_BASE) ||
        trimmed(env.NEWAPI_BASE_URL),
    ),
    apiKey:
      normalizeApiKey(row?.apiKey) ||
      normalizeApiKey(env.CHAT_API_KEY) ||
      normalizeApiKey(env.NEWAPI_API_KEY),
    chatModel:
      trimmed(row?.chatModel) ||
      trimmed(env.CHAT_MODEL) ||
      trimmed(env.NEWAPI_CHAT_MODEL) ||
      DEFAULT_CHAT_MODEL,
    systemPrompt: trimmed(row?.systemPrompt),
    siteKnowledge: trimmed(row?.siteKnowledge),
  }
}

/** 前端视图：不含 apiKey 明文。 */
export function toSettingsView(
  env: EnvLike,
  row: ChatAiSettingsRow | null,
): ChatAiSettingsView {
  const effective = effectiveSettings(env, row)
  return {
    enabled: effective.enabled,
    apiBase: effective.apiBase,
    chatModel: effective.chatModel,
    systemPrompt: effective.systemPrompt,
    siteKnowledge: effective.siteKnowledge,
    defaultSystemPrompt: DEFAULT_CHAT_SYSTEM_PROMPT,
    hasApiKey: effective.apiKey !== '',
    configured: row !== null,
    updatedAt: row?.updatedAt ?? null,
  }
}

/**
 * 三态保存语义（apiKey）：
 *   - 字段省略（undefined）→ 不进 values → 不覆盖已有列（保留）；
 *   - 空串（trim 后为空）→ 写 null（清空）；
 *   - 非空 → 写 trim 且去掉 `Bearer ` 前缀后的值（覆盖）。
 * 其他字段同理：省略 = 保留，空串 = 置空（运行期回落 env）。
 */
export function mergeSettingsValues(
  input: ChatAiSettingsInput,
): ChatAiSettingsUpdateValues {
  const values: ChatAiSettingsUpdateValues = { updatedAt: new Date() }
  if (input.enabled !== undefined) values.enabled = input.enabled
  if (input.apiBase !== undefined) {
    values.apiBase = stripTrailingSlash(input.apiBase.trim())
  }
  if (input.apiKey !== undefined) {
    values.apiKey = normalizeApiKey(input.apiKey) || null
  }
  if (input.chatModel !== undefined) values.chatModel = input.chatModel.trim()
  if (input.systemPrompt !== undefined) {
    values.systemPrompt = input.systemPrompt.trim()
  }
  if (input.siteKnowledge !== undefined) {
    values.siteKnowledge = input.siteKnowledge.trim()
  }
  return values
}

/** 更新前的服务端门禁错误（路由层映射成 400 JSON 响应）。 */
export type ChatAiSettingsHttpErrorInfo = {
  status: 400
  code: 'bad_request'
  message: string
}

/**
 * PUT 校验：
 * - apiBase 非空必须以 http:// 或 https:// 开头，否则 400 bad_request。
 */
export function validateSettingsUpdate(
  input: ChatAiSettingsInput,
): ChatAiSettingsHttpErrorInfo | null {
  if (input.apiBase !== undefined) {
    const base = input.apiBase.trim()
    if (base && !/^https?:\/\//i.test(base)) {
      return {
        status: 400,
        code: 'bad_request',
        message: 'API 地址必须以 http:// 或 https:// 开头',
      }
    }
  }
  return null
}

/** 把密钥（含用户误带的 Bearer 前缀）从文本里抹掉，日志/错误体严禁出现明文。 */
export function redactSecret(
  text: string,
  secret: string | null | undefined,
): string {
  const raw = normalizeApiKey(secret ?? '')
  if (!raw || !text) return text
  const variants = new Set<string>([raw])
  const stripped = (secret ?? '').trim()
  if (stripped) variants.add(stripped)
  let out = text
  const ordered = [...variants].sort((a, b) => b.length - a.length)
  for (const variant of ordered) {
    if (variant) out = out.split(variant).join('[REDACTED]')
  }
  return out
}

/** 汇总配置 issues 并抹掉明文密钥。 */
export function combineSyncErrors(
  errors: string[],
  apiKey: string | null | undefined,
): AiSettingsSyncResult {
  if (errors.length === 0) return { ok: true, issues: [] }
  const issues = errors.map((item) => redactSecret(item, apiKey))
  return { ok: false, issues }
}

/** 生效配置本身不完整时的 issues（网关地址 / 密钥未配置）。 */
export function configSyncIssues(
  effective: Pick<ChatAiSettingsEffective, 'apiBase' | 'apiKey'>,
): string[] {
  const issues: string[] = []
  if (!effective.apiBase) issues.push(SYNC_ISSUE_NO_BASE)
  if (!effective.apiKey) issues.push(SYNC_ISSUE_NO_API_KEY)
  return issues
}

/** 运行期覆盖（给 getChatConfig）：DB 行存在时传它的 enabled / apiBase / apiKey / chatModel / systemPrompt / siteKnowledge。 */
export function toConfigOverrides(row: ChatAiSettingsRow | null): {
  enabled?: boolean
  apiBase?: string
  apiKey?: string
  chatModel?: string
  systemPrompt?: string
  siteKnowledge?: string
} | null {
  if (!row) return null
  const overrides: {
    enabled?: boolean
    apiBase?: string
    apiKey?: string
    chatModel?: string
    systemPrompt?: string
    siteKnowledge?: string
  } = {
    enabled: row.enabled,
  }
  const apiBase = stripTrailingSlash(trimmed(row.apiBase))
  if (apiBase) overrides.apiBase = apiBase
  const apiKey = normalizeApiKey(row.apiKey)
  if (apiKey) overrides.apiKey = apiKey
  const chatModel = trimmed(row.chatModel)
  if (chatModel) overrides.chatModel = chatModel
  const systemPrompt = trimmed(row.systemPrompt)
  if (systemPrompt) overrides.systemPrompt = systemPrompt
  const siteKnowledge = trimmed(row.siteKnowledge)
  if (siteKnowledge) overrides.siteKnowledge = siteKnowledge
  return overrides
}
