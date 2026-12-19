import type { Embedders, Task, WaitOptions } from 'meilisearch'

/** 默认嵌入器名：前端 admin embedders-tab 以 `default` 读取/乐观更新配置 */
export const DEFAULT_EMBEDDER_NAME = 'default'

/** 保存时等待 Meilisearch 设置任务的超时（低于 web→API 的 30s FETCH_TIMEOUT_MS） */
export const EMBEDDERS_TASK_TIMEOUT_MS = 20_000

export type RestEmbedderInput = {
  url: string
  /** 未传/空时省略 apiKey 字段，Meilisearch 保留该 embedder 已保存的旧密钥 */
  embeddingApiKey?: string
  model: string
  documentTemplateMaxBytes: number
  /** 空/未传时省略该字段，回落 Meilisearch 默认文档模板 */
  documentTemplate?: string
}

/** API 返回给前端的归一化 embedder 配置（扁平字段，与表单一一对应） */
export type NormalizedEmbedderConfig = {
  source: string
  url: string
  /**
   * 密钥永不回显（Meilisearch 只返回掩码，且原始密钥不可取回），固定为空串；
   * 是否已配置由 `hasApiKey` 表达，前端留空保存时省略该字段以保留旧密钥。
   */
  apiKey: string
  hasApiKey: boolean
  model: string
  documentTemplateMaxBytes?: number
  documentTemplate: string
}

export type NormalizedEmbedders = Record<string, NormalizedEmbedderConfig>

/**
 * 统一 API key 形状：Meilisearch REST embedder 的 `apiKey` 字段会由
 * Meilisearch 以 `Authorization: Bearer <apiKey>` 发送，因此去掉用户从旧
 * `headers.Authorization` 习惯带上的 `Bearer ` 前缀，避免出现双前缀。
 */
export function normalizeEmbeddingApiKey(value: string | undefined): string {
  if (!value) return ''
  return value.replace(/^\s*Bearer\s+/i, '').trim()
}

/**
 * 构建传给 `index.updateEmbedders` 的入参：meilisearch-js 的入参本身就是
 * 「嵌入器名 → 配置」映射（PUT /indexes/:uid/settings/embedders 的请求体），
 * 不能再多包一层 `{ body: {...} }`，否则嵌入器名会字面变成 `body`。
 *
 * 鉴权使用 Meilisearch REST embedder 官方字段 `apiKey`（Meilisearch 自动按
 * `Authorization: Bearer` 发送，newapi 网关实测接受）。
 */
export function buildRestEmbedders(
  input: RestEmbedderInput,
  embedderName: string = DEFAULT_EMBEDDER_NAME,
): Embedders {
  const apiKey = normalizeEmbeddingApiKey(input.embeddingApiKey)
  return {
    [embedderName]: {
      source: 'rest',
      url: input.url,
      ...(apiKey ? { apiKey } : {}),
      request: { model: input.model, input: ['{{text}}', '{{..}}'] },
      documentTemplateMaxBytes: input.documentTemplateMaxBytes,
      response: {
        data: [
          {
            embedding: '{{embedding}}',
          },
          '{{..}}',
        ],
      },
      ...(input.documentTemplate
        ? { documentTemplate: input.documentTemplate }
        : {}),
    },
  }
}

/**
 * 把 Meilisearch `getEmbedders()` 返回的 REST 形状归一化为前端表单使用的
 * 扁平形状：`request.model` → `model`，并提供 `hasApiKey` 标记（兼容历史上
 * 写入的 `headers.Authorization`）。
 *
 * 注意：Meilisearch 读取时会把 `apiKey` 掩码（如 `sk-xxxx...`），该掩码不能
 * 再写回作为真实密钥。因此这里绝不把任何密钥值返回给前端：`apiKey` 恒为空串，
 * 只返回 `hasApiKey`；用户不改密钥时前端省略 `embeddingApiKey`，Meilisearch
 * 的 embedder 部分更新会保留旧密钥。
 */
export function normalizeEmbedders(raw: unknown): NormalizedEmbedders {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: NormalizedEmbedders = {}
  for (const [name, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const config = value as Record<string, unknown>
    const headers =
      config.headers && typeof config.headers === 'object'
        ? (config.headers as Record<string, unknown>)
        : undefined
    const headerAuth =
      typeof headers?.Authorization === 'string'
        ? headers.Authorization
        : typeof headers?.authorization === 'string'
          ? headers.authorization
          : undefined
    const rawApiKey =
      typeof config.apiKey === 'string' && config.apiKey
        ? config.apiKey
        : headerAuth
    const hasApiKey = Boolean(normalizeEmbeddingApiKey(rawApiKey))
    const request =
      config.request && typeof config.request === 'object'
        ? (config.request as Record<string, unknown>)
        : undefined
    const normalized: NormalizedEmbedderConfig = {
      source: typeof config.source === 'string' ? config.source : 'rest',
      url: typeof config.url === 'string' ? config.url : '',
      apiKey: '',
      hasApiKey,
      model: typeof request?.model === 'string' ? request.model : '',
      documentTemplate:
        typeof config.documentTemplate === 'string'
          ? config.documentTemplate
          : '',
    }
    if (typeof config.documentTemplateMaxBytes === 'number') {
      normalized.documentTemplateMaxBytes = config.documentTemplateMaxBytes
    }
    result[name] = normalized
  }
  return result
}

type TaskWaiter = {
  waitForTask(taskUid: number, options?: WaitOptions): Promise<Task>
}

/**
 * 等待 embedder 设置任务真正落盘：Meilisearch 设置更新是异步任务，入队成功
 * 不代表生效。任务 failed/canceled 或等待本身失败时抛出含 Meilisearch 消息
 * 的错误，避免 API 返回假成功。
 */
export async function waitForEmbeddersTask(
  waiter: TaskWaiter,
  taskUid: number,
  options?: WaitOptions,
): Promise<Task> {
  let task: Task
  try {
    task = await waiter.waitForTask(taskUid, options)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Embedders 更新任务未完成：${reason}`)
  }
  if (task.status !== 'succeeded') {
    const reason =
      task.error?.message ??
      task.error?.code ??
      `任务状态 ${task.status}（uid=${taskUid}）`
    throw new Error(`Embedders 更新失败：${reason}`)
  }
  return task
}
