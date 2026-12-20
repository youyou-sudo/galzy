import type { aiChatSettings } from '@api/db/schema/chat'

/**
 * Chat / Meilisearch 用的大模型 API 配置 —— 纯函数层（不碰 db / 网络）。
 *
 * 配置存在 galrc_ai_chat_settings 单行表（id 恒为 1），形状沿用
 * galrc_ai_moderation_settings。这里只负责「DB 行 + 环境变量 → 生效值」的
 * 合并规则、更新校验、Meilisearch 同步/比对载荷的构造，便于单测；读写 DB 与
 * 网络调用在 `ai-settings-service.ts`。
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
export const SYNC_ISSUE_NO_BASE = '未配置网关地址'
export const SYNC_ISSUE_NO_API_KEY = '未配置 API Key'
export const EMBEDDING_CHANGE_CONFIRM_MESSAGE =
  '修改嵌入模型需要重建索引，请确认后保存'

/** 部分更新入参；字段省略 = 保持不变（apiKey 三态见 mergeSettingsValues）。 */
export type ChatAiSettingsInput = {
  enabled?: boolean
  apiBase?: string
  apiKey?: string
  chatModel?: string
  embeddingModel?: string
  /** 改生效 embeddingModel 时必须为 true（二次确认，缺失/未确认 409）。 */
  confirmEmbeddingModelChange?: boolean
}

/** 合并 DB 与 env 后的生效配置（apiKey 为明文，只在服务端使用，永不进响应）。 */
export type ChatAiSettingsEffective = {
  enabled: boolean
  apiBase: string
  apiKey: string
  chatModel: string
  embeddingModel: string
}

/** GET/PUT 返回给前端的视图：永不包含明文 apiKey，只回 hasApiKey。 */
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

/** 同步结果：ok=false 时 issues 已抹掉密钥，可直接展示给管理员。 */
export type AiSettingsSyncResult = {
  ok: boolean
  issues: string[]
}

/** GET /chat/admin/settings 的响应：视图 + 与 Meilisearch 当前配置的比对结果。 */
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
  embeddingModel?: string
}

type EnvLike = Record<string, string | undefined>

const trimmed = (value: string | null | undefined): string =>
  (value ?? '').trim()

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, '')

/** 密钥归一化：trim 并去掉粘贴带上的 `Bearer ` 前缀（§13.2.1）。 */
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
      trimmed(row?.apiBase) || trimmed(env.NEWAPI_BASE_URL),
    ),
    apiKey: normalizeApiKey(row?.apiKey) || normalizeApiKey(env.NEWAPI_API_KEY),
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
  if (input.embeddingModel !== undefined) {
    values.embeddingModel = input.embeddingModel.trim()
  }
  return values
}

/** 更新前的服务端门禁错误（路由层映射成 400/409 JSON 响应）。 */
export type ChatAiSettingsHttpErrorInfo = {
  status: 400 | 409
  code: 'bad_request' | 'embedding_model_change_unconfirmed'
  message: string
}

/**
 * PUT 校验与二次确认门禁（§13.2.1）：
 * - apiBase 非空必须以 http:// 或 https:// 开头，否则 400 bad_request；
 * - 本次提交使生效 embeddingModel 变化（对比保存前生效值）且未带
 *   confirmEmbeddingModelChange: true → 409 embedding_model_change_unconfirmed。
 * 命中任一错误时调用方不得写 DB / 推送。
 */
export function validateSettingsUpdate(
  input: ChatAiSettingsInput,
  beforeRow: ChatAiSettingsRow | null,
  env: EnvLike,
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
  if (input.embeddingModel !== undefined) {
    const before = effectiveSettings(env, beforeRow).embeddingModel
    const next =
      trimmed(input.embeddingModel) ||
      trimmed(env.CHAT_EMBED_MODEL) ||
      DEFAULT_EMBEDDING_MODEL
    if (next !== before && input.confirmEmbeddingModelChange !== true) {
      return {
        status: 409,
        code: 'embedding_model_change_unconfirmed',
        message: EMBEDDING_CHANGE_CONFIRM_MESSAGE,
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
  const original = (secret ?? '').trim()
  if (original) variants.add(original)
  let out = text
  for (const variant of variants) {
    if (variant) out = out.split(variant).join('[REDACTED]')
  }
  return out
}

/** 汇总同步 issues 并抹掉明文密钥（日志 / 错误体 / 页面均不得出现密钥）。 */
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
 * 对省略字段保留原值，贸然传空串/null 会被类型校验拒绝；此时 sync.issues 会写
 * 「未配置 API Key」并 ok=false（如实报告未同步）。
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

/** Meilisearch 当前 workspace 设置（GET /chats/:uid/settings 的子集）。 */
export type MeiliWorkspaceSettingsView = {
  source?: string | null
  baseUrl?: string | null
  apiKey?: string | null
}

/** Meilisearch 当前 default embedder（归一化后的子集）。 */
export type MeiliEmbedderConfigView = {
  url?: string | null
  model?: string | null
  hasApiKey?: boolean | null
}

/** workspace 与生效配置的差异（baseUrl 可比对；apiKey 只能判断是否已配置）。 */
export function compareWorkspaceSync(
  effective: Pick<ChatAiSettingsEffective, 'apiBase' | 'apiKey'>,
  workspace: MeiliWorkspaceSettingsView,
): string[] {
  const issues: string[] = []
  if (!effective.apiBase) return issues
  const expectedBase = stripTrailingSlash(effective.apiBase)
  const actualBase = stripTrailingSlash(trimmed(workspace.baseUrl))
  if (actualBase !== expectedBase) {
    issues.push('workspace.baseUrl 与保存值不一致')
  }
  if (workspace.source && workspace.source !== 'openAi') {
    issues.push('workspace.source 与保存值不一致')
  }
  if (effective.apiKey && !trimmed(workspace.apiKey)) {
    issues.push('workspace.apiKey 未配置')
  }
  return issues
}

/** default embedder 与生效配置的差异（url / model 可比对；apiKey 只判断是否存在）。 */
export function compareEmbedderSync(
  effective: Pick<
    ChatAiSettingsEffective,
    'apiBase' | 'apiKey' | 'embeddingModel'
  >,
  embedder: MeiliEmbedderConfigView | null | undefined,
): string[] {
  if (!embedder) return ['default embedder 未配置']
  const issues: string[] = []
  if (effective.apiBase) {
    const expectedUrl = `${stripTrailingSlash(effective.apiBase)}/embeddings`
    const actualUrl = stripTrailingSlash(trimmed(embedder.url))
    if (actualUrl !== expectedUrl) {
      issues.push('default embedder.url 与保存值不一致')
    }
  }
  if (trimmed(embedder.model) !== effective.embeddingModel) {
    issues.push('default embedder 的模型与保存值不一致')
  }
  if (effective.apiKey && !embedder.hasApiKey) {
    issues.push('default embedder.apiKey 未配置')
  }
  return issues
}

/** 汇总比较：workspace + default embedder 与生效配置的差异。 */
export function compareSyncState(
  effective: Pick<
    ChatAiSettingsEffective,
    'apiBase' | 'apiKey' | 'embeddingModel'
  >,
  workspace: MeiliWorkspaceSettingsView,
  embedder: MeiliEmbedderConfigView | null | undefined,
): string[] {
  return [
    ...compareWorkspaceSync(effective, workspace),
    ...compareEmbedderSync(effective, embedder),
  ]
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
