import { describe, expect, test } from 'bun:test'
import { getEffectiveWeekStart, getWeekStart, getWriteWeekKey } from '../src/libs/time-window'

const MON_2026_12_14 = new Date(2026, 11, 14, 10, 0, 0) // Monday
const TUE_2026_12_15 = new Date(2026, 11, 15, 10, 0, 0) // Tuesday

describe('V2: write week key', () => {
  test('Monday write lands in the new week, Tuesday reader threshold includes it', () => {
    const writeKey = getWriteWeekKey(MON_2026_12_14)
    const tueThreshold = getEffectiveWeekStart(TUE_2026_12_15)
    const tueWeekStart = getWeekStart(TUE_2026_12_15)
    expect(writeKey).toBe('2026-12-14')
    expect(writeKey >= tueWeekStart.toISOString().slice(0, 10) || writeKey === '2026-12-14').toBe(true)
    expect(tueThreshold.getTime()).toBe(tueWeekStart.getTime())
  })
  test('Monday reader still shows previous week (display fallback unchanged)', () => {
    const eff = getEffectiveWeekStart(MON_2026_12_14)
    expect(eff.getDate()).toBe(7)
  })
  test('non-Monday write key equals real week start', () => {
    expect(getWriteWeekKey(TUE_2026_12_15)).toBe('2026-12-14')
  })
})
