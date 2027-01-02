import { t } from 'elysia'
import type { Tags } from '../tags/service'

export namespace SearchModel {
  export const search = t.Object({
    q: t.Optional(t.String()),
    limit: t.Optional(t.Number({ minimum: 1 })),
    startDate: t.Optional(t.String()),
    endDate: t.Optional(t.String()),
  })

  // Unified game search params — full-text + sort + filter + facets
  export const gameSearch = t.Object({
    q: t.Optional(t.String({ default: '' })),
    page: t.Optional(t.Number({ minimum: 1, default: 1 })),
    hitsPerPage: t.Optional(
      t.Number({ minimum: 1, maximum: 100, default: 24 }),
    ),
    sortBy: t.Optional(
      t.Union([
        t.Literal('released_first'),
        t.Literal('rating'),
        t.Literal('votecount'),
        t.Literal('dl_count'),
        t.Literal('vw_count'),
        t.Literal('id'),
        // 综合排序：不走 Meili 静态字段，由 service 在内存中按本周热度分排序
        t.Literal('hot'),
      ]),
    ),
    order: t.Optional(t.Union([t.Literal('asc'), t.Literal('desc')])),
    olang: t.Optional(t.String()),
    tags: t.Optional(t.Union([t.String(), t.Array(t.String())])),
    startDate: t.Optional(t.String()),
    endDate: t.Optional(t.String()),
    // false → 过滤掉 R18（images.c_sexual_avg >= 1）游戏；缺省/true → 不过滤
    r18: t.Optional(t.Boolean()),
    // 列表页不需要 facets：默认不取 facetDistribution，显著减小响应体
    includeFacets: t.Optional(t.Boolean()),
  })

  export const meilisearchEmbeddersUpdate = t.Object({
    url: t.String(),
    // 可选：用户不修改密钥时省略，Meilisearch 部分更新保留旧 apiKey
    embeddingApiKey: t.Optional(t.String()),
    model: t.String(),
    documentTemplateMaxBytes: t.Number({ minimum: 1 }),
    // 可选：前端空模板时省略，回落 Meilisearch 默认模板
    documentTemplate: t.Optional(t.String()),
  })
  export const meilisearchSearchableAttributesUpdate = t.Object({
    fields: t.Array(t.String()),
    indexName: t.Optional(t.String()),
  })
  export type tagAllReturn = Awaited<ReturnType<typeof Tags.tagAllGet>>
  export const tagSearch = t.Object({
    q: t.Optional(t.String()),
    limit: t.Optional(t.Number({ minimum: 1, default: 50 })),
  })
  export type tagSearch = typeof tagSearch.static
  export const producerSearch = t.Object({
    q: t.Optional(t.String()),
    page: t.Optional(t.Number({ minimum: 1, default: 1 })),
    hitsPerPage: t.Optional(
      t.Number({ minimum: 1, maximum: 100, default: 24 }),
    ),
  })
  export type producerSearch = typeof producerSearch.static
  export const suggest = t.Object({
    q: t.Optional(t.String()),
    r18: t.Optional(t.Boolean()),
    limit: t.Optional(t.Number({ minimum: 1, maximum: 15, default: 8 })),
  })
  export type suggest = typeof suggest.static
  export type search = typeof search.static
  export type gameSearch = typeof gameSearch.static
  export type meilisearchEmbeddersUpdate =
    typeof meilisearchEmbeddersUpdate.static
  export type meilisearchSearchableAttributesUpdate =
    typeof meilisearchSearchableAttributesUpdate.static
}
