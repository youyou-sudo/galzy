import { sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { users } from '../../db/schema/auth'
import { chatUsage } from '../../db/schema/chat'

/**
 * Chat 用量统计（docs/chat-page-spec.md §13.1.3、§13.1.5）。
 *
 * 只读 galrc_chat_usage，不做任何读缓存；日界一律按 Asia/Shanghai，
 * 分桶日期在 SQL 用 `to_char(... AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`
 * 生成（固定字符串，不依赖连接 DateStyle）。
 */

export const CHAT_STATS_TIMEZONE = 'Asia/Shanghai'
const MAX_RANGE_DAYS = 366
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export type UsageAggregate = {
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export type ChatUsageModelAggregate = UsageAggregate & { model: string }

export type ChatUsageSeriesBucket = UsageAggregate & {
  date: string
  models?: ChatUsageModelAggregate[]
}

export type ChatUsageSeriesResult = {
  range: { from: string; to: string; timezone: string }
  totals: UsageAggregate
  buckets: ChatUsageSeriesBucket[]
  models?: ChatUsageModelAggregate[]
}

export type ChatUsageSort =
  | 'totalTokens'
  | 'promptTokens'
  | 'completionTokens'
  | 'requests'
  | 'lastUsedAt'

export type ChatUsageOrder = 'desc' | 'asc'

export type ChatUsageUserItem = UsageAggregate & {
  userId: string | null
  name: string
  email: string | null
  lastUsedAt: string
}

export type ChatUsageUsersResult = {
  range: { from: string; to: string; timezone: string }
  sort: ChatUsageSort
  order: ChatUsageOrder
  items: ChatUsageUserItem[]
  total: number
}

export type ChatUsageSeriesQuery = {
  from?: string
  to?: string
  splitBy?: string
}

export type ChatUsageUsersQuery = {
  from?: string
  to?: string
  sort?: string
  order?: string
  search?: string
  limit?: string | number
  offset?: string | number
}

/** 参数不合法（映射为 400 bad_request）。 */
export class ChatStatsValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChatStatsValidationError'
  }
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return 0
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return new Date(0).toISOString()
}

/** 严格校验 YYYY-MM-DD（含日期真实存在，拒绝 2026-02-30 这类）。 */
export function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

/** YYYY-MM-DD 加减天数（纯 UTC 日期运算，不经过本机时区）。 */
export function addDays(dateString: string, delta: number): string {
  const [year, month, day] = dateString.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + delta))
  return date.toISOString().slice(0, 10)
}

export function diffDays(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  const fromMs = Date.UTC(fy, fm - 1, fd)
  const toMs = Date.UTC(ty, tm - 1, td)
  return Math.round((toMs - fromMs) / 86_400_000)
}

/** Asia/Shanghai 的今天（由 DB 取，不读服务器本地时区）。 */
async function getTodayShanghai(): Promise<string> {
  const rows = (await db.execute(sql`
    SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS today
  `)) as unknown as Array<{ today?: unknown }>
  const value = rows[0]?.today
  if (typeof value !== 'string' || !isValidDateString(value)) {
    throw new Error('无法确定 Asia/Shanghai 当天日期')
  }
  return value
}

type ResolvedRange = { from: string; to: string }

/**
 * 解析 from/to：不传时 to = Asia/Shanghai 今天、from = to - 6 天（最近 7 天）。
 * 格式非法、from > to、跨度 > 366 天都抛 ChatStatsValidationError。
 */
export async function resolveRange(
  rawFrom: string | undefined,
  rawTo: string | undefined,
): Promise<ResolvedRange> {
  const fromInput = rawFrom?.trim() ?? ''
  const toInput = rawTo?.trim() ?? ''
  if (fromInput !== '' && !isValidDateString(fromInput)) {
    throw new ChatStatsValidationError('from 格式不合法，应为 YYYY-MM-DD')
  }
  if (toInput !== '' && !isValidDateString(toInput)) {
    throw new ChatStatsValidationError('to 格式不合法，应为 YYYY-MM-DD')
  }
  let to = toInput
  let from = fromInput
  if (to === '' || from === '') {
    const today = await getTodayShanghai()
    if (to === '') to = today
    if (from === '') from = addDays(to, -6)
  }
  if (from > to) {
    throw new ChatStatsValidationError('from 不能晚于 to')
  }
  const span = diffDays(from, to) + 1
  if (span > MAX_RANGE_DAYS) {
    throw new ChatStatsValidationError(`时间跨度不能超过 ${MAX_RANGE_DAYS} 天`)
  }
  return { from, to }
}

/** 范围过滤（左闭右开，换算为 UTC 时间戳，走 createdAt 索引）。 */
function rangeCondition(from: string, to: string) {
  return sql`${chatUsage.createdAt} >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Shanghai'
    AND ${chatUsage.createdAt} < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`
}

function aggregateOf(row: Record<string, unknown>): UsageAggregate {
  return {
    requests: toNumber(row.requests),
    promptTokens: toNumber(row.prompt_tokens),
    completionTokens: toNumber(row.completion_tokens),
    totalTokens: toNumber(row.total_tokens),
  }
}

function modelAggregateOf(
  row: Record<string, unknown>,
): ChatUsageModelAggregate {
  return {
    model: typeof row.model === 'string' ? row.model : '',
    ...aggregateOf(row),
  }
}

export async function getUsageSeries(
  query: ChatUsageSeriesQuery,
): Promise<ChatUsageSeriesResult> {
  const { from, to } = await resolveRange(query.from, query.to)
  const splitBy = (query.splitBy ?? '').trim() || 'none'
  if (splitBy !== 'none' && splitBy !== 'model') {
    throw new ChatStatsValidationError('splitBy 只能是 none 或 model')
  }
  const splitByModel = splitBy === 'model'

  const dailyRows = (await db.execute(sql`
    SELECT to_char(${chatUsage.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS date,
           COUNT(*)::int AS requests,
           COALESCE(SUM(${chatUsage.promptTokens}), 0) AS prompt_tokens,
           COALESCE(SUM(${chatUsage.completionTokens}), 0) AS completion_tokens,
           COALESCE(SUM(${chatUsage.totalTokens}), 0) AS total_tokens
    FROM ${chatUsage}
    WHERE ${rangeCondition(from, to)}
    GROUP BY 1
    ORDER BY 1
  `)) as unknown as Array<Record<string, unknown>>

  const dailyByDate = new Map<string, UsageAggregate>()
  for (const row of dailyRows) {
    const date = typeof row.date === 'string' ? row.date : ''
    if (date) dailyByDate.set(date, aggregateOf(row))
  }

  let models: ChatUsageModelAggregate[] | undefined
  const modelsByDate = new Map<string, ChatUsageModelAggregate[]>()
  if (splitByModel) {
    const modelRows = (await db.execute(sql`
      SELECT ${chatUsage.model} AS model,
             COUNT(*)::int AS requests,
             COALESCE(SUM(${chatUsage.promptTokens}), 0) AS prompt_tokens,
             COALESCE(SUM(${chatUsage.completionTokens}), 0) AS completion_tokens,
             COALESCE(SUM(${chatUsage.totalTokens}), 0) AS total_tokens
      FROM ${chatUsage}
      WHERE ${rangeCondition(from, to)}
      GROUP BY ${chatUsage.model}
      ORDER BY total_tokens DESC, model ASC
    `)) as unknown as Array<Record<string, unknown>>
    models = modelRows.map(modelAggregateOf)

    const perDayRows = (await db.execute(sql`
      SELECT to_char(${chatUsage.createdAt} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS date,
             ${chatUsage.model} AS model,
             COUNT(*)::int AS requests,
             COALESCE(SUM(${chatUsage.promptTokens}), 0) AS prompt_tokens,
             COALESCE(SUM(${chatUsage.completionTokens}), 0) AS completion_tokens,
             COALESCE(SUM(${chatUsage.totalTokens}), 0) AS total_tokens
      FROM ${chatUsage}
      WHERE ${rangeCondition(from, to)}
      GROUP BY 1, 2
      ORDER BY 1, total_tokens DESC, model ASC
    `)) as unknown as Array<Record<string, unknown>>
    for (const row of perDayRows) {
      const date = typeof row.date === 'string' ? row.date : ''
      if (!date) continue
      const list = modelsByDate.get(date) ?? []
      list.push(modelAggregateOf(row))
      modelsByDate.set(date, list)
    }
  }

  // 无请求日期补 0；逐日之和即区间总计（口径同源，不另做一次容易漂移的查询）。
  const buckets: ChatUsageSeriesBucket[] = []
  const totals: UsageAggregate = {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  }
  const dayCount = diffDays(from, to) + 1
  for (let index = 0; index < dayCount; index++) {
    const date = addDays(from, index)
    const aggregate = dailyByDate.get(date) ?? {
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }
    const bucket: ChatUsageSeriesBucket = { date, ...aggregate }
    if (splitByModel) bucket.models = modelsByDate.get(date) ?? []
    totals.requests += aggregate.requests
    totals.promptTokens += aggregate.promptTokens
    totals.completionTokens += aggregate.completionTokens
    totals.totalTokens += aggregate.totalTokens
    buckets.push(bucket)
  }

  const result: ChatUsageSeriesResult = {
    range: { from, to, timezone: CHAT_STATS_TIMEZONE },
    totals,
    buckets,
  }
  if (splitByModel) result.models = models ?? []
  return result
}

const SORT_COLUMNS: Record<ChatUsageSort, string> = {
  totalTokens: 'total_tokens',
  promptTokens: 'prompt_tokens',
  completionTokens: 'completion_tokens',
  requests: 'requests',
  lastUsedAt: 'last_used_at',
}

const SORT_KEYS = Object.keys(SORT_COLUMNS) as ChatUsageSort[]

function parseIntegerParam(
  raw: string | number | undefined,
  name: string,
  fallback: number,
): number {
  if (raw === undefined || raw === '') return fallback
  const text = String(raw).trim()
  if (!/^-?\d+$/.test(text)) {
    throw new ChatStatsValidationError(`${name} 必须为整数`)
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value)) {
    throw new ChatStatsValidationError(`${name} 超出范围`)
  }
  return value
}

/** 转义 LIKE 通配符，保证用户输入按字面匹配。 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

export async function getUsageUsers(
  query: ChatUsageUsersQuery,
): Promise<ChatUsageUsersResult> {
  const { from, to } = await resolveRange(query.from, query.to)

  const sort = ((query.sort ?? '').trim() || 'totalTokens') as ChatUsageSort
  if (!SORT_KEYS.includes(sort)) {
    throw new ChatStatsValidationError(`sort 只能是 ${SORT_KEYS.join(' / ')}`)
  }
  const order = ((query.order ?? '').trim() || 'desc') as ChatUsageOrder
  if (order !== 'desc' && order !== 'asc') {
    throw new ChatStatsValidationError('order 只能是 desc 或 asc')
  }
  const limit = parseIntegerParam(query.limit, 'limit', 20)
  if (limit < 1 || limit > 100) {
    throw new ChatStatsValidationError('limit 必须在 1–100 之间')
  }
  const offset = parseIntegerParam(query.offset, 'offset', 0)
  if (offset < 0) {
    throw new ChatStatsValidationError('offset 不能为负数')
  }
  const search = (query.search ?? '').trim()

  const searchPattern = `%${escapeLike(search)}%`
  const searchFilter =
    search !== ''
      ? sql`AND g.uid IS NOT NULL AND u.id IS NOT NULL AND (
          u.name ILIKE ${searchPattern} ESCAPE '\\'
          OR u.email ILIKE ${searchPattern} ESCAPE '\\'
        )`
      : sql``

  const baseCte = sql`
    grouped AS (
      SELECT ${chatUsage.userId} AS uid,
             COUNT(*)::int AS requests,
             COALESCE(SUM(${chatUsage.promptTokens}), 0) AS prompt_tokens,
             COALESCE(SUM(${chatUsage.completionTokens}), 0) AS completion_tokens,
             COALESCE(SUM(${chatUsage.totalTokens}), 0) AS total_tokens,
             MAX(${chatUsage.createdAt}) AS last_used_at
      FROM ${chatUsage}
      WHERE ${rangeCondition(from, to)}
      GROUP BY ${chatUsage.userId}
    ),
    ranked AS (
      SELECT g.uid,
             CASE WHEN g.uid IS NULL THEN '游客/已删除' ELSE u.name END AS name,
             u.email,
             g.requests,
             g.prompt_tokens,
             g.completion_tokens,
             g.total_tokens,
             g.last_used_at
      FROM grouped g
      LEFT JOIN ${users} u ON u.id = g.uid
      WHERE TRUE ${searchFilter}
    )
  `

  const sortColumn = sql.raw(SORT_COLUMNS[sort])
  const direction = sql.raw(order === 'asc' ? 'ASC' : 'DESC')

  const [itemRows, countRows] = await Promise.all([
    db.execute(sql`
      WITH ${baseCte}
      SELECT uid,
             name,
             email,
             requests,
             prompt_tokens,
             completion_tokens,
             total_tokens,
             last_used_at
      FROM ranked
      ORDER BY ${sortColumn} ${direction}, uid ASC NULLS LAST
      LIMIT ${limit} OFFSET ${offset}
    `) as unknown as Promise<Array<Record<string, unknown>>>,
    db.execute(sql`
      WITH ${baseCte}
      SELECT COUNT(*)::int AS total FROM ranked
    `) as unknown as Promise<Array<Record<string, unknown>>>,
  ])

  const items: ChatUsageUserItem[] = itemRows.map((row) => ({
    userId: typeof row.uid === 'string' ? row.uid : null,
    name: typeof row.name === 'string' ? row.name : '',
    email: typeof row.email === 'string' ? row.email : null,
    ...aggregateOf(row),
    lastUsedAt: toIsoString(row.last_used_at),
  }))

  return {
    range: { from, to, timezone: CHAT_STATS_TIMEZONE },
    sort,
    order,
    items,
    total: toNumber(countRows[0]?.total),
  }
}
