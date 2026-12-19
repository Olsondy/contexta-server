import { describe, expect, it } from 'vitest'
import { businessDayBounds } from '@/lib/business-calendar'
import {
  defaultGoalMapping,
  defaultGoalPresets,
  goalTargetsSchema,
  intervalSeconds,
  submitGoalAnswersSchema,
} from '@/modules/learning-rewards/goal-plan-definition'

describe('goal plan boundary', () => {
  it('registers all 16 combinations and accepts all four initial target sets', () => {
    expect(defaultGoalMapping).toHaveLength(16)
    expect(
      defaultGoalMapping.map((id) => defaultGoalPresets.findIndex((p) => p.id === id) + 1),
    ).toEqual([1, 1, 2, 2, 1, 2, 2, 3, 1, 2, 3, 4, 2, 3, 4, 4])
    for (const { id: _id, name: _name, ...targets } of defaultGoalPresets)
      expect(goalTargetsSchema.safeParse(targets).success).toBe(true)
    expect(submitGoalAnswersSchema.safeParse({ schedule: 'E', intensity: 'A' }).success).toBe(false)
    expect(goalTargetsSchema.safeParse({ minutes: 0, questions: 1, words: 1 }).success).toBe(false)
  })
  it('unions repeated, contained, adjacent and out-of-order cross-device intervals', () => {
    const ranges: [number, number][] = [
      [1000, 5000],
      [3000, 7000],
      [1000, 5000],
      [2000, 3000],
      [7000, 9000],
    ]
    const intervals = ranges
      .reverse()
      .map(([a, b]) => ({ startedAt: new Date(a), endedAt: new Date(b) }))
    expect(intervalSeconds(intervals, new Date(0), new Date(10000))).toBe(8)
    expect(intervalSeconds(intervals, new Date(4000), new Date(8000))).toBe(4)
  })
  it('clips days using real DST boundaries rather than 24-hour arithmetic', () => {
    const bounds = businessDayBounds('2026-03-08', 'America/New_York')
    expect(+bounds.end - +bounds.start).toBe(23 * 3600_000)
    expect(
      intervalSeconds(
        [{ startedAt: new Date(+bounds.start - 1000), endedAt: new Date(+bounds.end + 1000) }],
        bounds.start,
        bounds.end,
      ),
    ).toBe(23 * 3600)
  })
})
