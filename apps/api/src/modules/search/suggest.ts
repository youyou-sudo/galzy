import { createHash } from 'node:crypto'
import {
  getKv,
  getWeekKey,
  isRedisEnabled,
  MeiliClient,
  normalizeSearchQuery,
  setKv,
  zincrbyKv,
  zrevrangeKv,
} from '@api/libs'

export interface SuggestGameItem {
  id: string
  title: string
  subtitle?: string
}

export interface SuggestTagItem {
  id: string
  name: string
}

export interface SuggestProducerItem {
  id: string
  name: string
}

export interface SuggestResponse {
  q: string
  hotKeywords: string[]
  games: SuggestGameItem[]
  tags: SuggestTagItem[]
  producers: SuggestProducerItem[]
}

const HOT_SEARCH_TTL_SECONDS = 21 * 24 * 60 * 60 // 21 天滚动窗口
const SUGGEST_CACHE_TTL_SECONDS = 45
const MAX_LOCAL_HOT_ENTRIES = 200

const localHotSearchCounts = new Map<string, number>()

export function normalizeHotKeyword(raw?: string | null): string | null {
  if (!raw) return null
  const normalized = raw.trim().replace(/\s+/g, ' ')
  if (normalized.length < 1 || normalized.length > 40) return null
  if (/^https?:\/\//i.test(normalized)) return null
  // 跳过纯符号/标点，避免污染热搜榜
  if (!/[\p{L}\p{N}]/u.test(normalized)) return null
  return normalized
}

export function getHotSearchRedisKey(weekKey = getWeekKey()): string {
  return `search:hot:${weekKey}`
}

export function buildSuggestCacheKey(
  q: string,
  r18: boolean | undefined,
  limit: number,
): string {
  const mode = r18 === false ? 'safe' : 'all'
  const hash = createHash('sha1').update(q.toLowerCase()).digest('hex')
  return `search:suggest:v1:${mode}:${limit}:${hash}`
}

export function pickPreferredGameTitle(
  titlesObj: unknown,
  olang?: string | null,
): { title: string; subtitle?: string } {
  if (!Array.isArray(titlesObj) || titlesObj.length === 0) {
    return { title: '' }
  }
  const entries = titlesObj.filter(
    (
      item,
    ): item is {
      lang?: string | null
      title?: string | null
      latin?: string | null
    } => Boolean(item && typeof item === 'object'),
  )
  const findByLang = (lang: string) =>
    entries.find((e) => e.lang === lang && e.title?.trim())?.title?.trim()

  const zh = findByLang('zh-Hans') || findByLang('zh-Hant') || findByLang('zh')
  const orig =
    (olang ? findByLang(olang) : undefined) ||
    findByLang('ja') ||
    findByLang('en')
  const fallback =
    entries.find((e) => e.title?.trim())?.title?.trim() ||
    entries.find((e) => e.latin?.trim())?.latin?.trim() ||
    ''

  const title = zh || orig || fallback
  const subtitle =
    zh && orig && orig.toLowerCase() !== zh.toLowerCase() ? orig : undefined

  return { title, subtitle }
}

export async function recordHotSearchQuery(
  rawQ?: string | null,
): Promise<void> {
  const keyword = normalizeHotKeyword(rawQ)
  if (!keyword) return

  if (!isRedisEnabled) {
    const next = (localHotSearchCounts.get(keyword) ?? 0) + 1
    localHotSearchCounts.set(keyword, next)
    if (localHotSearchCounts.size > MAX_LOCAL_HOT_ENTRIES) {
      let minKey: string | null = null
      let minVal = Number.POSITIVE_INFINITY
      for (const [k, v] of localHotSearchCounts) {
        if (v < minVal) {
          minVal = v
          minKey = k
        }
      }
      if (minKey) localHotSearchCounts.delete(minKey)
    }
    return
  }

  await zincrbyKv(getHotSearchRedisKey(), 1, keyword, HOT_SEARCH_TTL_SECONDS)
}

export async function getHotSearchKeywords(limit = 8): Promise<string[]> {
  if (limit <= 0) return []
  if (!isRedisEnabled) {
    return [...localHotSearchCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([k]) => k)
  }
  return zrevrangeKv(getHotSearchRedisKey(), 0, limit - 1)
}

export function resetLocalHotSearchForTest(): void {
  localHotSearchCounts.clear()
}

export function mapGameHitToSuggestItem(
  hit: Record<string, unknown>,
): SuggestGameItem | null {
  const id = typeof hit.id === 'string' ? hit.id : ''
  if (!id) return null
  const olang = typeof hit.olang === 'string' ? hit.olang : null
  const { title, subtitle } = pickPreferredGameTitle(hit.titles_obj, olang)
  if (!title) return null
  return subtitle ? { id, title, subtitle } : { id, title }
}

export interface SuggestDependencies {
  fetchHotGames: (
    limit: number,
    r18?: boolean,
  ) => Promise<Array<Record<string, unknown>>>
  multiSearch?: typeof MeiliClient.multiSearch
}

export async function querySearchSuggestions(
  params: { q?: string; r18?: boolean; limit?: number },
  deps: SuggestDependencies,
): Promise<SuggestResponse> {
  const safeQ = normalizeSearchQuery(params.q)
  const limit = Math.min(Math.max(params.limit ?? 8, 1), 15)
  const cacheKey = buildSuggestCacheKey(safeQ, params.r18, limit)

  const cached = await getKv(cacheKey)
  if (cached) {
    try {
      return JSON.parse(cached) as SuggestResponse
    } catch {
      // ignore corrupted cache
    }
  }

  // 空输入：返回全站热搜关键词 + 大家最常看/最热游戏排行
  if (!safeQ) {
    const [hotKeywords, hotGameHits] = await Promise.all([
      getHotSearchKeywords(8).catch(() => [] as string[]),
      deps.fetchHotGames(limit, params.r18).catch(() => []),
    ])
    const games = hotGameHits
      .map(mapGameHitToSuggestItem)
      .filter((item): item is SuggestGameItem => item !== null)
    const response: SuggestResponse = {
      q: '',
      hotKeywords,
      games,
      tags: [],
      producers: [],
    }
    void setKv(
      cacheKey,
      JSON.stringify(response),
      SUGGEST_CACHE_TTL_SECONDS,
    ).catch(() => {})
    return response
  }

  const gameIndex = process.env.MEILISEARCH_INDEXNAME || 'galzy_games'
  const tagIndex = process.env.MEILISEARCH_TAG_INDEXNAME || 'galrc_Tag'
  const producerIndex =
    process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer'

  const runMultiSearch =
    deps.multiSearch ?? MeiliClient.multiSearch.bind(MeiliClient)

  const [allHotKeywords, multiRes] = await Promise.all([
    getHotSearchKeywords(30).catch(() => [] as string[]),
    runMultiSearch({
      queries: [
        {
          indexUid: gameIndex,
          q: safeQ,
          limit,
          attributesToRetrieve: ['id', 'olang', 'titles_obj'],
          filter:
            params.r18 === false ? 'NOT (images.c_sexual_avg >= 1)' : undefined,
        },
        {
          indexUid: tagIndex,
          q: safeQ,
          limit: 3,
          attributesToRetrieve: ['id', 'name', 'zhname'],
        },
        {
          indexUid: producerIndex,
          q: safeQ,
          limit: 3,
          attributesToRetrieve: ['id', 'name', 'original'],
        },
      ],
    }),
  ])

  const lowerQ = safeQ.toLowerCase()
  const matchedHot = allHotKeywords
    .filter((kw) => {
      const lower = kw.toLowerCase()
      return lower !== lowerQ && lower.includes(lowerQ)
    })
    .slice(0, 3)

  const [gameResult, tagResult, producerResult] = multiRes.results

  const games = ((gameResult?.hits ?? []) as Array<Record<string, unknown>>)
    .map(mapGameHitToSuggestItem)
    .filter((item): item is SuggestGameItem => item !== null)

  const tags: SuggestTagItem[] = (
    (tagResult?.hits ?? []) as Array<Record<string, unknown>>
  )
    .map((hit) => {
      const id = typeof hit.id === 'string' ? hit.id : ''
      const zhname = typeof hit.zhname === 'string' ? hit.zhname.trim() : ''
      const name = typeof hit.name === 'string' ? hit.name.trim() : ''
      const label = zhname || name
      return id && label ? { id, name: label } : null
    })
    .filter((item): item is SuggestTagItem => item !== null)

  const producers: SuggestProducerItem[] = (
    (producerResult?.hits ?? []) as Array<Record<string, unknown>>
  )
    .map((hit) => {
      const id = typeof hit.id === 'string' ? hit.id : ''
      const original =
        typeof hit.original === 'string' ? hit.original.trim() : ''
      const name = typeof hit.name === 'string' ? hit.name.trim() : ''
      const label = original || name
      return id && label ? { id, name: label } : null
    })
    .filter((item): item is SuggestProducerItem => item !== null)

  const response: SuggestResponse = {
    q: safeQ,
    hotKeywords: matchedHot,
    games,
    tags,
    producers,
  }

  void setKv(
    cacheKey,
    JSON.stringify(response),
    SUGGEST_CACHE_TTL_SECONDS,
  ).catch(() => {})

  return response
}
