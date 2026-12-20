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
  type ChatAiSettingsInput,
  type ChatAiSettingsRow,
  type ChatAiSettingsView,
  type CurrentEmbedderShape,
  combineSyncErrors,
  describeSyncError,
  effectiveSettings,
  isFeatureNotEnabled,
  mergeSettingsValues,
  toConfigOverrides,
  toSettingsView,
} from './ai-settings'

/**
 * Chat / Meilisearch 大模型配置：DB 读写 + 保存后推送 Meilisearch。
 *
 * 保存顺序（成败语义见下）：
 *   1. upsert galrc_ai_chat_settings（id = 1）；apiKey 三态：不传=保留 / 空串=清空 / 非空=覆盖。
 *   2. 读回 DB 行 + 环境变量合并出生效配置。
 *   3. 推送 Meilisearch：workspace 设置（source openAi 的 baseUrl/apiKey）与
 *      default embedder（url = api_base + /embeddings、apiKey、model = embedding_model）。
 *      推送失败不回滚 DB（DB 是配置的唯一真值，页面会显示「未同步 + 原因」），
 *      下一次保存（哪怕没有改字段）会重试同步。
 *
 * 密钥规则：错误消息里出现的密钥一律替换成 [REDACTED]，日志不打印密钥。
 */

export type { AiSettingsSyncResult }

export type ChatAiSettingsUpdateResult = ChatAiSettingsView & {
  sync: AiSettingsSyncResult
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
  if (!effective.apiBase) {
    return { ok: false, error: 'API 地址为空，未同步到 Meilisearch' }
  }

  const errors: string[] = []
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
    errors.push(describeSyncError('workspace 设置', error))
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
    errors.push(describeSyncError('default embedder', error))
  }

  if (errors.length > 0) {
    return combineSyncErrors(errors, effective.apiKey)
  }
  return { ok: true }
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
  /** 后台读取：永不回显明文 apiKey，只回 hasApiKey；DB 空时显示 env 回落值。 */
  async getView(
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsView> {
    return toSettingsView(env, await readRow())
  },

  /**
   * 后台保存（部分更新）：写 DB 后推送 Meilisearch，返回视图 + 同步结果。
   * 推送失败不影响已写入的 DB 值（不抛错，由 sync.ok/error 表达）。
   */
  async updateSettings(
    input: ChatAiSettingsInput,
    env: Record<string, string | undefined> = process.env,
  ): Promise<ChatAiSettingsUpdateResult> {
    const row = await saveChatAiSettingsRow(input)
    const view = toSettingsView(env, row)
    const effective = effectiveSettings(env, row)
    const sync = await syncToMeilisearch(effective)
    return { ...view, sync }
  },

  /** 运行期覆盖：每次请求实时读 DB（不缓存），DB 无行返回 null（走 env 回落）。 */
  async loadConfigOverrides(): Promise<{
    enabled?: boolean
    chatModel?: string
  } | null> {
    return toConfigOverrides(await readRow())
  },
}
