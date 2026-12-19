#!/usr/bin/env bun
/**
 * 热榜周窗口回退回归测试。
 *
 * 换周初期本周窗口没有数据时，热榜读取应回退到最近一个有数据的周窗口；
 * 本周有数据时保持原有结果不动；所有周都为空时返回空数组且不抛错。
 * 这里用注入的假查询覆盖三种控制流（不依赖真实数据库）。
 */
import { describe, expect, test } from 'bun:test'
import { queryWithWeekFallback } from '../src/modules/views/window-fallback'

type Row = { id: string; total: number }

function makeHarness(weeks: Record<string, Row[]>) {
  const calls: Array<{ weekKey: string; mode: 'current' | 'fallback' }> = []
  const options = {
    currentWeekKey: '2026-12-14',
    runQuery: async (weekKey: string, mode: 'current' | 'fallback') => {
      calls.push({ weekKey, mode })
      return weeks[weekKey] ?? []
    },
    findLatestWindow: async () => {
      const keys = Object.keys(weeks)
        .filter((k) => k <= '2026-12-14' && (weeks[k]?.length ?? 0) > 0)
        .sort()
      return keys.length > 0 ? keys[keys.length - 1] : null
    },
  }
  return { calls, options }
}

describe('queryWithWeekFallback', () => {
  test('本周有数据：直接返回本周结果，不再查询回退窗口', async () => {
    const thisWeek: Row[] = [
      { id: 'v1', total: 100 },
      { id: 'v2', total: 50 },
    ]
    const lastWeek: Row[] = [{ id: 'v3', total: 999 }]
    const { calls, options } = makeHarness({
      '2026-12-14': thisWeek,
      '2026-12-07': lastWeek,
    })

    const result = await queryWithWeekFallback(options)

    expect(result).toEqual(thisWeek)
    expect(calls).toEqual([{ weekKey: '2026-12-14', mode: 'current' }])
  })

  test('本周为空但上周有数据：回退到上周窗口重新查询', async () => {
    const lastWeek: Row[] = [
      { id: 'v3', total: 80 },
      { id: 'v4', total: 20 },
    ]
    const { calls, options } = makeHarness({
      '2026-12-14': [],
      '2026-12-07': lastWeek,
    })

    const result = await queryWithWeekFallback(options)

    expect(result).toEqual(lastWeek)
    expect(calls).toEqual([
      { weekKey: '2026-12-14', mode: 'current' },
      { weekKey: '2026-12-07', mode: 'fallback' },
    ])
  })

  test('所有周都为空：返回空数组且不抛错', async () => {
    const { calls, options } = makeHarness({})

    const result = await queryWithWeekFallback(options)

    expect(result).toEqual([])
    expect(calls).toEqual([{ weekKey: '2026-12-14', mode: 'current' }])
  })
})
