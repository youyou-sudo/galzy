import {
  buildCoverUrl,
  bumpStatWindows,
  db,
  getWeekKey,
  MeiliClient,
  normalizeSearchQuery,
  sql,
} from '@api/libs'
import { buildGameSearchHitsByDisplayIds } from '@api/modules/cron/service'
import type { SQL } from 'drizzle-orm'
import { status } from 'elysia'
import { t } from 'try'
import {
  buildRestEmbedders,
  EMBEDDERS_TASK_TIMEOUT_MS,
  normalizeEmbedders,
  waitForEmbeddersTask,
} from './embedders'
import type { SearchModel } from './model'
import { querySearchSuggestions, recordHotSearchQuery } from './suggest'

// Backfill imageUrl: vndb 文档按 image id 构建 CDN 地址；kungal 文档 id 为空、
// url 为绝对地址（meili 会把 imageUrl 小写成 imageurl，运行时回填 camelCase）。
function backfillImageUrls(hits: Array<Record<string, unknown>>) {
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

    // Record tag view for top matching tag & hot search keyword (fire-and-forget)
    if (safeQ) {
      void recordHotSearchQuery(safeQ).catch(() => {})
    }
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
    if (safeQ && page === 1) {
      void recordHotSearchQuery(safeQ).catch(() => {})
    }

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

    // 当页展示字段：按 id 取轻量检索文档（与 Meili 文档同源同形状），
    // 输出字段与 Meili attributesToRetrieve 投影保持一致。
    const hydrateHotPage = async (ids: string[]) => {
      if (ids.length === 0) return []
      const docs = await buildGameSearchHitsByDisplayIds(ids)
      const docById = new Map(docs.map((doc) => [String(doc.id), doc]))
      const hits = ids
        .map((id) => docById.get(id))
        .filter((doc): doc is Record<string, unknown> => !!doc)
        .map((doc) => {
          const picked: Record<string, unknown> = {}
          for (const field of attributesToRetrieve) {
            if (field in doc) picked[field] = doc[field]
          }
          return picked
        })
      backfillImageUrls(hits)
      return hits
    }

    // 综合排序：先按本周热度分（浏览×1 + 下载×3）排序再切页。
    // 热度分在 DB 增量表里，Meili 静态字段拿不到，所以按以下两条路径取命中：
    //   1) 空查询词 + 不取 facets → DB 直查（见下方 SQL 路径）：命中集合与筛选
    //      口径对齐 Meili 文档，省掉 Meili 往返（约 20ms），且不受 maxTotalHits=1000
    //      截断，返回真实总数/完整分页；
    //   2) 带查询词或 facets → Meili 检索后内存排序（q 有命中时只要几 ms）。
    if (isHot) {
      if (!safeQ && !includeFacets) {
        // 语义对齐 CronService 的 Meili 文档（gameMeiliDocBase / kungalOnlyMeiliDoc）：
        //   - coverage：alistb 有 vn 行或任一 kungal work；
        //   - olang：vn 行取 vn.olang，kungal-only 取 kungal work 的 olang；
        //   - tags：vn 行在 zhtags.exhibition=true 的标签里命中任一即可（OR）；
        //   - released_first：kungal(vndb_id) 优先 → releases 最早发售日 → ''；
        //   - r18 关闭：vn 行看 c_image 的 c_sexual_avg < 1；kungal-only 行只有
        //     存在有效封面且 content_rating='r18' 才被剔除（与 images=null 命中
        //     NOT 过滤的 Meili 行为一致）。
        const conds: SQL[] = []
        if (olang) {
          conds.push(sql`(
            (vn.id IS NOT NULL AND vn.olang = ${olang})
            OR (vn.id IS NULL AND COALESCE(kwa.olang, kwv.olang) = ${olang})
          )`)
        }
        const tagArr = tags ? (Array.isArray(tags) ? tags : [tags]) : []
        if (tagArr.length > 0) {
          conds.push(sql`
            vn.id IS NOT NULL AND EXISTS (
              SELECT 1 FROM tags_vn tv
              INNER JOIN galrc_zhtag z ON z.id = tv.tag
              WHERE tv.vid = vn.id AND z.exhibition = TRUE
                AND tv.tag = ANY(${sql.param(tagArr)}::text[])
            )
          `)
        }
        if (startDate && endDate) {
          const releasedExpr = sql`CASE WHEN vn.id IS NOT NULL THEN COALESCE(
              (SELECT kw.released_first FROM galrc_kungal_works kw WHERE kw.vndb_id = vn.id LIMIT 1),
              (SELECT MIN(r.released) FROM releases_vn rv INNER JOIN releases r ON r.id = rv.id
                WHERE rv.vid = vn.id AND r.released IS NOT NULL),
              ''
            ) ELSE COALESCE(kwa.released_first, kwv.released_first, '') END`
          conds.push(
            sql`${releasedExpr} >= ${startDate} AND ${releasedExpr} <= ${endDate}`,
          )
        }
        if (r18 === false) {
          conds.push(sql`(
            (vn.id IS NOT NULL AND COALESCE(cim.c_sexual_avg, 0) < 1)
            OR (vn.id IS NULL AND NOT (
              COALESCE(kwa.cover_url, kwv.cover_url) IS NOT NULL
              AND COALESCE(kwa.cover_width, kwv.cover_width) IS NOT NULL
              AND COALESCE(kwa.cover_height, kwv.cover_height) IS NOT NULL
              AND COALESCE(kwa.content_rating, kwv.content_rating) = 'r18'
            ))
          )`)
        }
        const filterWhere = conds.length
          ? sql`AND ${sql.join(conds, sql` AND `)}`
          : sql``
        const joins = sql`
          FROM galrc_alistb a
          LEFT JOIN vn ON vn.id = a.vid
          LEFT JOIN galrc_kungal_works kwa ON kwa.id = a.kungal_id
          LEFT JOIN galrc_kungal_works kwv ON kwv.vndb_id = a.vid AND kwa.id IS NULL
          ${
            r18 === false
              ? sql`LEFT JOIN images cim ON cim.id = vn.c_image`
              : sql``
          }
        `
        const where = sql`
          WHERE (vn.id IS NOT NULL OR kwa.id IS NOT NULL OR kwv.id IS NOT NULL)
          ${filterWhere}
        `
        const dirSql = sql.raw(order === 'asc' ? 'ASC' : 'DESC')
        // order=asc 时所有排序键整体反转（含 id desc），使 asc 是 desc 的精确倒序
        const idDirSql = sql.raw(order === 'asc' ? 'DESC' : 'ASC')
        const offset = (page - 1) * hitsPerPage
        const weekKey = getWeekKey()
        const [pageRows, countRows] = await Promise.all([
          db.execute(sql`
            WITH week AS (
              SELECT target_id AS id,
                SUM(CASE WHEN kind = 'game_view' THEN total ELSE total * 3 END)::int AS total,
                SUM(CASE WHEN kind = 'game_download' THEN total ELSE 0 END)::int AS downloads,
                SUM(CASE WHEN kind = 'game_view' THEN total ELSE 0 END)::int AS views
              FROM galrc_stat_windows
              WHERE kind IN ('game_view', 'game_download')
                AND window_start >= ${weekKey}::date
              GROUP BY target_id
            ), filtered AS (
              SELECT a.display_id AS id,
                COALESCE(s.total, 0) AS total,
                COALESCE(s.downloads, 0) AS downloads,
                COALESCE(s.views, 0) AS views
              ${joins}
              LEFT JOIN week s ON s.id = a.display_id
              ${where}
            )
            SELECT id FROM filtered
            ORDER BY total ${dirSql}, downloads ${dirSql}, views ${dirSql}, id ${idDirSql}
            LIMIT ${hitsPerPage} OFFSET ${offset}
          `),
          db.execute(sql`
            SELECT count(*)::int AS cnt ${joins} ${where}
          `),
        ])
        const pageIds = (pageRows as Array<{ id: string }>).map((r) =>
          String(r.id),
        )
        const totalHits = Number(
          (countRows[0] as { cnt?: number } | undefined)?.cnt ?? 0,
        )
        const pageHits = await hydrateHotPage(pageIds)
        return {
          hits: pageHits,
          totalHits,
          totalPages: Math.ceil(totalHits / hitsPerPage),
          page,
          hitsPerPage,
          processingTimeMs: 0,
        }
      }

      // Meili 路径（带查询词或 includeFacets）：一次 limit=1000 只取 id，
      // 排序后只对当页 ≤ hitsPerPage 个 id 补齐展示字段。
      const chunk = await index.search(safeQ || '', {
        limit: 1000,
        filter: filterStr,
        attributesToRetrieve: ['id'],
        facets: includeFacets ? ['olang', 'tags'] : undefined,
      })
      const allIds = (chunk.hits as Array<{ id: string }>).map((h) =>
        String(h.id),
      )
      // 窗口内实际收集数即总命中（窗口截断时为上限），与旧实现口径一致。
      const totalHits = allIds.length
      const facetDistribution = chunk.facetDistribution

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
      if (allIds.length > 0) {
        const ids = allIds
        // 异常不吞：让其冒泡给 Elysia 错误处理（与本文件现有风格一致）
        const rows = (await db.execute(sql`
          SELECT target_id AS id,
            SUM(CASE WHEN kind = 'game_view' THEN total ELSE total * 3 END)::int AS total,
            SUM(CASE WHEN kind = 'game_download' THEN total ELSE 0 END)::int AS downloads,
            SUM(CASE WHEN kind = 'game_view' THEN total ELSE 0 END)::int AS views
          FROM galrc_stat_windows
          WHERE kind IN ('game_view', 'game_download')
            AND window_start >= ${weekKey}::date
            AND target_id = ANY(${sql.param(ids)}::text[])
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
      const sorted = [...allIds].sort((idA, idB) => {
        const sa = scoreMap.get(idA)
        const sb = scoreMap.get(idB)
        const byTotal = ((sa?.total ?? 0) - (sb?.total ?? 0)) * dir
        if (byTotal !== 0) return byTotal
        const byDownloads = ((sa?.downloads ?? 0) - (sb?.downloads ?? 0)) * dir
        if (byDownloads !== 0) return byDownloads
        const byViews = ((sa?.views ?? 0) - (sb?.views ?? 0)) * dir
        if (byViews !== 0) return byViews
        return (idA < idB ? -1 : idA > idB ? 1 : 0) * dir
      })

      const start = (page - 1) * hitsPerPage
      const pageIds = sorted.slice(start, start + hitsPerPage)
      const pageHits = await hydrateHotPage(pageIds)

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
  async meilisearchEmbeddersUpdate(
    input: SearchModel.meilisearchEmbeddersUpdate,
  ) {
    const index = MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    )
    const enqueued = await index.updateEmbedders(buildRestEmbedders(input))
    try {
      // 等待任务真正完成：设置更新是异步任务，failed/canceled 时要报错而不是假成功。
      // 超时 20s 低于 web→API 的 30s FETCH_TIMEOUT_MS，保证错误消息先返回。
      return await waitForEmbeddersTask(MeiliClient.tasks, enqueued.taskUid, {
        timeout: EMBEDDERS_TASK_TIMEOUT_MS,
        interval: 100,
      })
    } catch (error) {
      throw status(422, error instanceof Error ? error.message : String(error))
    }
  },
  async meilisearchEmbeddersGet() {
    const indexdata = await MeiliClient.index(
      process.env.MEILISEARCH_INDEXNAME || 'galzy_games',
    ).getEmbedders()
    // 归一化为前端表单使用的扁平形状（apiKey / model），兼容历史 headers 写入
    return normalizeEmbedders(indexdata)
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
  async suggest(params: SearchModel.suggest) {
    return querySearchSuggestions(params, {
      fetchHotGames: async (limit, r18) => {
        const res = await Search.searchGames({
          q: '',
          page: 1,
          hitsPerPage: limit,
          sortBy: 'hot',
          order: 'desc',
          r18,
          includeFacets: false,
        })
        return (res.hits ?? []) as Array<Record<string, unknown>>
      },
    })
  },
  async getStats() {
    const indexdata = await MeiliClient.getStats()
    return indexdata
  },
}
