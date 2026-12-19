import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatCompactCount,
  formatDate,
  formatDateTime,
  formatExactDateTime,
  formatPriceYuan,
} from '@/lib/format'

const calendar = vi.hoisted(() => ({ timeZone: 'Asia/Shanghai', read: vi.fn() }))
vi.mock('@/lib/business-calendar', () => ({
  getSystemTimeZone: () => {
    calendar.read()
    return calendar.timeZone
  },
}))

beforeEach(() => {
  calendar.timeZone = 'Asia/Shanghai'
  calendar.read.mockReset()
})

describe('shared admin timestamp formats', () => {
  it.each([
    new Date('2026-03-02T00:04:05.999Z'),
    '2026-03-02T00:04:05.999Z',
    '2026-03-02T08:04:05.999+08:00',
  ])('formats Date and string instants with zero-padded numeric fields: %s', (value) => {
    expect(formatDateTime(value)).toBe('2026-03-02 08:04')
    expect(formatExactDateTime(value)).toBe('2026-03-02 08:04:05')
    expect(formatDate(value)).toBe('2026-03-02')
    expect(calendar.read).toHaveBeenCalledTimes(3)
  })

  it('uses midnight 00 instead of 24 and follows the business date across year boundaries', () => {
    expect(formatDateTime('2026-12-31T16:00:00Z')).toBe('2027-01-01 00:00')
    expect(formatExactDateTime('2026-12-31T16:00:00Z')).toBe('2027-01-01 00:00:00')
    expect(formatDate('2026-12-31T16:00:00Z')).toBe('2027-01-01')
    expect(formatDateTime('2026-01-01T15:09:00Z')).toBe('2026-01-01 23:09')
  })

  it('reads the configured timezone each time and respects daylight saving time', () => {
    const value = '2026-07-02T02:04:05Z'
    expect(formatDateTime(value)).toBe('2026-07-02 10:04')
    calendar.timeZone = 'America/New_York'
    expect(formatDateTime(value)).toBe('2026-07-01 22:04')
    expect(formatExactDateTime(value)).toBe('2026-07-01 22:04:05')
    expect(formatDate(value)).toBe('2026-07-01')
    expect(formatExactDateTime('2026-01-02T02:04:05Z')).toBe('2026-01-01 21:04:05')
  })

  it.each([formatDateTime, formatExactDateTime, formatDate])(
    'returns a stable placeholder for missing or invalid dates: %s',
    (format) => {
      for (const value of [null, undefined, '', 'invalid', new Date(Number.NaN)]) {
        expect(format(value)).toBe('-')
      }
      expect(calendar.read).not.toHaveBeenCalled()
    },
  )

  it('formats the epoch as a valid instant and leaves the input unchanged', () => {
    const value = new Date(0)
    expect(formatExactDateTime(value)).toBe('1970-01-01 08:00:00')
    expect(value.getTime()).toBe(0)
  })
})

describe('shared admin price format', () => {
  it.each([
    [0, '0'],
    [1, '0.01'],
    [10, '0.1'],
    [100, '1'],
    [2990, '29.9'],
    [2999, '29.99'],
    [10000, '100'],
  ])('formats %s fen as %s yuan', (fen, expected) => {
    expect(formatPriceYuan(Number(fen))).toBe(expected)
  })
})

describe('compact badge counts', () => {
  it.each([
    [0, '0'],
    [99, '99'],
    [120, '120'],
    [999, '999'],
    [1000, '1k'],
    [1049, '1k'],
    [1234, '1.2k'],
    [1999, '1.9k'],
    [9999, '9.9k'],
    [10_000, '10k'],
    [12_500, '12k'],
    [123_456, '123k'],
  ])('formats %i as %s', (count, expected) => {
    expect(formatCompactCount(count)).toBe(expected)
  })
})
