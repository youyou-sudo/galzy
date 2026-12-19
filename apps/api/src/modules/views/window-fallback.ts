/**
 * 热榜周窗口回退：当前周窗口没有数据时，回退到最近一个有数据的周窗口。
 *
 * 换周初期（周二 00:00 切到新周后、第一批访问写入前）当周窗口为空，
 * 直接按当前周查询会让首页「本周热门 / 热门标签」整块消失。
 * 这里把「先查当前周、空则找最近有数据的窗口再查一次」抽成纯控制流，
 * 依赖由调用方注入，便于单测覆盖三种情况。
 */
export type WeekFallbackOptions<T> = {
  /** 当前周窗口起点（YYYY-MM-DD） */
  currentWeekKey: string
  /** 按窗口查榜单；mode 区分当前周查询（沿用原有 >= 口径）与回退窗口查询（精确窗口） */
  runQuery: (weekKey: string, mode: 'current' | 'fallback') => Promise<T[]>
  /** SQL 一次求出严格早于当前周、最近一个有数据的窗口起点；没有则 null */
  findLatestWindow: () => Promise<string | null>
}

export async function queryWithWeekFallback<T>({
  currentWeekKey,
  runQuery,
  findLatestWindow,
}: WeekFallbackOptions<T>): Promise<T[]> {
  const current = await runQuery(currentWeekKey, 'current')
  if (current.length > 0) return current

  const fallbackKey = await findLatestWindow()
  if (!fallbackKey) return []

  return await runQuery(fallbackKey, 'fallback')
}
