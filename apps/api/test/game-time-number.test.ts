import { describe, expect, test } from 'bun:test'
import { PgDialect } from 'drizzle-orm/pg-core'
import { buildGameTimeNumberSql } from '../src/modules/games/service'

const dialect = new PgDialect()

describe('buildGameTimeNumberSql', () => {
  test('week 模式仅生成截至上一周的序列，不展示进行中的本周', () => {
    // 2026-12-21（周一，第 52 周）与 2026-12-27（周日，第 52 周）的本周起点均为 2026-12-21
    for (const now of [
      new Date(2026, 11, 21, 16, 33, 58),
      new Date(2026, 11, 27, 23, 59, 59),
    ]) {
      const query = dialect.sqlToQuery(
        buildGameTimeNumberSql({ id: 'v17', time: 'week', now }),
      )

      // 序列起止均锚定在 currentWeekStart 之前：[-6 week, -1 week]
      expect(query.sql).toContain("::timestamp - interval '6 week'")
      expect(query.sql).toContain("::timestamp - interval '1 week'")
      expect(query.sql).not.toContain("date_trunc('week', CURRENT_DATE)")

      // 参数包含 mode='week'、本周一 '2026-12-21' 与目标 id 'v17'
      expect(query.params).toContain('week')
      expect(query.params).toContain('2026-12-21')
      expect(query.params).toContain('v17')

      // grand 总下载量仍按全量周窗口求和（不截断本周）
      expect(query.sql).toMatch(
        /grand AS \(\s*--[^\n]*\s*SELECT COALESCE\(SUM\(d\.total\), 0\)::int AS total\s*FROM galrc_stat_windows d\s*WHERE d\.kind = 'game_download' AND d\.target_id = \$\d+\s*\)/,
      )
    }
  })

  test('month / quarter 模式保持原有本年序列口径', () => {
    const monthQuery = dialect.sqlToQuery(
      buildGameTimeNumberSql({
        id: 'v17',
        time: 'month',
        now: new Date(2026, 11, 21, 10, 0, 0),
      }),
    )
    expect(monthQuery.params[0]).toBe('month')
    expect(monthQuery.sql).toContain(
      "date_trunc('year', CURRENT_DATE::timestamp) + interval '11 month'",
    )
  })
})
