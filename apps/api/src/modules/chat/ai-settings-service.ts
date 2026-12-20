import { aiChatSettings, db, MeiliClient } from '@api/libs'
import { eq } from 'drizzle-orm'
import {
  buildRestEmbedders,
  DEFAULT_EMBEDDER_NAME,
  EMBEDDERS_TASK_TIMEOUT_MS,
  normalizeEmbedders,
  waitForEmbeddersTask,
} from '../search/embedders'
import {
  type AiSettingsSyncResult,
  buildEmbedderSyncInput,
  buildWorkspaceSettingsPayload,
  type ChatAiSettingsEffective,
  type ChatAiSettingsGetResult,
  type ChatAiSettingsHttpErrorInfo,
  type ChatAiSettingsInput,
  type ChatAiSettingsRow,
  type ChatAiSettingsUpdateResult,
  type CurrentEmbedderShape,
  combineSyncErrors,
  compareEmbedderSync,
  compareWorkspaceSync,
  configSyncIssues,
  describeSyncError,
  effectiveSettings,
  isFeatureNotEnabled,
  type MeiliEmbedderConfigView,
  type MeiliWorkspaceSettingsView,
  mergeSettingsValues,
  toConfigOverrides,
  toSettingsView,
  validateSettingsUpdate,
} from './ai-settings'

/**
 * Chat / Meilisearch 大模型配置：DB 读写 + 保存后推送 Meilisearch + GET 比对。
 *
 * 保存顺序（§13.2.1 / §13.2.3）：
 *   0. 门禁：apiBase 协议校验（400）；生效 embeddingModel 变化需 confirmEmbeddingModelChange: true（409）。
 *      命中门禁时不写 DB、不推送。
 *   1. upsert galrc_ai_chat_settings（id = 1）；apiKey 三态：不传=保留 / 空串=清空 / 非空=覆盖。
 *   2. 读回 DB 行 + 环境变量合并出生效配置。
 *   3. 推送 Meilisearch：workspace 设置（source openAi 的 baseUrl/apiKey）与
 *      default embedder（url = api_base + /embeddings、apiKey、model = embedding_model）。
 *      推送失败不回滚 DB（DB 是配置的唯一真值），原因写进 sync.issues（HTTP 仍 200）。
 *   4. 生效 apiBase / apiKey 缺失时跳过对应推送并写入 issues（「未配置网关地址」/
 *      「未配置 API Key」），DB 值仍保存。
 *
 * GET 读 DB 后同时读取 Meilisearch 当前 workspace 与 default embedder 与生效配置比较，
 * 不可达时仍 200，把原因写进 sync.issues。
 *
 * 密钥规则：错误消息 / issues 里出现的密钥一律替换成 [REDACTED]，日志不打印密钥。
 */

/** 路由层用于把更新门禁错误映射成 400/409 JSON 响应。 */
export class ChatAiSettingsHttpError extends Error {
  readonly status: 400 | 409
  readonly code: ChatAiSettingsHttpErrorInfo['code']
  constructor(info: ChatAiSettingsHttpErrorInfo) {
    super(info.message)
    this.name = 'ChatAiSettingsHttpError'
    this.status = info.status
    this.code = info.code
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * 幂等开启 chatCompletions 实验特性（PATCH /experimental-features，用 MEILISEARCH_MASTER
 * 的同一客户端）。线上实例可能为 false：不开启时 PATCH /chats/{workspace}/settings 会
 * 400 feature_not_enabled，保存即同步必然失败。
 */
async function ensureChatCompletions(): Promise<void> {
  await MeiliClient.updateExperimentalFeatures({ chatCompletions: true })
}

/**
 * 推一次 Meilisearch：遇到 feature_not_enabled 时用同一客户端（MEILISEARCH_MASTER）
 * 幂等开启 chatCompletions 实验特性，再重试一次；第二次仍失败则抛出。
 */
async function pushWithFeatureRetry(push: () => Promise<void>): Promise<void> {
  try {
    await push()
    return
  } catch (error) {
    if (!isFeatureNotEnabled(error)) throw error
  }
  try {
    await ensureChatCompletions()
  } catch (enableError) {
    // 开启失败：保留 feature_not_enabled 的可定位原因，并附上开启失败信息
    const enableMessage =
      enableError instanceof Error ? enableError.message : String(enableError)
    throw new Error(
      `Meilisearch 未启用 chatCompletions（feature_not_enabled），开启实验特性失败：${enableMessage}`,
    )
  }
  await push()
}

export async function syncToMeilisearch(
  effective: ChatAiSettingsEffective,
): Promise<AiSettingsSyncResult> {
  const configIssues = configSyncIssues(effective)
  // 网关地址缺失：无法构造任何推送，跳过两步
  if (!effective.apiBase) {
    return combineSyncErrors(configIssues, effective.apiKey)
  }

  const issues: string[] = [...configIssues]
  const workspace = process.env.CHAT_WORKSPACE || 'galzy'
  const indexName = process.env.MEILISEARCH_INDEXNAME || 'galzy_games'

  // 0) 推 workspace/embedder 之前幂等开启 chatCompletions 实验特性（已开时无副作用）：
  //    线上实例可能为 false，不开启时 PATCH /chats/{workspace}/settings 会 400
  //    feature_not_enabled。开启失败不在这里记错，留给下面的推送报出具体原因。
  try {
    await ensureChatCompletions()
  } catch {
    /* 推送时若真需要该特性，会再试一次并报出原因 */
  }

  // 1) workspace 设置：PATCH 只带 source/baseUrl/apiKey，prompts 等由 Meilisearch 合并保留
  try {
    await pushWithFeatureRetry(async () => {
      await MeiliClient.chat(workspace).update(
        buildWorkspaceSettingsPayload(effective),
      )
    })
  } catch (error) {
    issues.push(describeSyncError('workspace 设置', error))
  }

  // 2) default embedder：保留现有文档模板与最大字节数，只换 url / apiKey / model
  const pushEmbedder = async () => {
    const index = MeiliClient.index(indexName)
    let current: CurrentEmbedderShape | null = null
    try {
      current =
        normalizeEmbedders(await index.getEmbedders())[DEFAULT_EMBEDDER_NAME] ??
        null
    } catch {
      /* 读不到现有 embedder：按默认模板参数推送 */
    }
    const enqueued = await index.updateEmbedders(
      buildRestEmbedders(
        buildEmbedderSyncInput(effective, current),
        DEFAULT_EMBEDDER_NAME,
      ),
    )
    await waitForEmbeddersTask(MeiliClient.tasks, enqueued.taskUid, {
      timeout: EMBEDDERS_TASK_TIMEOUT_MS,
      interval: 100,
    })
  }
  try {
    await pushWithFeatureRetry(pushEmbedder)
  } catch (error) {
    issues.push(describeSyncError('default embedder', error))
  }

  return combineSyncErrors(issues, effective.apiKey)
}

/**
 * GET 的 sync：读取 Meilisearch 当前 workspace 设置与 default embedder，与生效配置比较。
 * Meilisearch 不可达时仍返回结果（issues 写「Meilisearch 不可达：<原因>」），不抛错。
 */
export async function checkMeilisearchSync(
  effective: ChatAiSettingsEffective,
): Promise<AiSettingsSyncResult> {
  const issues = [...configSyncIssues(effective)]
  // 网关地址缺失：无从比较，直接用配置完整性 issues
  if (!effective.apiBase) {
    return combineSyncErrors(issues, effective.apiKey)
  }

  const workspace = process.env.CHAT_WORKSPACE || 'galzy'
  const indexName = process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
  let unreachable = false

  let workspaceView: MeiliWorkspaceSettingsView | null = null
  try {
    const raw = await MeiliClient.chat(workspace).get()
    workspaceView = {
      source: raw.source,
      baseUrl: raw.baseUrl,
      apiKey: raw.apiKey,
    }
  } catch (error) {
    unreachable = true
    issues.push(`Meilisearch 不可达：${errorMessage(error)}`)
  }

  let embedderView: MeiliEmbedderConfigView | null | undefined
  try {
    const raw = await MeiliClient.index(indexName).getEmbedders()
    const normalized = normalizeEmbedders(raw)[DEFAULT_EMBEDDER_NAME]
    embedderView = normalized
      ? {
          url: normalized.url,
          model: normalized.model,
          hasApiKey: normalized.hasApiKey,
        }
      : null
  } catch (error) {
    if (!unreachable) issues.push(`Meilisearch 不可达：${errorMessage(error)}`)
    unreachable = true
    embedderView = undefined
  }

  if (workspaceView) {
    issues.push(...compareWorkspaceSync(effective, workspaceView))
  }
  if (embedderView !== undefined) {
    issues.push(...compareEmbedderSync(effective, embedderView))
  }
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

/** 只写 DB（不推送）：upsert 单行配置，不提供的字段保持原值（apiKey 三态见 mergeSettingsValues）。 */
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
  /** 后台读取：永不回显明文 apiKey，只回 hasApiKey；附带与 Meilisearch 的比对结果。 */
  async getView(
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsGetResult> {
    const row = await readRow()
    const effective = effectiveSettings(env, row)
    const sync = await checkMeilisearchSync(effective)
    return { ...toSettingsView(env, row), sync }
  },

  /**
   * 后台保存（部分更新）：先过门禁再写 DB，然后推送 Meilisearch。
   * 推送失败不影响已写入的 DB 值（不抛错，由 sync.ok/issues 表达）。
   */
  async updateSettings(
    input: ChatAiSettingsInput,
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsUpdateResult> {
    const beforeRow = await readRow()
    const guard = validateSettingsUpdate(input, beforeRow, env)
    if (guard) throw new ChatAiSettingsHttpError(guard)

    const row = await saveChatAiSettingsRow(input)
    const effective = effectiveSettings(env, row)
    const sync = await syncToMeilisearch(effective)
    return { ...toSettingsView(env, row), sync }
  },

  /** 运行期覆盖：每次请求实时读 DB（不缓存），DB 无行返回 null（走 env 回落）。 */
  async loadConfigOverrides(): Promise<{
    enabled?: boolean
    chatModel?: string
  } | null> {
    return toConfigOverrides(await readRow())
  },
}
