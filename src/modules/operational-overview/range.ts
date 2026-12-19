import { z } from 'zod'
import {
  addCalendarDays,
  businessDate,
  businessDayBounds,
  getSystemTimeZone,
} from '@/lib/business-calendar'
import type { BookUsageFilter, DateRange } from './contracts'

export function overviewRange(
  input: { from?: string; to?: string; period?: string },
  now = new Date(),
  timeZone = getSystemTimeZone(),
): DateRange {
  const today = businessDate(now, timeZone)
  const to = input.to || today
  const from =
    input.from ||
    addCalendarDays(to, input.period === 'today' ? 0 : input.period === '30d' ? -29 : -6)
  if (!z.iso.date().safeParse(from).success || !z.iso.date().safeParse(to).success)
    throw new Error('请选择有效的起止日期')
  if (from > to) throw new Error('开始日期不能晚于结束日期')
  if (to > today) throw new Error('结束日期不能晚于今天')
  if (addCalendarDays(from, 89) < to) throw new Error('一次最多查看 90 天')
  return {
    from,
    to,
    timeZone,
    start: businessDayBounds(from, timeZone).start,
    end: new Date(Math.min(businessDayBounds(to, timeZone).end.getTime(), now.getTime())),
  }
}

export function bookUsageFilter(input: Record<string, string | undefined>): BookUsageFilter {
  return {
    query: (input.bookQuery || '').trim().slice(0, 100),
    sort: input.bookSort === 'name' ? 'name' : 'people',
    page: Math.min(100_000, Math.max(1, Number.parseInt(input.bookPage || '1', 10) || 1)),
  }
}
