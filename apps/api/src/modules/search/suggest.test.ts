import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { setRedisClient } from '@api/libs'
import {
  getHotSearchKeywords,
  normalizeHotKeyword,
  pickPreferredGameTitle,
  pickPreferredTagName,
  querySearchSuggestions,
  recordHotSearchQuery,
  resetLocalHotSearchForTest,
} from './suggest'

function createMockRedis() {
  const kv = new Map<string, string>()
  const zsets = new Map<string, Map<string, number>>()

  return {
    kv,
    zsets,
    async get(key: string) {
      return kv.get(key) ?? null
    },
    async set(key: string, value: string) {
      kv.set(key, value)
      return 'OK'
    },
    async setex(key: string, _ttl: number, value: string) {
      kv.set(key, value)
      return 'OK'
    },
    async send(cmd: string, args: string[]) {
      const upper = cmd.toUpperCase()
      if (upper === 'ZINCRBY') {
        const [key, incStr, member] = args
        let zset = zsets.get(key)
        if (!zset) {
          zset = new Map<string, number>()
          zsets.set(key, zset)
        }
        const next = (zset.get(member) ?? 0) + Number(incStr)
        zset.set(member, next)
        return String(next)
      }
      if (upper === 'ZREVRANGE') {
        const [key, startStr, stopStr] = args
        const zset = zsets.get(key)
        if (!zset) return []
        const start = Number(startStr)
        const stop = Number(stopStr)
        const sorted = [...zset.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([m]) => m)
        return sorted.slice(start, stop + 1)
      }
      if (upper === 'EXPIRE') {
        return 1
      }
      return null
    },
  }
}

describe('搜索关键词预测与热搜统计', () => {
  let mockRedis: ReturnType<typeof createMockRedis>

  beforeEach(() => {
    resetLocalHotSearchForTest()
    mockRedis = createMockRedis()
    setRedisClient(mockRedis as never)
  })

  afterEach(() => {
    setRedisClient(null)
  })

  it('normalizeHotKeyword 规范化空白并过滤无效输入', () => {
    expect(normalizeHotKeyword('  千恋   万花  ')).toBe('千恋 万花')
    expect(normalizeHotKeyword('   ')).toBeNull()
    expect(normalizeHotKeyword('!!!...')).toBeNull()
    expect(normalizeHotKeyword('https://example.com/v1')).toBeNull()
    expect(normalizeHotKeyword('a'.repeat(41))).toBeNull()
  })

  it('pickPreferredGameTitle 优先中文标题并附带原名副标题', () => {
    const picked = pickPreferredGameTitle(
      [
        { lang: 'ja', title: '千恋＊万花' },
        { lang: 'zh-Hans', title: '千恋万花' },
      ],
      'ja',
    )
    expect(picked).toEqual({ title: '千恋万花', subtitle: '千恋＊万花' })

    const same = pickPreferredGameTitle(
      [{ lang: 'ja', title: 'CLANNAD' }],
      'ja',
    )
    expect(same).toEqual({ title: 'CLANNAD', subtitle: undefined })
  })

  it('pickPreferredTagName 优先中文名 zh_name，缺失或空白时回退英文名 name', () => {
    expect(
      pickPreferredTagName({
        id: 'g1',
        name: 'Tentacle Sex',
        zh_name: ' 触手 ',
      }),
    ).toBe('触手')
    expect(
      pickPreferredTagName({
        id: 'g2',
        name: ' Tentacle Sex ',
        zh_name: '   ',
      }),
    ).toBe('Tentacle Sex')
    expect(
      pickPreferredTagName({
        id: 'g3',
        name: 'Tentacle Sex',
      }),
    ).toBe('Tentacle Sex')
    expect(
      pickPreferredTagName({
        id: 'g4',
        name: '   ',
        zh_name: '',
      }),
    ).toBe('')
  })

  it('recordHotSearchQuery 按搜索频次降序排列热搜词', async () => {
    await recordHotSearchQuery('柚子社')
    await recordHotSearchQuery('千恋万花')
    await recordHotSearchQuery('千恋万花')
    await recordHotSearchQuery('千恋万花')
    await recordHotSearchQuery('柚子社')
    await recordHotSearchQuery('魔女的夜宴')

    const top = await getHotSearchKeywords(5)
    expect(top).toEqual(['千恋万花', '柚子社', '魔女的夜宴'])
  })

  it('空查询仅返回真实统计的热搜词，不预填充任何默认游戏数据', async () => {
    const emptyRes = await querySearchSuggestions({
      q: '',
      r18: false,
      limit: 6,
    })
    expect(emptyRes).toEqual({
      q: '',
      hotKeywords: [],
      games: [],
      tags: [],
      producers: [],
    })

    // 清除空缓存后写入一条真实热搜词
    mockRedis.kv.clear()
    await recordHotSearchQuery('千恋万花')
    const res = await querySearchSuggestions({ q: '', r18: false, limit: 6 })

    expect(res.q).toBe('')
    expect(res.hotKeywords).toEqual(['千恋万花'])
    expect(res.games).toEqual([])
    expect(res.tags).toEqual([])
    expect(res.producers).toEqual([])
  })

  it('有输入词时通过 Meilisearch multiSearch 返回游戏/标签/社团与匹配热搜，并写入 Redis 缓存', async () => {
    await recordHotSearchQuery('千恋万花汉化')
    await recordHotSearchQuery('千恋')
    await recordHotSearchQuery('命运石之门')

    let multiSearchCalls = 0
    let capturedQueries: unknown[] = []
    const deps = {
      multiSearch: (async (req: { queries: unknown[] }) => {
        multiSearchCalls += 1
        capturedQueries = req.queries
        return {
          results: [
            {
              indexUid: 'galzy_games',
              hits: [
                {
                  id: 'v19073',
                  olang: 'ja',
                  titles_obj: [
                    { lang: 'zh-Hans', title: '千恋万花' },
                    { lang: 'ja', title: '千恋＊万花' },
                  ],
                },
              ],
            },
            {
              indexUid: 'galrc_Tag',
              hits: [{ id: 'g1', name: 'Romance', zh_name: '纯爱' }],
            },
            {
              indexUid: 'galrc_Producer',
              hits: [{ id: 'p98', name: 'Yuzusoft', original: 'ゆずソフト' }],
            },
          ],
        }
      }) as never,
    }

    const res = await querySearchSuggestions(
      { q: '千恋', r18: false, limit: 8 },
      deps,
    )

    expect(capturedQueries).toHaveLength(3)
    expect((capturedQueries[0] as { filter?: string }).filter).toBe(
      'NOT (images.c_sexual_avg >= 1)',
    )
    expect(
      (capturedQueries[1] as { attributesToRetrieve?: string[] })
        .attributesToRetrieve,
    ).toEqual(['id', 'name', 'zh_name'])
    expect(res.q).toBe('千恋')
    expect(res.hotKeywords).toEqual(['千恋万花汉化'])
    expect(res.games).toEqual([
      { id: 'v19073', title: '千恋万花', subtitle: '千恋＊万花' },
    ])
    expect(res.tags).toEqual([{ id: 'g1', name: '纯爱' }])
    expect(res.producers).toEqual([{ id: 'p98', name: 'ゆずソフト' }])

    // 第二次同词查询命中 Redis 缓存，不重复请求 Meilisearch
    const cachedRes = await querySearchSuggestions(
      { q: '千恋', r18: false, limit: 8 },
      deps,
    )
    expect(cachedRes).toEqual(res)
    expect(multiSearchCalls).toBe(1)
  })
})
