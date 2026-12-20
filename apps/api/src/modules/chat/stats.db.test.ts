import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

/**
 * galrc_chat_usage 后台统计查询的集成测试（无 DATABASE_URL 自动跳过）。
 * 覆盖：Asia/Shanghai 自然日分桶、空日补 0、逐日之和 = 总计、splitBy=model、
 * 用户排行分组（含游客/已删除合并行）、全部排序口径、昵称/邮箱搜索、分页、
 * 列之和与区间总计勾稽、参数校验。
 */
const hasDb = !!process.env.DATABASE_URL
const dtest = hasDb ? test : test.skip

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const userA = `test-chat-stats-a-${runId}`
const userB = `test-chat-stats-b-${runId}`
const tempUser = `test-chat-stats-c-${runId}`
const nameA = `统计测试甲-${runId}`
const emailA = `chat-stats-a-${runId}@test.local`
const nameB = `统计测试乙-${runId}`
const emailB = `chat-stats-b-${runId}@test.local`
const MODEL_PREFIX = `stats-db-test-${runId}`
const modelFor = (name: string) => `${MODEL_PREFIX}-${name}`

let db: any
let sqlMod: any
let users: any
let chatUsage: any
let stats: typeof import('./stats')

beforeAll(async () => {
  if (!hasDb) return
  db = (await import('../../db/client')).db
  sqlMod = (await import('drizzle-orm')).sql
  users = (await import('../../db/schema/auth')).users
  chatUsage = (await import('../../db/schema/chat')).chatUsage
  stats = await import('./stats')
  await db.insert(users).values([
    { id: userA, name: nameA, email: emailA },
    { id: userB, name: nameB, email: emailB },
    {
      id: tempUser,
      name: `待删用户-${runId}`,
      email: `chat-stats-c-${runId}@test.local`,
    },
  ])
})

afterAll(async () => {
  if (!hasDb || !db) return
  try {
    await db
      .delete(chatUsage)
      .where(sqlMod`${chatUsage.model} LIKE ${`${MODEL_PREFIX}%`}`)
    await db
      .delete(users)
      .where(sqlMod`${users.id} IN (${userA}, ${userB}, ${tempUser})`)
  } catch {
    /* 清理失败不影响断言 */
  }
})

const DATE_FROM = '2020-01-01'
const DATE_TO = '2020-01-03'
const MODEL_A = modelFor('alpha')
const MODEL_B = modelFor('beta')

async function seed() {
  const base = { model: MODEL_A, finishReason: 'stop' }
  // 2020-01-01T16:30:00Z = Asia/Shanghai 2020-01-02 00:30 → 归入 2020-01-02
  await db.insert(chatUsage).values([
    {
      ...base,
      userId: userA,
      model: MODEL_A,
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      createdAt: new Date('2020-01-01T16:30:00Z'),
    },
    {
      ...base,
      userId: userA,
      model: MODEL_B,
      promptTokens: 20,
      completionTokens: 10,
      totalTokens: 30,
      createdAt: new Date('2020-01-01T10:00:00Z'),
    },
    {
      ...base,
      userId: userB,
      model: MODEL_A,
      promptTokens: 5,
      completionTokens: 2,
      totalTokens: 7,
      createdAt: new Date('2020-01-01T03:00:00Z'),
    },
    {
      ...base,
      userId: userB,
      model: MODEL_A,
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      finishReason: 'error',
      createdAt: new Date('2020-01-01T04:00:00Z'),
    },
    {
      ...base,
      userId: null,
      guestKeyHash: `guest-${runId}`,
      model: MODEL_A,
      promptTokens: 3,
      completionTokens: 1,
      totalTokens: 4,
      createdAt: new Date('2020-01-01T05:00:00Z'),
    },
    {
      ...base,
      userId: tempUser,
      model: MODEL_A,
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      createdAt: new Date('2020-01-01T06:00:00Z'),
    },
  ])
  // 删除用户 → ON DELETE SET NULL 保留用量行，归入「游客/已删除」
  await db.delete(users).where(sqlMod`${users.id} = ${tempUser}`)
}

function sumOf(rows: Array<Record<string, any>>, key: string): number {
  return rows.reduce((total, row) => total + Number(row[key] ?? 0), 0)
}

async function fetchAllUsers(
  query: Record<string, unknown>,
): Promise<{ items: any[]; total: number }> {
  const items: any[] = []
  let offset = 0
  let total = 0
  const limit = 100
  for (;;) {
    const page = await stats.getUsageUsers({ ...query, limit, offset } as any)
    total = page.total
    items.push(...page.items)
    offset += limit
    if (items.length >= total || page.items.length === 0) break
  }
  return { items, total }
}

describe('Chat 用量统计（真实 PostgreSQL）', () => {
  dtest('series：Asia/Shanghai 分桶、空日补 0、逐日之和等于总计', async () => {
    await seed()
    const result = await stats.getUsageSeries({
      from: DATE_FROM,
      to: DATE_TO,
      splitBy: 'none',
    })
    expect(result.range).toEqual({
      from: DATE_FROM,
      to: DATE_TO,
      timezone: 'Asia/Shanghai',
    })
    expect(result.buckets.map((bucket) => bucket.date)).toEqual([
      '2020-01-01',
      '2020-01-02',
      '2020-01-03',
    ])
    for (const bucket of result.buckets) {
      expect(bucket.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    expect(result.buckets[0]).toMatchObject({
      date: '2020-01-01',
      requests: 5,
      promptTokens: 29,
      completionTokens: 14,
      totalTokens: 43,
    })
    // 16:30Z 的提问落入 Asia/Shanghai 次日（2020-01-02）
    expect(result.buckets[1]).toMatchObject({
      date: '2020-01-02',
      requests: 1,
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    })
    // 无数据日补 0
    expect(result.buckets[2]).toEqual({
      date: '2020-01-03',
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    })
    expect('models' in result).toBe(false)

    const sums = {
      requests: sumOf(result.buckets, 'requests'),
      promptTokens: sumOf(result.buckets, 'promptTokens'),
      completionTokens: sumOf(result.buckets, 'completionTokens'),
      totalTokens: sumOf(result.buckets, 'totalTokens'),
    }
    expect(result.totals).toEqual(sums)
    expect(result.totals).toEqual({
      requests: 6,
      promptTokens: 39,
      completionTokens: 19,
      totalTokens: 58,
    })
  })

  dtest('series：splitBy=model 返回顶层与逐日按模型拆分', async () => {
    const result = await stats.getUsageSeries({
      from: DATE_FROM,
      to: DATE_TO,
      splitBy: 'model',
    })
    expect(result.models).toBeDefined()
    const modelA = result.models?.find((item) => item.model === MODEL_A)
    const modelB = result.models?.find((item) => item.model === MODEL_B)
    expect(modelA).toMatchObject({
      requests: 5,
      promptTokens: 19,
      completionTokens: 9,
      totalTokens: 28,
    })
    expect(modelB).toMatchObject({
      requests: 1,
      promptTokens: 20,
      completionTokens: 10,
      totalTokens: 30,
    })
    const day20 = result.buckets[0]
    expect(day20?.models?.map((item) => item.model).sort()).toEqual(
      [MODEL_A, MODEL_B].sort(),
    )
    const day20A = day20?.models?.find((item) => item.model === MODEL_A)
    expect(day20A).toMatchObject({ requests: 4, totalTokens: 13 })
    expect(result.buckets[1]?.models).toHaveLength(1)
    expect(result.buckets[1]?.models?.[0]).toMatchObject({
      model: MODEL_A,
      requests: 1,
      totalTokens: 15,
    })
    expect(result.buckets[2]?.models).toEqual([])
    // 模型汇总之和等于总计
    expect({
      requests: sumOf(result.models ?? [], 'requests'),
      promptTokens: sumOf(result.models ?? [], 'promptTokens'),
      completionTokens: sumOf(result.models ?? [], 'completionTokens'),
      totalTokens: sumOf(result.models ?? [], 'totalTokens'),
    }).toEqual(result.totals)
  })

  dtest(
    'users：游客与已删用户合并为一行，各列之和与 series 总计勾稽',
    async () => {
      const series = await stats.getUsageSeries({
        from: DATE_FROM,
        to: DATE_TO,
      })
      const { items, total } = await fetchAllUsers({
        from: DATE_FROM,
        to: DATE_TO,
      })
      expect(total).toBe(items.length)

      const itemA = items.find((item) => item.userId === userA)
      expect(itemA).toMatchObject({
        name: nameA,
        email: emailA,
        requests: 2,
        promptTokens: 30,
        completionTokens: 15,
        totalTokens: 45,
        lastUsedAt: '2020-01-01T16:30:00.000Z',
      })
      const itemB = items.find((item) => item.userId === userB)
      expect(itemB).toMatchObject({
        name: nameB,
        email: emailB,
        requests: 2,
        promptTokens: 5,
        completionTokens: 2,
        totalTokens: 7,
        lastUsedAt: '2020-01-01T04:00:00.000Z',
      })

      const guestRows = items.filter((item) => item.userId === null)
      expect(guestRows).toHaveLength(1)
      expect(guestRows[0]).toMatchObject({
        name: '游客/已删除',
        email: null,
      })
      // 游客行 + 已删除用户行合并，不丢数据
      expect(guestRows[0]).toMatchObject({
        requests: 2,
        promptTokens: 4,
        completionTokens: 2,
        totalTokens: 6,
        lastUsedAt: '2020-01-01T06:00:00.000Z',
      })

      // 用户排行各列之和与同范围时间段总计一致
      expect({
        requests: sumOf(items, 'requests'),
        promptTokens: sumOf(items, 'promptTokens'),
        completionTokens: sumOf(items, 'completionTokens'),
        totalTokens: sumOf(items, 'totalTokens'),
      }).toEqual(series.totals)
    },
  )

  dtest('users：默认 totalTokens 降序，全部排序字段升降序生效', async () => {
    const defaultResult = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
    })
    expect(defaultResult.sort).toBe('totalTokens')
    expect(defaultResult.order).toBe('desc')
    const totals = defaultResult.items.map((item) => item.totalTokens)
    expect(totals).toEqual([...totals].sort((a, b) => b - a))

    for (const sort of [
      'totalTokens',
      'promptTokens',
      'completionTokens',
      'requests',
      'lastUsedAt',
    ] as const) {
      for (const order of ['asc', 'desc'] as const) {
        const { items } = await fetchAllUsers({
          from: DATE_FROM,
          to: DATE_TO,
          sort,
          order,
        })
        const values = items.map((item) =>
          sort === 'lastUsedAt'
            ? new Date(item.lastUsedAt).getTime()
            : Number(item[sort]),
        )
        const sorted = [...values].sort((a, b) =>
          order === 'asc' ? a - b : b - a,
        )
        expect(values).toEqual(sorted)
      }
    }
  })

  dtest('users：搜索命中昵称或邮箱，带搜索词时不含游客/已删除行', async () => {
    const byEmail = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      search: emailA.slice(0, emailA.indexOf('@')),
    })
    expect(byEmail.items.map((item) => item.userId)).toEqual([userA])
    expect(byEmail.total).toBe(1)

    const byName = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      search: nameA,
    })
    expect(byName.items.map((item) => item.userId)).toEqual([userA])

    const guestSearch = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      search: '游客/已删除',
    })
    expect(guestSearch.total).toBe(0)
    expect(guestSearch.items).toEqual([])
  })

  dtest('users：分页（limit/offset）与 total 一致', async () => {
    const all = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      limit: 100,
    })
    expect(all.total).toBeGreaterThanOrEqual(3)
    const first = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      limit: 1,
      offset: 0,
    })
    const second = await stats.getUsageUsers({
      from: DATE_FROM,
      to: DATE_TO,
      limit: 1,
      offset: 1,
    })
    expect(first.items).toHaveLength(1)
    expect(second.items).toHaveLength(1)
    expect(first.total).toBe(all.total)
    expect(second.total).toBe(all.total)
    expect(first.items[0]?.userId).not.toBe(second.items[0]?.userId)
  })

  dtest(
    '参数校验：非法日期、from>to、超过 366 天、非法排序/分页都拒绝',
    async () => {
      const invalidSeries = [
        { from: '2026-2-1', to: '2026-02-02' },
        { from: '2026-02-30', to: '2026-03-01' },
        { from: '2026-12-21', to: '2026-12-20' },
        { from: '2024-01-01', to: '2025-01-02' },
        { from: DATE_FROM, to: DATE_TO, splitBy: 'day' },
      ]
      for (const query of invalidSeries) {
        await expect(stats.getUsageSeries(query as any)).rejects.toBeInstanceOf(
          stats.ChatStatsValidationError,
        )
      }
      const invalidUsers = [
        { from: DATE_FROM, to: DATE_TO, sort: 'name' },
        { from: DATE_FROM, to: DATE_TO, order: 'sideways' },
        { from: DATE_FROM, to: DATE_TO, limit: '0' },
        { from: DATE_FROM, to: DATE_TO, limit: '101' },
        { from: DATE_FROM, to: DATE_TO, limit: 'abc' },
        { from: DATE_FROM, to: DATE_TO, offset: '-1' },
      ]
      for (const query of invalidUsers) {
        await expect(stats.getUsageUsers(query as any)).rejects.toBeInstanceOf(
          stats.ChatStatsValidationError,
        )
      }
    },
  )

  dtest('默认范围：不传 from/to 时为最近 7 天（Asia/Shanghai）', async () => {
    const result = await stats.getUsageSeries({})
    expect(result.buckets).toHaveLength(7)
    expect(result.range.timezone).toBe('Asia/Shanghai')
    const fromMs = Date.parse(`${result.range.from}T00:00:00Z`)
    const toMs = Date.parse(`${result.range.to}T00:00:00Z`)
    expect(Math.round((toMs - fromMs) / 86_400_000)).toBe(6)
    expect(result.totals).toEqual({
      requests: sumOf(result.buckets, 'requests'),
      promptTokens: sumOf(result.buckets, 'promptTokens'),
      completionTokens: sumOf(result.buckets, 'completionTokens'),
      totalTokens: sumOf(result.buckets, 'totalTokens'),
    })
  })
})
