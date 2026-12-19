import { describe, expect, it } from 'vitest'
import {
  businessDate,
  businessDayBounds,
  parseBusinessDateTime,
  sevenBusinessDates,
} from '@/lib/business-calendar'
import { ianaTimeZoneSchema } from '@/modules/client-api/contracts/timezone'
import { parseProviderCallFilters } from '@/modules/content/generation/provider-call-filters'

describe('system business calendar', () => {
  it.each([
    ['UTC', '2026-03-08', 24],
    ['Asia/Shanghai', '2026-03-08', 24],
    ['America/New_York', '2026-03-08', 23],
    ['America/New_York', '2026-11-01', 25],
  ])('uses calendar boundaries in %s on %s', (zone, day, hours) => {
    const { start, end } = businessDayBounds(day, zone)
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(hours)
    expect(businessDate(start, zone)).toBe(day)
    expect(businessDate(new Date(end.getTime() - 1), zone)).toBe(day)
    expect(sevenBusinessDates(start, zone)).toHaveLength(7)
    expect(sevenBusinessDates(start, zone).at(-1)).toBe(day)
  })

  it('rejects gaps and repeated local times while accepting an explicit offset', () => {
    for (const value of ['2026-03-08T02:30', '2026-11-01T01:30']) {
      expect(() => parseBusinessDateTime(value, 'America/New_York')).toThrow()
      expect(parseProviderCallFilters({ from: value }, 'America/New_York').filter).toBeNull()
    }
    expect(
      parseBusinessDateTime('2026-11-01T01:30:00-04:00', 'America/New_York').toISOString(),
    ).toBe('2026-11-01T05:30:00.000Z')
  })

  it('returns seven calendar dates across month/year and DST boundaries', () => {
    expect(sevenBusinessDates(new Date('2027-01-02T04:00Z'), 'America/New_York')).toEqual([
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ])
    expect(businessDate(new Date('2026-03-08T01:00Z'), 'America/New_York')).toBe('2026-03-07')
  })

  it('accepts non-Shanghai Client timezones and rejects invalid/offset-only zones', () => {
    for (const zone of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
      expect(ianaTimeZoneSchema.parse(zone)).toBe(zone)
    }
    for (const zone of ['', 'invalid/zone', '+08:00']) {
      expect(ianaTimeZoneSchema.safeParse(zone).success).toBe(false)
    }
  })
})
