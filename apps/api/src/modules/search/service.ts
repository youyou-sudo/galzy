import {
  buildCoverUrl,
  bumpStatWindows,
  db,
  getWeekKey,
  MeiliClient,
  normalizeSearchQuery,
  sql,
} from '@api/libs'
import { status } from 'elysia'
import { t } from 'try'
import type { SearchModel } from './model'

// Backfill imageUrl: vndb 文档按 image id 构建 CDN 地址；kungal 文档 id 为空、
// url 为绝对地址（meili 会把 imageUrl 小写成 imageurl，运行时回填 camelCase）。
function backfillImageUrls(
  hits: Array<Record<string, unknown>>,
) {
  for (const hit of hits) {
    const img = hit.images as Record<string, unknown> | null
    if (img?.id && !img.imageUrl) {
      img.imageUrl = buildCoverUrl(
        img.id as string,
        img.width as number,
        img.height as number,
      )
    } else if (img && !img.imageUrl && img.url) {
      img.imageUrl = img.url as string
    }
  }
}

export const Search = {
  async get({ q, limit, startDate, endDate }: SearchModel.search) {
    const safeQ = normalizeSearchQuery(q)
    const filters: string[] = []

    if (startDate && endDate) {
      filters.push(
        `released_first >= ${startDate} AND released_first <= ${endDate}`,
      )
    }
    const [, error, [index, tagf]] = t(
      await Promise.all([
        MeiliClient.index(process.env.MEILISEARCH_INDEXNAME || '').search(
          safeQ,
          {
            limit: limit || 50,
            filter: filters.length ? filters.join(' AND ') : undefined,
          },
        ),
        MeiliClient.index(process.env.MEILISEARCH_TAG_INDEXNAME || '').search(
          safeQ,
          {
            limit: 1,
          },
        ),
      ]),
    )
    if (error) {
      throw status(500, `服务出错了喵~，Error:${JSON.stringify(error)}`)
    }
    const topTag = tagf.hits[0]

    // Record tag view for top matching tag (fire-and-forget)
    if (topTag && safeQ) {
      const tagId = (topTag as Record<string, unknown>).id as string | undefined
      if (tagId) {
        void bumpStatWindows('tag_view', tagId).catch(() => {})
      }
    }
    const data = {
      hits: index.hits,
      topTag: topTag
        ? (topTag as SearchModel.tagAllReturn['items'][0])
        : undefined,
    }
    backfillImageUrls(index.hits as Array<Record<string, unknown>>)
    return data
  },

  // Unified game search via Meilisearch — full-text + sort + filter (+ optional facets)
  // 列表页仅用 id/olang/titles_obj/images：默认投影裁剪 + Redis 页缓存，
  // 避免整文档（含 description/releases/tags_obj/otherData）每页重复传输。
  async searchGames(params: SearchModel.gameSearch) {
    const {
      q,
      page = 1,
      hitsPerPage = 24,
      sortBy,
      order,
      olang,
      tags,
      startDate,
      endDate,
      r18,
      includeFacets = false,
    } = params

    const safeQ = normalizeSearchQuery(q)

    // Build filters
    const filters: string[] = []
    if (olang) filters.push(`olang = "${olang}"`)
    if (tags) {
      const tagArr = Array.isArray(tags) ? tags : [tags]
      const tagFilters = tagArr.map((t) => `tags = "${t}"`)
      if (tagFilters.length === 1) {
        filters.push(tagFilters[0])
      } else {
        filters.push(`(${tagFilters.join(' OR ')})`)
      }
    }
    if (startDate && endDate) {
      filters.push(
        `released_first >= "${startDate}" AND released_first <= "${endDate}"`,
      )
    }
    if (r18 === false) {
      // 健康模式：剔除 R18（c_sexual_avg >= 1）。NOT 形式对无封面文档（images=null）同样命中
      filters.push('NOT (images.c_sexual_avg >= 1)')
    }

    // Build sort
    // 综合排序（hot）不走 Meili 静态字段：热度分每周变化、Meili 文档不会实时更新，
    // 故 hot 时不传 sort 给 Meili，先在内存里按本周热度分排完再切页（见下方分支）。
    const isHot = sortBy === 'hot'
    const sort: string[] = []
    if (sortBy && !isHot) {
      const dir = order === 'asc' ? 'asc' : 'desc'
      sort.push(`${sortBy}:${dir}`)
    }

    const index = MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    )

    const filterStr = filters.length ? filters.join(' AND ') : undefined
    // 列表页仅渲染卡片四字段；tag_view 计数仍需 tags 时由调用方开 includeFacets
    const attributesToRetrieve = includeFacets
      ? ['id', 'olang', 'titles_obj', 'images', 'tags']
      : ['id', 'olang', 'titles_obj', 'images']

    // 综合排序：Meili 只做检索/过滤，先取全部命中再算热度分排序、内存切页。
    // 性能取舍：全量取命中是刻意的——热度分在 DB 增量表里，Meili 静态字段拿不到。
    // Meili hitsPerPage 上限 100、offset+limit 默认窗口约 1000，故分页循环取数会在
    // 约 1000 条处截断（命中超过窗口的查询在综合排序下只返回前窗口内的热度序）——
    // 这是已知取舍；无 q 的全量列表命中数远大于窗口时同样只看窗口内，属于接受范围。
    if (isHot) {
      const PAGE_SIZE = 100
      const allHits: Array<Record<string, unknown>> = []
      let totalHits = 0
      let facetDistribution: Record<string, Record<string, number>> | undefined
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const chunk = await index.search(safeQ || '', {
          offset,
          limit: PAGE_SIZE,
          filter: filterStr,
          attributesToRetrieve,
          facets: includeFacets ? ['olang', 'tags'] : undefined,
        })
        // offset/limit 模式下 SDK 类型走 InfinitePagination：totalHits 字段不存在，
        // 运行时只有 estimatedTotalHits。取不到时用已收集数兜底，靠短页终止。
        const chunkTotal =
          'totalHits' in chunk
            ? (chunk.totalHits as number)
            : 'estimatedTotalHits' in chunk
              ? (chunk.estimatedTotalHits as number)
              : 0
        if (offset === 0) {
          totalHits = chunkTotal
          facetDistribution = chunk.facetDistribution
        }
        allHits.push(
          ...(chunk.hits as Array<Record<string, unknown>>),
        )
        // 终止条件：收集数追上估计总数，或本页不足 PAGE_SIZE（自然短页）
        if (
          (totalHits > 0 && allHits.length >= totalHits) ||
          chunk.hits.length < PAGE_SIZE
        )
          break
      }
      // estimatedTotalHits 是估算值，只用来决定是否还要继续翻页；最终
      // totalHits/totalPages 以实际收集数为准（offset 窗口内即全部真实命中）。
      // 估算值偏大时靠短页终止，实际收集数就是真实总数（窗口截断时为窗口上限）。
      totalHits = allHits.length

      // 热度分：与 views/service.ts 的 queryGameRankings 同口径——本周窗口
      // （getWeekKey() 起）内浏览×1 + 下载×3 求和；无本周命中的条目热度分 = 0。
      // R18 过滤不在这里做：已由 Meili filter `NOT (images.c_sexual_avg >= 1)`
      // 在检索阶段完成（showR18=false 时）；showR18 为 true/undefined 时不过滤，
      // 与现有路径一致。
      const weekKey = getWeekKey()
      const scoreMap = new Map<
        string,
        { total: number; downloads: number; views: number }
      >()
      if (allHits.length > 0) {
        const ids = allHits.map((h) => String(h.id))
        // 异常不吞：让其冒泡给 Elysia 错误处理（与本文件现有风格一致）
        const rows = (await db.execute(sql`
          SELECT target_id AS id,
            SUM(CASE WHEN kind = 'game_view' THEN total ELSE total * 3 END)::int AS total,
            SUM(CASE WHEN kind = 'game_download' THEN total ELSE 0 END)::int AS downloads,
            SUM(CASE WHEN kind = 'game_view' THEN total ELSE 0 END)::int AS views
          FROM galrc_stat_windows
          WHERE kind IN ('game_view', 'game_download')
            AND window_start >= ${weekKey}::date
            AND target_id = ANY(${ids}::text[])
          GROUP BY target_id
        `)) as unknown as Array<{
          id: string
          total: number
          downloads: number
          views: number
        }>
        for (const r of rows) {
          scoreMap.set(String(r.id), {
            total: Number(r.total) || 0,
            downloads: Number(r.downloads) || 0,
            views: Number(r.views) || 0,
          })
        }
      }

      // 排序口径（与首页本周热门同源，第一键即热度分）：
      //   1. 本周热度分（浏览×1 + 下载×3）— order 决定方向，默认 desc
      //   2. 同分决胜：本周下载量 desc（总分相同意味着浏览/下载结构不同，
      //      下载权重更高、更能代表真实需求，优先靠前）
      //   3. 本周浏览量 desc
      //   4. id asc（保证分页稳定，不随 Meili 返回顺序漂移）
      // order=asc 时所有键整体反转（含 id desc），使 asc 是 desc 的精确倒序。
      // 上面的视图/首页榜单无决胜键（ORDER BY total DESC），这里补稳定决胜键
      // 只影响同分条目之间的先后，不改变热度分口径本身。
      const dir = order === 'asc' ? -1 : 1
      const sorted = [...allHits].sort((a, b) => {
        const sa = scoreMap.get(String(a.id))
        const sb = scoreMap.get(String(b.id))
        const byTotal =
          ((sa?.total ?? 0) - (sb?.total ?? 0)) * dir
        if (byTotal !== 0) return byTotal
        const byDownloads =
          ((sa?.downloads ?? 0) - (sb?.downloads ?? 0)) * dir
        if (byDownloads !== 0) return byDownloads
        const byViews = ((sa?.views ?? 0) - (sb?.views ?? 0)) * dir
        if (byViews !== 0) return byViews
        const idA = String(a.id)
        const idB = String(b.id)
        return (idA < idB ? -1 : idA > idB ? 1 : 0) * dir
      })

      const start = (page - 1) * hitsPerPage
      const pageHits = sorted.slice(start, start + hitsPerPage)
      backfillImageUrls(pageHits)

      type SearchGamesReturn = {
        hits: typeof pageHits
        totalHits: number
        totalPages: number
        page: number
        hitsPerPage: number
        facetDistribution?: typeof facetDistribution
        processingTimeMs: number
      }
      const data: SearchGamesReturn = {
        hits: pageHits,
        totalHits,
        totalPages: Math.ceil(totalHits / hitsPerPage),
        page,
        hitsPerPage,
        processingTimeMs: 0,
      }
      if (includeFacets) {
        data.facetDistribution = facetDistribution
      }
      return data
    }

    const result = await index.search(safeQ || '', {
      page,
      hitsPerPage,
      filter: filterStr,
      sort: sort.length ? sort : undefined,
      attributesToRetrieve,
      facets: includeFacets ? ['olang', 'tags'] : undefined,
    })

    // Record tag view from first search result (fire-and-forget)
    // 注意：默认投影不含 tags，此时跳过计数；需要计数时调用方传 includeFacets=true。
    // 只记首个标签：命中结果里"出现过的标签"并不等于"用户看过该标签"，
    // 原先按第一个结果的全部 tags 逐条写入，一次搜索就能往
    // galrc_event_views（占全库 73% 的表）塞进几十行，写入放大且口径失真。
    if (safeQ && includeFacets && result.hits.length > 0) {
      const firstHit = result.hits[0] as Record<string, unknown>
      const hitTags = firstHit.tags as string[] | undefined
      const topTagId = hitTags?.[0]
      if (topTagId) {
        void bumpStatWindows('tag_view', topTagId).catch(() => {})
      }
    }

    backfillImageUrls(result.hits as Array<Record<string, unknown>>)

    type SearchGamesReturn = {
      hits: typeof result.hits
      totalHits: typeof result.totalHits
      totalPages: typeof result.totalPages
      page: typeof result.page
      hitsPerPage: typeof result.hitsPerPage
      facetDistribution?: typeof result.facetDistribution
      processingTimeMs: typeof result.processingTimeMs
    }
    const data: SearchGamesReturn = {
      hits: result.hits,
      totalHits: result.totalHits,
      totalPages: result.totalPages,
      page: result.page,
      hitsPerPage: result.hitsPerPage,
      processingTimeMs: result.processingTimeMs,
    }
    if (includeFacets) {
      data.facetDistribution = result.facetDistribution
    }
    return data
  },
  async meilisearchEmbeddersUpdate({
    url,
    embeddingApiKey,
    model,
    documentTemplateMaxBytes,
    documentTemplate,
  }: SearchModel.meilisearchEmbeddersUpdate) {
    const indexdata = await MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    ).updateEmbedders({
      body: {
        source: 'rest',
        url: url,
        headers: { Authorization: embeddingApiKey },
        request: { model: model, input: ['{{text}}', '{{..}}'] },
        documentTemplateMaxBytes: documentTemplateMaxBytes,
        response: {
          data: [
            {
              embedding: '{{embedding}}',
            },
            '{{..}}',
          ],
        },

        documentTemplate: documentTemplate,
      },
    })
    return indexdata
  },
  async meilisearchEmbeddersGet() {
    const indexdata = await MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    ).getEmbedders()
    return indexdata
  },
  async meilisearchPropertylist(indexName?: string) {
    const name = indexName || process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
    const indexdata = await MeiliClient.index(name).getDocuments({ limit: 1 })
    if (indexdata.results && indexdata.results.length > 0) {
      return Object.keys(indexdata.results[0])
    }
    return []
  },
  async meilisearchSearchableAttributesGet(indexName?: string) {
    const name = indexName || process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
    const index = MeiliClient.index(name)

    const searchable = await index.getSearchableAttributes()

    if (
      Array.isArray(searchable) &&
      searchable.length === 1 &&
      searchable[0] === '*'
    ) {
      return await Search.meilisearchPropertylist(name)
    }
    return searchable
  },
  async meilisearchSearchableAttributesUpdate({
    fields,
    indexName,
  }: SearchModel.meilisearchSearchableAttributesUpdate) {
    try {
      const name =
        indexName || process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
      const index = MeiliClient.index(name)
      await index.updateSearchableAttributes(fields)
      return { code: 200 }
    } catch (error) {
      throw status(500, error)
    }
  },
  async searchTags({ q, limit }: SearchModel.tagSearch) {
    const safeQ = normalizeSearchQuery(q)
    const result = await MeiliClient.index(
      process.env.MEILISEARCH_TAG_INDEXNAME || 'galrc_Tag',
    ).search(safeQ, {
      limit: limit || 50,
    })
    return {
      hits: result.hits,
      totalHits: result.estimatedTotalHits ?? 0,
    }
  },
  async searchProducers({
    q,
    page = 1,
    hitsPerPage = 24,
  }: SearchModel.producerSearch) {
    const safeQ = normalizeSearchQuery(q)
    const result = await MeiliClient.index(
      process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer',
    ).search(safeQ, {
      page,
      hitsPerPage,
    })
    return {
      hits: result.hits,
      totalHits: result.totalHits ?? 0,
      totalPages: result.totalPages ?? 0,
      page: result.page ?? page,
      hitsPerPage: result.hitsPerPage ?? hitsPerPage,
    }
  },
  async getStats() {
    const indexdata = await MeiliClient.getStats()
    return indexdata
  },
}
