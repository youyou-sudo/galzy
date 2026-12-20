import type { aiChatSettings } from '@api/db/schema/chat'

/**
 * Chat / Meilisearch 用的大模型 API 配置 —— 纯函数层（不碰 db / 网络）。
 *
 * 配置存在 galrc_ai_chat_settings 单行表（id 恒为 1），形状沿用
 * galrc_ai_moderation_settings。这里只负责「DB 行 + 环境变量 → 生效值」的
 * 合并规则与 Meilisearch 同步载荷的构造，便于单测；读写 DB 与推送在
 * `ai-settings-service.ts`。
 *
 * 合并规则（DB 有值用 DB，DB 空回落环境变量）：
 *   - enabled：行存在 → 用行的 enabled；行不存在 → CHAT_ENABLED === 'true'
 *   - api_base / api_key / chat_model / embedding_model：DB 列为空串（或 NULL）
 *     → 回落 NEWAPI_BASE_URL / NEWAPI_API_KEY / CHAT_MODEL（或 NEWAPI_CHAT_MODEL）
 *     / CHAT_EMBED_MODEL；仍为空则用默认值。
 */

export type ChatAiSettingsRow = typeof aiChatSettings.$inferSelect

export const DEFAULT_CHAT_MODEL = 'deepseek-v4.1-flash-1214'
export const DEFAULT_EMBEDDING_MODEL = 'BAAI/bge-m3'
/** 与 chat-setup.ts 的 documentTemplateMaxBytes 一致（Meilisearch 默认 400）。 */
export const DEFAULT_EMBEDDER_TEMPLATE_MAX_BYTES = 400

/** 部分更新入参；字段省略 = 保持不变（apiKey 三态见 mergeSettingsValues）。 */
export type ChatAiSettingsInput = {
  enabled?: boolean
  apiBase?: string
  apiKey?: string
  chatModel?: string
  embeddingModel?: string
}

/** 合并 DB 与 env 后的生效配置（apiKey 为明文，只在服务端使用，永不进响应）。 */
export type ChatAiSettingsEffective = {
  enabled: boolean
  apiBase: string
  apiKey: string
  chatModel: string
  embeddingModel: string
}

/** GET 返回给前端的视图：永不包含明文 apiKey，只回 hasApiKey。 */
export type ChatAiSettingsView = {
  enabled: boolean
  apiBase: string
  chatModel: string
  embeddingModel: string
  hasApiKey: boolean
  /** DB 是否已保存过配置行（false = 当前显示的是环境变量回落值） */
  configured: boolean
  updatedAt: Date | null
}

/** 写入 DB 的列值（只含本次提供了的字段 + updatedAt）。 */
export type ChatAiSettingsUpdateValues = {
  updatedAt: Date
  enabled?: boolean
  apiBase?: string
  apiKey?: string | null
  chatModel?: string
  embeddingModel?: string
}

type EnvLike = Record<string, string | undefined>

const trimmed = (value: string | null | undefined): string =>
  (value ?? '').trim()

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, '')

/** DB 行 + env → 生效配置。row 为 null（DB 无配置行）时全部回落 env。 */
export function effectiveSettings(
  env: EnvLike,
  row: ChatAiSettingsRow | null,
): ChatAiSettingsEffective {
  return {
    enabled: row ? row.enabled : env.CHAT_ENABLED === 'true',
    apiBase: stripTrailingSlash(
      trimmed(row?.apiBase) || trimmed(env.NEWAPI_BASE_URL),
    ),
    apiKey: trimmed(row?.apiKey) || trimmed(env.NEWAPI_API_KEY),
    chatModel:
      trimmed(row?.chatModel) ||
      trimmed(env.CHAT_MODEL) ||
      trimmed(env.NEWAPI_CHAT_MODEL) ||
      DEFAULT_CHAT_MODEL,
    embeddingModel:
      trimmed(row?.embeddingModel) ||
      trimmed(env.CHAT_EMBED_MODEL) ||
      DEFAULT_EMBEDDING_MODEL,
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
    embeddingModel: effective.embeddingModel,
    hasApiKey: effective.apiKey !== '',
    configured: row !== null,
    updatedAt: row?.updatedAt ?? null,
  }
}

/**
 * 三态保存语义（apiKey）：
 *   - 字段省略（undefined）→ 不进 values → 不覆盖已有列（保留）；
 *   - 空串（trim 后为空）→ 写 null（清空）；
 *   - 非空 → 写 trim 后的值（覆盖）。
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
  if (input.apiKey !== undefined) values.apiKey = input.apiKey.trim() || null
  if (input.chatModel !== undefined) values.chatModel = input.chatModel.trim()
  if (input.embeddingModel !== undefined) {
    values.embeddingModel = input.embeddingModel.trim()
  }
  return values
}

/** 把密钥（含用户误带的 Bearer 前缀）从文本里抹掉，日志/错误体严禁出现明文。 */
export function redactSecret(
  text: string,
  secret: string | null | undefined,
): string {
  const raw = (secret ?? '').trim()
  if (!raw || !text) return text
  const variants = new Set<string>([raw])
  const bare = raw.replace(/^\s*Bearer\s+/i, '').trim()
  if (bare) variants.add(bare)
  let out = text
  for (const variant of variants) {
    if (variant) out = out.split(variant).join('[REDACTED]')
  }
  return out
}

/** 同步结果：ok=false 时 error / issues 已抹掉密钥，可直接展示给管理员。 */
export type AiSettingsSyncResult = {
  ok: boolean
  /** 汇总文本（issues 的拼接，便于直接展示） */
  error?: string
  /** 逐条可定位的失败原因（如「Meilisearch 未启用 chatCompletions（feature_not_enabled）」） */
  issues?: string[]
}

/** 汇总同步错误并抹掉明文密钥（日志 / 错误体 / 页面均不得出现密钥）。 */
export function combineSyncErrors(
  errors: string[],
  apiKey: string | null | undefined,
): AiSettingsSyncResult {
  if (errors.length === 0) return { ok: true }
  const issues = errors.map((item) => redactSecret(item, apiKey))
  return { ok: false, error: issues.join('；'), issues }
}

type ErrorLike = { message?: unknown; code?: unknown; cause?: unknown }

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Meilisearch API 错误的 code：SDK 把它放在 error.cause.code（响应体）。 */
export function meiliErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const top = (error as ErrorLike).code
  if (typeof top === 'string' && top) return top
  const cause = (error as ErrorLike).cause
  if (cause && typeof cause === 'object') {
    const nested = (cause as ErrorLike).code
    if (typeof nested === 'string' && nested) return nested
  }
  return null
}

/**
 * 是否为「chatCompletions 实验特性未开启」的错误。
 * 线上实例该特性为 false 时 PATCH /chats/{workspace}/settings 会返回 400 feature_not_enabled。
 */
export function isFeatureNotEnabled(error: unknown): boolean {
  const code = meiliErrorCode(error) ?? ''
  const message = errorText(error)
  const causeMessage =
    error && typeof error === 'object' && (error as ErrorLike).cause
      ? errorText((error as ErrorLike).cause)
      : ''
  const text = `${message} ${causeMessage}`
  return (
    code === 'feature_not_enabled' ||
    /feature_not_enabled/i.test(text) ||
    (/chatCompletions/i.test(text) &&
      /(not enabled|disabled|experimental)/i.test(text))
  )
}

/** 同步失败的可定位原因（不含密钥；feature_not_enabled 单独标注）。 */
export function describeSyncError(label: string, error: unknown): string {
  if (isFeatureNotEnabled(error)) {
    return `Meilisearch 未启用 chatCompletions（feature_not_enabled），${label} 推送失败：${errorText(error)}`
  }
  return `${label}：${errorText(error)}`
}

export type ChatWorkspaceSettingsPatch = {
  source: 'openAi'
  baseUrl: string
  apiKey?: string
}

/**
 * Meilisearch workspace（`PATCH /chats/:uid/settings`，SDK 的 chat(uid).update）
 * 的同步载荷：只写 source / baseUrl / apiKey，prompts 等其余字段由 Meilisearch
 * 的字段级合并保留。
 *
 * apiKey 为空（DB 清空且 env 也没有）时不带 apiKey 字段：Meilisearch 的 PATCH
 * 对省略字段保留原值，贸然传空串/null 会被类型校验拒绝；此时页面会显示 DB 与
 * Meilisearch 的差异由管理员重新填写密钥。
 */
export function buildWorkspaceSettingsPayload(
  effective: Pick<ChatAiSettingsEffective, 'apiBase' | 'apiKey'>,
): ChatWorkspaceSettingsPatch {
  const payload: ChatWorkspaceSettingsPatch = {
    source: 'openAi',
    baseUrl: effective.apiBase,
  }
  if (effective.apiKey) payload.apiKey = effective.apiKey
  return payload
}

export type CurrentEmbedderShape = {
  documentTemplate?: string
  documentTemplateMaxBytes?: number
}

export type EmbedderSyncInput = {
  url: string
  embeddingApiKey: string
  model: string
  documentTemplateMaxBytes: number
  documentTemplate: string
}

/**
 * default embedder 的同步入参：url = api_base + /embeddings，model = embedding_model，
 * 密钥走 buildRestEmbedders 的 apiKey。文档模板与最大字节数沿用 Meilisearch 里
 * 该 embedder 的现值（chat-setup.ts 写入过），避免每次保存把模板冲回默认。
 */
export function buildEmbedderSyncInput(
  effective: Pick<
    ChatAiSettingsEffective,
    'apiBase' | 'apiKey' | 'embeddingModel'
  >,
  current?: CurrentEmbedderShape | null,
): EmbedderSyncInput {
  const maxBytes = current?.documentTemplateMaxBytes
  return {
    url: `${stripTrailingSlash(effective.apiBase)}/embeddings`,
    embeddingApiKey: effective.apiKey,
    model: effective.embeddingModel,
    documentTemplateMaxBytes:
      typeof maxBytes === 'number' && maxBytes > 0
        ? maxBytes
        : DEFAULT_EMBEDDER_TEMPLATE_MAX_BYTES,
    documentTemplate: current?.documentTemplate ?? '',
  }
}

/** 一行运行期覆盖（给 getChatConfig）：DB 行存在时传它的 enabled / chatModel。 */
export function toConfigOverrides(row: ChatAiSettingsRow | null): {
  enabled?: boolean
  chatModel?: string
} | null {
  if (!row) return null
  const overrides: { enabled?: boolean; chatModel?: string } = {
    enabled: row.enabled,
  }
  const chatModel = trimmed(row.chatModel)
  if (chatModel) overrides.chatModel = chatModel
  return overrides
}
