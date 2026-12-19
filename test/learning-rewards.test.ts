import { describe, expect, it } from 'vitest'
import { businessDate } from '@/lib/business-calendar'
import { summarizePracticeDates } from '@/modules/learning-rewards/repository'

describe('learning reward calendar', () => {
  it('changes the daily question date at Shanghai midnight', () => {
    expect(businessDate(new Date('2026-09-12T15:59:59.999Z'))).toBe('2026-09-12')
    expect(businessDate(new Date('2026-09-12T16:00:00.000Z'))).toBe('2026-09-13')
  })

  it('keeps yesterday’s streak until today ends and retains the longest historical run', () => {
    const dates = ['2026-09-08', '2026-09-09', '2026-09-12']
    expect(summarizePracticeDates(dates, new Date('2026-09-12T15:59:59.999Z'))).toEqual({
      currentStreak: 1,
      longestStreak: 2,
      totalDays: 3,
      lastCompletedDate: '2026-09-12',
    })
    expect(summarizePracticeDates(dates, new Date('2026-09-12T16:00:00.000Z')).currentStreak).toBe(
      1,
    )
    expect(summarizePracticeDates(dates, new Date('2026-09-13T16:00:00.000Z')).currentStreak).toBe(
      0,
    )
  })
})
