import type { Embedders } from 'meilisearch'

/** 默认嵌入器名：前端 admin embedders-tab 以 `default` 读取/乐观更新配置 */
export const DEFAULT_EMBEDDER_NAME = 'default'

export type RestEmbedderInput = {
  url: string
  embeddingApiKey: string
  model: string
  documentTemplateMaxBytes: number
  /** 空/未传时省略该字段，回落 Meilisearch 默认文档模板 */
  documentTemplate?: string
}

/**
 * 构建传给 `index.updateEmbedders` 的入参：meilisearch-js 的入参本身就是
 * 「嵌入器名 → 配置」映射（PUT /indexes/:uid/settings/embedders 的请求体），
 * 不能再多包一层 `{ body: {...} }`，否则嵌入器名会字面变成 `body`。
 */
export function buildRestEmbedders(
  input: RestEmbedderInput,
  embedderName: string = DEFAULT_EMBEDDER_NAME,
): Embedders {
  return {
    [embedderName]: {
      source: 'rest',
      url: input.url,
      headers: { Authorization: input.embeddingApiKey },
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
