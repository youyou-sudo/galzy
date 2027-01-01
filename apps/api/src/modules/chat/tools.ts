import {
  buildCoverUrl,
  db,
  getMonthStart,
  kungalWorks,
  MeiliClient,
  normalizeSearchQuery,
  producers,
  shouldUseKungalCover,
  sql,
  tags,
  zhtags,
} from '@api/libs'
import {
  collectCloudreveFilesForGameId,
  normalizeIndexedGameFiles,
} from '@api/modules/cron/game-files'
import { ViewsService } from '@api/modules/views/service'
import { and, eq, ilike, inArray, isNull, or } from 'drizzle-orm'
import {
  type ChatDownloadGameGroup,
  type ChatDownloadWidget,
  type ChatSourceItem,
  type ChatTagRankingWidget,
  normalizeSourceItem,
} from './service'
import type {
  ChatToolStep,
  IncomingToolCall,
  ToolExecutionOutcome,
} from './tool-defs'

export {
  buildChatSystemPrompt,
  CHAT_AGENT_TOOLS,
  type ChatToolStep,
  type IncomingToolCall,
  type ToolExecutionOutcome,
} from './tool-defs'

function pickPreferredTitle(
  titlesObj: Array<{ lang?: string | null; title?: string | null }>,
  olang?: string | null,
  fallback = '',
): string {
  const byLang = (prefix: string) =>
    titlesObj.find(
      (t) =>
        typeof t.lang === 'string' &&
        t.lang.toLowerCase().startsWith(prefix) &&
        t.title?.trim(),
    )?.title
  return (
    byLang('zh-hans') ||
    byLang('zh') ||
    (olang
      ? titlesObj.find((t) => t.lang === olang && t.title?.trim())?.title
      : undefined) ||
    titlesObj.find((t) => t.title?.trim())?.title ||
    fallback
  )
}

function parseJsonArgs(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** 批量解析标签 ID → 站内展示名称，用于生成 `[标签名](/tags/<id>)` 链接。 */
async function resolveTagNameMap(
  tagIds: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(tagIds.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const rows = await db
    .select({ id: tags.id, name: tags.name, zhName: zhtags.name })
    .from(tags)
    .leftJoin(zhtags, eq(zhtags.id, tags.id))
    .where(
      and(
        inArray(tags.id, unique),
        or(isNull(zhtags.id), eq(zhtags.exhibition, true)),
      ),
    )
    .catch(() => [])
  return new Map(rows.map((r) => [r.id, r.zhName ?? r.name ?? r.id]))
}

/** 批量解析游戏展示 ID → 主要会社（开发商优先），用于生成 `[会社名](/producer/<pid>)` 链接。 */
async function resolveGameProducerLinks(
  displayIds: string[],
): Promise<Map<string, Array<{ pid: string; name: string }>>> {
  const unique = [...new Set(displayIds.filter(Boolean))]
  if (unique.length === 0) return new Map()
  const rows = (await db
    .execute(sql`
      SELECT
        a.display_id AS display_id,
        p.id AS pid,
        COALESCE(NULLIF(TRIM(p.original), ''), NULLIF(TRIM(p.name), ''), p.id) AS name,
        BOOL_OR(rp.developer) AS is_dev
      FROM galrc_alistb a
      INNER JOIN releases_vn rv ON rv.vid = a.vid
      INNER JOIN releases_producers rp ON rp.id = rv.id
      INNER JOIN producers p ON p.id = rp.pid
      WHERE a.display_id = ANY(${sql.param(unique)}::text[])
      GROUP BY a.display_id, p.id, p.original, p.name
      ORDER BY BOOL_OR(rp.developer) DESC, p.id ASC
    `)
    .catch(() => [])) as unknown as Array<{
    display_id: string
    pid: string
    name: string
    is_dev: boolean
  }>
  const byGame = new Map<
    string,
    Array<{ pid: string; name: string; isDev: boolean }>
  >()
  for (const row of rows) {
    const list = byGame.get(row.display_id) ?? []
    list.push({ pid: row.pid, name: row.name, isDev: Boolean(row.is_dev) })
    byGame.set(row.display_id, list)
  }
  const result = new Map<string, Array<{ pid: string; name: string }>>()
  for (const [id, list] of byGame) {
    const devs = list.filter((p) => p.isDev)
    const chosen = (devs.length > 0 ? devs : list).slice(0, 3)
    result.set(
      id,
      chosen.map(({ pid, name }) => ({ pid, name })),
    )
  }
  return result
}

function formatTagLinks(
  rawTagIds: unknown,
  tagNameMap: Map<string, string>,
  fallbackTagNames: unknown,
  limit: number,
): string {
  if (Array.isArray(rawTagIds) && rawTagIds.length > 0) {
    const linked = rawTagIds
      .map((t) => String(t ?? '').trim())
      .filter((id) => id && tagNameMap.has(id))
      .slice(0, limit)
      .map((id) => `[${tagNameMap.get(id)}](/tags/${id})`)
    if (linked.length > 0) return linked.join('、')
  }
  return Array.isArray(fallbackTagNames)
    ? fallbackTagNames.slice(0, limit).join('、')
    : ''
}

async function runSearchGames(
  args: Record<string, unknown>,
  indexName: string,
): Promise<{
  label: string
  query: string
  resultText: string
  sources: ChatSourceItem[]
}> {
  const rawQueries = Array.isArray(args.queries)
    ? args.queries.map((q) => String(q ?? '').trim()).filter(Boolean)
    : typeof args.query === 'string' && args.query.trim()
      ? [args.query.trim()]
      : []
  const queries = [...new Set(rawQueries)].slice(0, 6)
  if (queries.length === 0) queries.push('')

  const limitPerQuery = Math.min(
    12,
    Math.max(1, Number(args.limitPerQuery) || 6),
  )
  const filters: string[] = []
  if (typeof args.olang === 'string' && args.olang.trim()) {
    filters.push(`olang = "${args.olang.trim().replace(/"/g, '')}"`)
  }
  const startDate =
    typeof args.startDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(args.startDate)
      ? args.startDate
      : null
  const endDate =
    typeof args.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.endDate)
      ? args.endDate
      : null
  if (startDate) filters.push(`released_first >= "${startDate}"`)
  if (endDate) filters.push(`released_first <= "${endDate}"`)

  const sortBy = typeof args.sortBy === 'string' ? args.sortBy : 'relevance'
  const sort = sortBy && sortBy !== 'relevance' ? [`${sortBy}:desc`] : undefined
  const filterStr = filters.length > 0 ? filters.join(' AND ') : undefined
  const index = MeiliClient.index(indexName)

  // 所有关键词一次性并行检索（优先尝试 default embedder 混合检索，未配置或不支持时无缝回落关键词检索）
  const searchOne = async (q: string) => {
    const safeQ = normalizeSearchQuery(q)
    const baseOpts = {
      limit: limitPerQuery,
      filter: filterStr,
      sort,
      attributesToRetrieve: [
        'id',
        'titles_obj',
        'titles',
        'olang',
        'images',
        'rating',
        'released_first',
        'tags',
        'tag_names',
        'description',
      ],
    }
    if (safeQ && !sort) {
      try {
        return await index.search(safeQ, {
          ...baseOpts,
          hybrid: { embedder: 'default', semanticRatio: 0.5 },
        })
      } catch {
        /* 索引未配置 default embedder 或向量服务未开时自动回退纯关键词检索 */
      }
    }
    return await index.search(safeQ, baseOpts)
  }

  const results = await Promise.all(
    queries.map((q) => searchOne(q).catch(() => ({ hits: [] as unknown[] }))),
  )

  const seen = new Set<string>()
  const sources: ChatSourceItem[] = []
  const collectedHits: Array<{
    id: string
    hit: Record<string, unknown>
    src: ChatSourceItem | null
  }> = []
  const allTagIds: string[] = []

  for (let qi = 0; qi < results.length; qi++) {
    const hits = Array.isArray(results[qi]?.hits) ? results[qi].hits : []
    for (const rawHit of hits) {
      if (!rawHit || typeof rawHit !== 'object') continue
      const hit = rawHit as Record<string, unknown>
      const id = hit.id == null ? '' : String(hit.id)
      if (!id || seen.has(id)) continue
      seen.add(id)

      const src = normalizeSourceItem(hit)
      if (src) sources.push(src)
      if (Array.isArray(hit.tags)) {
        for (const t of hit.tags.slice(0, 8)) {
          if (typeof t === 'string' && t) allTagIds.push(t)
        }
      }
      collectedHits.push({ id, hit, src })
    }
  }

  const [tagNameMap, producerMap] = await Promise.all([
    resolveTagNameMap(allTagIds),
    resolveGameProducerLinks(collectedHits.map((item) => item.id)),
  ])

  const lines: string[] = []
  for (const { id, hit, src } of collectedHits) {
    const title = src ? pickPreferredTitle(src.titles_obj, src.olang, id) : id
    const rating =
      typeof hit.rating === 'number' ? hit.rating.toFixed(2) : '暂无'
    const released =
      typeof hit.released_first === 'string' && hit.released_first
        ? hit.released_first
        : '未知'
    const producerLinks = (producerMap.get(id) ?? [])
      .map((p) => `[${p.name}](/producer/${p.pid})`)
      .join('、')
    const tagLinks = formatTagLinks(hit.tags, tagNameMap, hit.tag_names, 8)
    const descRaw =
      typeof hit.description === 'string'
        ? hit.description.replace(/\s+/g, ' ').trim()
        : ''
    const desc = descRaw.length > 160 ? `${descRaw.slice(0, 160)}…` : descRaw
    lines.push(
      `- [${title}](/${id})（ID: ${id}） | 发售: ${released} | 评分: ${rating}${producerLinks ? ` | 会社: ${producerLinks}` : ''}${tagLinks ? ` | 标签: ${tagLinks}` : ''}${desc ? ` | 简介: ${desc}` : ''}`,
    )
  }

  const joinedQueries = queries.filter(Boolean).join(' / ') || '全部作品'
  return {
    label: `并行检索游戏：${joinedQueries}`,
    query: joinedQueries,
    resultText:
      lines.length > 0
        ? `共检索到 ${lines.length} 部站内作品（查询词：${joinedQueries}）：\n${lines.join('\n')}`
        : `未在站内检索到与「${joinedQueries}」匹配的作品。`,
    sources,
  }
}

async function runGetTagRankings(args: Record<string, unknown>): Promise<{
  label: string
  resultText: string
  tagRanking: ChatTagRankingWidget
}> {
  const periodRaw = args.period
  const period: 'week' | 'month' | 'all' =
    periodRaw === 'month' || periodRaw === 'all' ? periodRaw : 'week'
  const limit = Math.min(30, Math.max(5, Number(args.limit) || 20))
  const periodLabel =
    period === 'month' ? '月榜' : period === 'all' ? '总榜' : '周榜'

  let rawRows: Array<{ id: string; total: number }> = []

  if (period === 'week') {
    const hot = await ViewsService.getHotTags()
    const items = hot.slice(0, limit).map((item, index) => ({
      rank: index + 1,
      id: item.tag,
      name: item.title ?? item.tag,
      views: item.total,
    }))
    const tagRanking: ChatTagRankingWidget = {
      kind: 'tag_ranking',
      title: '热门标签',
      period,
      periodLabel,
      items,
    }
    const summaryLines = items
      .slice(0, 10)
      .map((i) => `${i.rank}. [${i.name}](/tags/${i.id})（${i.views}）`)
      .join('；')
    return {
      label: `查询热门标签（${periodLabel}）`,
      resultText:
        items.length > 0
          ? `热门标签${periodLabel}（共 ${items.length} 项，前端已自动渲染完整排行榜卡片）：前 10 名依次为：${summaryLines}`
          : `当前暂无热门标签${periodLabel}数据。`,
      tagRanking,
    }
  }

  if (period === 'month') {
    const monthStart = getMonthStart()
    const rows = (await db.execute(sql`
      SELECT target_id AS id, SUM(total)::int AS total
      FROM galrc_stat_windows
      WHERE kind = 'tag_view' AND window_start >= ${monthStart}::date
      GROUP BY target_id
      ORDER BY 2 DESC
      LIMIT 40
    `)) as unknown as Array<{ id: string; total: number }>
    rawRows = rows
  } else {
    const rows = (await db.execute(sql`
      SELECT target_id AS id, total::int AS total
      FROM galrc_stat_totals
      WHERE kind = 'tag_view'
      ORDER BY total DESC
      LIMIT 40
    `)) as unknown as Array<{ id: string; total: number }>
    rawRows = rows
  }

  if (rawRows.length === 0) {
    const fallback = await ViewsService.getHotTags()
    const items = fallback.slice(0, limit).map((item, index) => ({
      rank: index + 1,
      id: item.tag,
      name: item.title ?? item.tag,
      views: item.total,
    }))
    return {
      label: `查询热门标签（${periodLabel}）`,
      resultText:
        items.length > 0
          ? `热门标签${periodLabel}（前 10 名）：${items
              .slice(0, 10)
              .map((i) => `${i.rank}. [${i.name}](/tags/${i.id})（${i.views}）`)
              .join('；')}`
          : '暂无热门标签数据。',
      tagRanking: {
        kind: 'tag_ranking',
        title: '热门标签',
        period,
        periodLabel,
        items,
      },
    }
  }

  const tagIds = rawRows.map((r) => r.id)
  const tagMeta = await db
    .select({ id: tags.id, name: tags.name, zhName: zhtags.name })
    .from(tags)
    .leftJoin(zhtags, eq(zhtags.id, tags.id))
    .where(
      and(
        inArray(tags.id, tagIds),
        or(isNull(zhtags.id), eq(zhtags.exhibition, true)),
      ),
    )
  const visible = new Map(
    tagMeta.map((r) => [r.id, r.zhName ?? r.name ?? r.id]),
  )
  const items = rawRows
    .filter((r) => visible.has(r.id))
    .slice(0, limit)
    .map((r, idx) => ({
      rank: idx + 1,
      id: r.id,
      name: visible.get(r.id) ?? r.id,
      views: Number(r.total) || 0,
    }))

  const tagRanking: ChatTagRankingWidget = {
    kind: 'tag_ranking',
    title: '热门标签',
    period,
    periodLabel,
    items,
  }
  return {
    label: `查询热门标签（${periodLabel}）`,
    resultText: `热门标签${periodLabel}（共 ${items.length} 项，前端已自动渲染排行榜卡片）：前 10 名为 ${items
      .slice(0, 10)
      .map((i) => `${i.rank}. [${i.name}](/tags/${i.id})（${i.views}）`)
      .join('；')}`,
    tagRanking,
  }
}

async function runGetProducerWorks(args: Record<string, unknown>): Promise<{
  label: string
  query: string
  resultText: string
  sources: ChatSourceItem[]
}> {
  const rawQueries = Array.isArray(args.queries)
    ? args.queries.map((q) => String(q ?? '').trim()).filter(Boolean)
    : typeof args.query === 'string' && args.query.trim()
      ? [args.query.trim()]
      : []
  const queries = [...new Set(rawQueries)].slice(0, 5)
  const sortOrder = args.sortOrder === 'desc' ? 'desc' : 'asc'
  const producerIndexName =
    process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer'

  if (queries.length === 0) {
    return {
      label: '查询会社作品',
      query: '',
      resultText: '未提供会社名称。',
      sources: [],
    }
  }

  // 并行在 PostgreSQL（含 alias/original/latin/name）与 Meilisearch 厂商索引定位候选会社
  const [dbCandidatesNested, meiliCandidatesNested] = await Promise.all([
    Promise.all(
      queries.map((q) =>
        db
          .select({
            id: producers.id,
            name: producers.name,
            original: producers.original,
            latin: producers.latin,
            alias: producers.alias,
          })
          .from(producers)
          .where(
            or(
              eq(producers.id, q),
              ilike(producers.name, `%${q}%`),
              ilike(producers.original, `%${q}%`),
              ilike(producers.latin, `%${q}%`),
              ilike(producers.alias, `%${q}%`),
            ),
          )
          .limit(12)
          .catch(() => []),
      ),
    ),
    Promise.all(
      queries.map((q) =>
        MeiliClient.index(producerIndexName)
          .search(normalizeSearchQuery(q), { limit: 6 })
          .then((r) =>
            (r.hits as Array<Record<string, unknown>>)
              .map((h) => (typeof h.id === 'string' ? h.id : ''))
              .filter(Boolean),
          )
          .catch(() => [] as string[]),
      ),
    ),
  ])

  const candidateIds = new Set<string>()
  const producerMeta = new Map<
    string,
    {
      id: string
      name: string | null
      original: string | null
      alias: string | null
    }
  >()
  for (const list of dbCandidatesNested) {
    for (const p of list) {
      candidateIds.add(p.id)
      producerMeta.set(p.id, p)
    }
  }
  const extraMeiliIds = meiliCandidatesNested
    .flat()
    .filter((id) => !producerMeta.has(id))
  if (extraMeiliIds.length > 0) {
    const rows = await db
      .select({
        id: producers.id,
        name: producers.name,
        original: producers.original,
        alias: producers.alias,
      })
      .from(producers)
      .where(inArray(producers.id, extraMeiliIds))
      .catch(() => [])
    for (const p of rows) {
      candidateIds.add(p.id)
      producerMeta.set(p.id, p)
    }
  }

  const joinedQ = queries.join(' / ')
  if (candidateIds.size === 0) {
    return {
      label: `查询会社作品：${joinedQ}`,
      query: joinedQ,
      resultText: `未在站内找到与「${joinedQ}」匹配的会社/厂商。`,
      sources: [],
    }
  }

  // 统计各候选会社在站内（alistb）且作为 developer 优先的作品数，挑出主匹配会社
  const pidList = [...candidateIds]
  const countRows = (await db.execute(sql`
    SELECT rp.pid AS pid,
      COUNT(DISTINCT a.display_id) FILTER (WHERE rp.developer = TRUE)::int AS dev_cnt,
      COUNT(DISTINCT a.display_id)::int AS all_cnt
    FROM releases_producers rp
    INNER JOIN releases_vn rv ON rv.id = rp.id
    INNER JOIN galrc_alistb a ON a.vid = rv.vid
    WHERE rp.pid = ANY(${sql.param(pidList)}::text[])
    GROUP BY rp.pid
    ORDER BY dev_cnt DESC, all_cnt DESC
  `)) as unknown as Array<{ pid: string; dev_cnt: number; all_cnt: number }>

  if (countRows.length === 0) {
    return {
      label: `查询会社作品：${joinedQ}`,
      query: joinedQ,
      resultText: `已找到会社（${[...producerMeta.values()]
        .slice(0, 3)
        .map((p) => `[${p.name || p.id}](/producer/${p.id})`)
        .join('、')}），但站内暂未收录其游戏条目。`,
      sources: [],
    }
  }

  // 优先精确匹配名称/别名的有作品会社，否则取开发作品数最多的会社
  const lowerQueries = queries.map((q) => q.toLowerCase())
  const exactHit = countRows.find((r) => {
    const m = producerMeta.get(r.pid)
    if (!m) return false
    const fields = [m.name, m.original, ...(m.alias?.split(/\r?\n/) ?? [])]
      .filter((s): s is string => !!s)
      .map((s) => s.trim().toLowerCase())
    return lowerQueries.some((q) => fields.includes(q))
  })
  const chosen = exactHit ?? countRows[0]
  const chosenPid = chosen.pid
  const chosenMeta = producerMeta.get(chosenPid)
  const devOnlyFilter =
    chosen.dev_cnt > 0 ? sql`AND rp.developer = TRUE` : sql``

  const gameRows = (await db.execute(sql`
    SELECT
      a.display_id AS id,
      v.id AS vid,
      v.olang AS olang,
      ROUND((COALESCE(v.c_rating, v.c_average) / 10.0)::numeric, 2)::float8 AS rating,
      v.synced_at AS synced_at,
      im.id AS image_id,
      im.width AS image_width,
      im.height AS image_height,
      COALESCE(
        (SELECT kw.released_first FROM galrc_kungal_works kw WHERE kw.vndb_id = v.id AND kw.released_first IS NOT NULL AND kw.released_first <> '' LIMIT 1),
        (SELECT MIN(r.released) FROM releases_vn rv2 INNER JOIN releases r ON r.id = rv2.id WHERE rv2.vid = v.id AND r.released IS NOT NULL AND r.released <> '' AND r.released <> 'TBA')
      ) AS released_first,
      COALESCE(
        (SELECT json_agg(row_to_json(t.*)) FROM (SELECT lang, title FROM vn_titles WHERE id = v.id) t),
        '[]'::json
      ) AS titles_obj
    FROM galrc_alistb a
    INNER JOIN vn v ON v.id = a.vid
    LEFT JOIN images im ON im.id = v.c_image
    WHERE EXISTS (
      SELECT 1 FROM releases_producers rp
      INNER JOIN releases_vn rv ON rv.id = rp.id
      WHERE rv.vid = v.id AND rp.pid = ${chosenPid} ${devOnlyFilter}
    )
  `)) as unknown as Array<{
    id: string
    vid: string
    olang: string | null
    rating: number | null
    synced_at: Date | string | null
    image_id: string | null
    image_width: number | null
    image_height: number | null
    released_first: string | null
    titles_obj: Array<{ lang?: string | null; title?: string | null }>
  }>

  const vids = gameRows.map((r) => r.vid)
  const kungalCovers =
    vids.length > 0
      ? await db
          .select({
            vndbId: kungalWorks.vndbId,
            coverUrl: kungalWorks.coverUrl,
            coverWidth: kungalWorks.coverWidth,
            coverHeight: kungalWorks.coverHeight,
          })
          .from(kungalWorks)
          .where(inArray(kungalWorks.vndbId, vids))
          .catch(() => [])
      : []
  const kungalByVid = new Map(kungalCovers.map((k) => [k.vndbId, k]))

  const sorted = [...gameRows].sort((a, b) => {
    const da = a.released_first || '9999-99-99'
    const dbDate = b.released_first || '9999-99-99'
    return sortOrder === 'asc'
      ? da.localeCompare(dbDate)
      : dbDate.localeCompare(da)
  })

  const sources: ChatSourceItem[] = []
  const lines: string[] = []

  for (const row of sorted) {
    const kungal = kungalByVid.get(row.vid)
    let coverUrl: string | null = null
    if (
      shouldUseKungalCover(
        {
          url: kungal?.coverUrl,
          width: kungal?.coverWidth,
          height: kungal?.coverHeight,
        },
        Boolean(row.image_id),
      )
    ) {
      coverUrl = kungal?.coverUrl ?? null
    } else if (row.image_id) {
      coverUrl = buildCoverUrl(row.image_id, row.image_width, row.image_height)
    }

    const titlesObj = Array.isArray(row.titles_obj) ? row.titles_obj : []
    const updatedIso = row.synced_at
      ? row.synced_at instanceof Date
        ? row.synced_at.toISOString()
        : new Date(row.synced_at).toISOString()
      : null

    sources.push({
      id: row.id,
      titles_obj: titlesObj,
      olang: row.olang,
      coverUrl,
      rating: typeof row.rating === 'number' ? row.rating : null,
      releasedFirst: row.released_first,
      updatedAt: updatedIso,
      url: `/${row.id}`,
    })

    const title = pickPreferredTitle(titlesObj, row.olang, row.id)
    lines.push(
      `- [${title}](/${row.id}) | 发售日期: ${row.released_first || '未知'}${row.rating != null ? ` | 评分: ${row.rating}` : ''}`,
    )
  }

  const producerTitle = [
    chosenMeta?.original || chosenMeta?.name,
    chosenMeta?.name,
  ]
    .filter((v, idx, arr): v is string => !!v && arr.indexOf(v) === idx)
    .join(' / ')

  return {
    label: `查询会社收录作品：${producerTitle || joinedQ}`,
    query: producerTitle || joinedQ,
    resultText: `会社 [${producerTitle || chosenPid}](/producer/${chosenPid})（ID: ${chosenPid}，站内链接: /producer/${chosenPid}）在站内共收录了 ${sorted.length} 部作品（前端已自动渲染作品封面横向轮播）：\n${lines.join('\n')}`,
    sources,
  }
}

async function runGetGameDetails(
  args: Record<string, unknown>,
  indexName: string,
): Promise<{
  label: string
  resultText: string
  sources: ChatSourceItem[]
}> {
  const rawIds = Array.isArray(args.ids)
    ? args.ids.map((s) => String(s ?? '').trim()).filter(Boolean)
    : []
  const rawNames = Array.isArray(args.names)
    ? args.names.map((s) => String(s ?? '').trim()).filter(Boolean)
    : []

  const index = MeiliClient.index(indexName)
  const resolvedByNames = await Promise.all(
    rawNames.slice(0, 6).map((name) =>
      index
        .search(normalizeSearchQuery(name), {
          limit: 1,
          attributesToRetrieve: ['id'],
        })
        .then((r) => {
          const first = r.hits[0] as Record<string, unknown> | undefined
          return first?.id ? String(first.id) : null
        })
        .catch(() => null),
    ),
  )

  const targetIds = [
    ...new Set([...rawIds, ...resolvedByNames.filter((x): x is string => !!x)]),
  ].slice(0, 8)

  if (targetIds.length === 0) {
    return {
      label: '查询游戏详情',
      resultText: '未找到对应的游戏条目 ID。',
      sources: [],
    }
  }

  const hits = await Promise.all(
    targetIds.map(
      (id) =>
        index.getDocument(id).catch(() => null) as Promise<Record<
          string,
          unknown
        > | null>,
    ),
  )

  const validDocs = hits.filter((doc): doc is Record<string, unknown> =>
    Boolean(doc && typeof doc === 'object'),
  )
  const detailTagIds = validDocs.flatMap((doc) =>
    Array.isArray(doc.tags)
      ? doc.tags
          .slice(0, 15)
          .filter((t): t is string => typeof t === 'string' && Boolean(t))
      : [],
  )
  const [tagNameMap, producerMap] = await Promise.all([
    resolveTagNameMap(detailTagIds),
    resolveGameProducerLinks(validDocs.map((doc) => String(doc.id ?? ''))),
  ])

  const sources: ChatSourceItem[] = []
  const sections: string[] = []

  for (const doc of validDocs) {
    const src = normalizeSourceItem(doc)
    if (src) sources.push(src)
    const id = String(doc.id ?? '')
    const title = src ? pickPreferredTitle(src.titles_obj, src.olang, id) : id
    const rating =
      typeof doc.rating === 'number' ? doc.rating.toFixed(2) : '暂无'
    const released =
      typeof doc.released_first === 'string' && doc.released_first
        ? doc.released_first
        : '未知'
    const producerLinks = (producerMap.get(id) ?? [])
      .map((p) => `[${p.name}](/producer/${p.pid})`)
      .join('、')
    const tagLinks =
      formatTagLinks(doc.tags, tagNameMap, doc.tag_names, 15) || '无'
    const desc =
      typeof doc.description === 'string'
        ? doc.description.replace(/\s+/g, ' ').trim().slice(0, 500)
        : '暂无简介'
    sections.push(
      `### [${title}](/${id})（ID: ${id}，站内链接: /${id}）\n- 发售日：${released} | 评分：${rating} | 原语言：${doc.olang ?? '未知'}${producerLinks ? ` | 会社：${producerLinks}` : ''}\n- 标签：${tagLinks}\n- 简介：${desc}`,
    )
  }

  const labelTarget =
    rawNames.length > 0 ? rawNames.join('、') : targetIds.join('、')
  return {
    label: `查询作品详情：${labelTarget}`,
    resultText:
      sections.length > 0
        ? sections.join('\n\n')
        : `未找到 ID 为 ${targetIds.join(', ')} 的站内作品详情。`,
    sources,
  }
}

async function runGetHotGames(args: Record<string, unknown>): Promise<{
  label: string
  resultText: string
  sources: ChatSourceItem[]
}> {
  const limit = Math.min(20, Math.max(1, Number(args.limit) || 10))
  const hot = await ViewsService.getHotGames({ r18: true })
  const top = hot.slice(0, limit)

  const sources: ChatSourceItem[] = top.map((g) => ({
    id: g.id,
    titles_obj: g.title ? [{ lang: 'zh-Hans', title: g.title }] : [],
    olang: 'ja',
    coverUrl: g.imageUrl,
    rating: null,
    releasedFirst: null,
    url: `/${g.id}`,
  }))

  const lines = top.map(
    (g, idx) =>
      `${idx + 1}. [${g.title ?? g.id}](/${g.id})（本周热度 ${g.total}）`,
  )

  return {
    label: '查询本周热门游戏榜',
    resultText:
      lines.length > 0
        ? `站内本周热门游戏榜（前 ${lines.length} 名）：\n${lines.join('\n')}`
        : '当前暂无热门游戏排行数据。',
    sources,
  }
}

async function runGetGameDownloads(
  args: Record<string, unknown>,
  indexName: string,
): Promise<{
  label: string
  resultText: string
  sources: ChatSourceItem[]
  downloads?: ChatDownloadWidget
}> {
  const rawIds = Array.isArray(args.ids)
    ? args.ids.map((x) => String(x ?? '').trim()).filter(Boolean)
    : []
  const rawNames = Array.isArray(args.names)
    ? args.names.map((x) => String(x ?? '').trim()).filter(Boolean)
    : []

  const ids = [...new Set(rawIds)].slice(0, 6)
  const names = [...new Set(rawNames)].slice(0, 6)
  const labelTargets = [...names, ...ids].slice(0, 3)
  const label =
    labelTargets.length > 0
      ? `获取下载文件：${labelTargets.join('、')}`
      : '获取游戏下载文件'

  if (ids.length === 0 && names.length === 0) {
    return {
      label,
      resultText: '请提供游戏 ID（如 v17、kg28）或游戏名称以查询下载文件。',
      sources: [],
    }
  }

  const index = MeiliClient.index(indexName)
  const retrieveFields = [
    'id',
    'titles_obj',
    'titles',
    'olang',
    'images',
    'rating',
    'released_first',
    'files',
    'files_hash',
  ]

  const [byIds, byNames] = await Promise.all([
    Promise.all(
      ids.map((id) =>
        index.getDocument(id, { fields: retrieveFields }).catch(() => null),
      ),
    ),
    Promise.all(
      names.map(async (name) => {
        const res = await index
          .search(normalizeSearchQuery(name), {
            limit: 2,
            attributesToRetrieve: retrieveFields,
          })
          .catch(() => ({ hits: [] as unknown[] }))
        return Array.isArray(res.hits) ? res.hits : []
      }),
    ),
  ])

  const docMap = new Map<string, Record<string, unknown>>()
  for (const doc of byIds) {
    if (!doc || typeof doc !== 'object') continue
    const rec = doc as Record<string, unknown>
    const id = rec.id == null ? '' : String(rec.id)
    if (id) docMap.set(id, rec)
  }
  for (const hits of byNames) {
    for (const raw of hits) {
      if (!raw || typeof raw !== 'object') continue
      const rec = raw as Record<string, unknown>
      const id = rec.id == null ? '' : String(rec.id)
      if (id && !docMap.has(id)) docMap.set(id, rec)
    }
  }

  if (docMap.size === 0) {
    return {
      label,
      resultText: '站内未找到匹配的游戏条目，暂时无法提供下载文件列表。',
      sources: [],
    }
  }

  const sources: ChatSourceItem[] = []
  const games: ChatDownloadGameGroup[] = []
  const lines: string[] = []

  const entries = [...docMap.entries()].slice(0, 6)
  const resolvedList = await Promise.all(
    entries.map(async ([id, doc]) => {
      const src = normalizeSourceItem(doc)
      const titlesObj = Array.isArray(doc.titles_obj)
        ? (doc.titles_obj as Array<{
            lang?: string | null
            title?: string | null
          }>)
        : []
      const olang = typeof doc.olang === 'string' ? doc.olang : null
      const title = pickPreferredTitle(titlesObj, olang, id)

      // 优先读取 Meilisearch 索引中已缓存的哈希文件列表；
      // 若该条目尚未完成含文件列表的索引重建，则实时回退拉取 Cloudreve 目录。
      let files = normalizeIndexedGameFiles(doc.files)
      const hasIndexedHash =
        typeof doc.files_hash === 'string' && doc.files_hash.trim().length > 0
      if (files.length === 0 && !hasIndexedHash) {
        const live = await collectCloudreveFilesForGameId(id).catch(() => null)
        if (live?.files.length) {
          files = live.files
        }
      }
      return { id, src, title, files }
    }),
  )

  for (const item of resolvedList) {
    if (item.src) sources.push(item.src)
    const url = item.src?.url ?? `/${item.id}`
    if (item.files.length > 0) {
      games.push({
        gameId: item.id,
        title: item.title,
        url,
        coverUrl: item.src?.coverUrl ?? null,
        files: item.files.slice(0, 50).map((f) => ({
          hash: f.hash,
          name: f.name,
          path: f.path,
          size: f.size,
          sizeText: f.sizeText,
          ...(f.relativePath && f.relativePath !== f.name
            ? { relativePath: f.relativePath }
            : {}),
        })),
      })
      const preview = item.files
        .slice(0, 12)
        .map((f) => `${f.name} (${f.sizeText})`)
        .join('；')
      const more =
        item.files.length > 12 ? ` 等共 ${item.files.length} 个文件` : ''
      lines.push(
        `- [${item.title}](${url})（共 ${item.files.length} 个可下载文件）：${preview}${more}`,
      )
    } else {
      lines.push(`- [${item.title}](${url})：网盘目录中暂未检测到可下载文件。`)
    }
  }

  const downloads: ChatDownloadWidget | undefined =
    games.length > 0
      ? {
          kind: 'game_downloads',
          title: '资源下载',
          games,
        }
      : undefined

  return {
    label,
    resultText:
      games.length > 0
        ? `已获取可下载文件列表（前端已自动渲染包含完整文件名、大小与「复制」「下载」按钮的可视化下载卡片。严禁在回复正文中再用 Markdown 表格或列表重复列出文件名与大小，只需简短引出并按需补充版本区别或安装提示，也不要编造直链）：\n${lines.join('\n')}`
        : `未获取到可下载文件：\n${lines.join('\n')}`,
    sources,
    downloads,
  }
}

/**
 * 并行执行大模型在同一轮发出的全部工具调用（每个工具内部的多关键词同样 Promise.all 并行），
 * 避免“每个工具调用都单独往返一次大模型”。
 */
export async function executeToolCallsParallel(
  calls: IncomingToolCall[],
  options: {
    indexName: string
    onStepStart?: (step: ChatToolStep) => void
  },
): Promise<ToolExecutionOutcome[]> {
  return await Promise.all(
    calls.map(async (call): Promise<ToolExecutionOutcome> => {
      const args = parseJsonArgs(call.arguments)
      const previewStep: ChatToolStep = {
        id: call.id,
        tool: call.name,
        label: previewLabelForTool(call.name, args),
      }
      options.onStepStart?.(previewStep)

      try {
        if (call.name === 'search_games') {
          const out = await runSearchGames(args, options.indexName)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: {
              id: call.id,
              tool: call.name,
              label: out.label,
              query: out.query,
            },
            resultText: out.resultText,
            sources: out.sources,
          }
        }
        if (call.name === 'get_tag_rankings') {
          const out = await runGetTagRankings(args)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: { id: call.id, tool: call.name, label: out.label },
            resultText: out.resultText,
            sources: [],
            tagRanking: out.tagRanking,
          }
        }
        if (call.name === 'get_producer_works') {
          const out = await runGetProducerWorks(args)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: {
              id: call.id,
              tool: call.name,
              label: out.label,
              query: out.query,
            },
            resultText: out.resultText,
            sources: out.sources,
          }
        }
        if (call.name === 'get_game_details') {
          const out = await runGetGameDetails(args, options.indexName)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: { id: call.id, tool: call.name, label: out.label },
            resultText: out.resultText,
            sources: out.sources,
          }
        }
        if (call.name === 'get_hot_games') {
          const out = await runGetHotGames(args)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: { id: call.id, tool: call.name, label: out.label },
            resultText: out.resultText,
            sources: out.sources,
          }
        }
        if (call.name === 'get_game_downloads') {
          const out = await runGetGameDownloads(args, options.indexName)
          return {
            toolCallId: call.id,
            toolName: call.name,
            step: { id: call.id, tool: call.name, label: out.label },
            resultText: out.resultText,
            sources: out.sources,
            downloads: out.downloads,
          }
        }
        return {
          toolCallId: call.id,
          toolName: call.name,
          step: previewStep,
          resultText: `未知工具：${call.name}`,
          sources: [],
        }
      } catch (error) {
        return {
          toolCallId: call.id,
          toolName: call.name,
          step: previewStep,
          resultText: `工具执行出错：${error instanceof Error ? error.message : String(error)}`,
          sources: [],
        }
      }
    }),
  )
}

function previewLabelForTool(
  name: string,
  args: Record<string, unknown>,
): string {
  if (name === 'search_games') {
    const qs = Array.isArray(args.queries)
      ? args.queries.map((q) => String(q ?? '').trim()).filter(Boolean)
      : []
    return qs.length > 0 ? `并行检索游戏：${qs.join(' / ')}` : '检索站内游戏'
  }
  if (name === 'get_tag_rankings') {
    const p =
      args.period === 'month' ? '月榜' : args.period === 'all' ? '总榜' : '周榜'
    return `查询热门标签（${p}）`
  }
  if (name === 'get_producer_works') {
    const qs = Array.isArray(args.queries)
      ? args.queries.map((q) => String(q ?? '').trim()).filter(Boolean)
      : []
    return qs.length > 0 ? `查询会社作品：${qs.join(' / ')}` : '查询会社作品'
  }
  if (name === 'get_game_details') {
    const targets = [
      ...(Array.isArray(args.names) ? args.names : []),
      ...(Array.isArray(args.ids) ? args.ids : []),
    ]
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
    return targets.length > 0
      ? `查询作品详情：${targets.join('、')}`
      : '查询作品详情'
  }
  if (name === 'get_hot_games') return '查询本周热门游戏榜'
  if (name === 'get_game_downloads') {
    const targets = [
      ...(Array.isArray(args.names) ? args.names : []),
      ...(Array.isArray(args.ids) ? args.ids : []),
    ]
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
    return targets.length > 0
      ? `获取下载文件：${targets.join('、')}`
      : '获取游戏下载文件'
  }
  return `执行 ${name}`
}
