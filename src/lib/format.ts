import { getSystemTimeZone } from '@/lib/business-calendar'

type Timestamp = Date | string | null | undefined

/** Format the server business timezone; missing or invalid values have no timestamp. */
function formatTimestamp(date: Timestamp, precision: 'date' | 'minute' | 'second'): string {
  if (!date) return '-'
  const value = typeof date === 'string' ? new Date(date) : date
  if (Number.isNaN(value.getTime())) return '-'
  const parts = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(precision === 'date' ? {} : ({ hour: '2-digit', minute: '2-digit' } as const)),
    ...(precision === 'second' ? ({ second: '2-digit' } as const) : {}),
    hourCycle: 'h23',
    timeZone: getSystemTimeZone(),
  }).formatToParts(value)
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const day = `${map.year?.padStart(4, '0')}-${map.month}-${map.day}`
  if (precision === 'date') return day
  const time = `${day} ${map.hour}:${map.minute}`
  return precision === 'second' ? `${time}:${map.second}` : time
}

/** Business timestamps, displayed to the minute in ordinary tables. */
export function formatDateTime(date: Timestamp): string {
  return formatTimestamp(date, 'minute')
}

/** Calendar dates without a time-of-day meaning. */
export function formatDate(date: Timestamp): string {
  return formatTimestamp(date, 'date')
}

/** Execution and diagnostic timestamps, displayed to the second. */
export function formatExactDateTime(date: Timestamp): string {
  return formatTimestamp(date, 'second')
}

/** Yuan from integer fen, without redundant trailing decimal zeroes. */
export function formatPriceYuan(fen: number): string {
  return (fen / 100).toFixed(2).replace(/\.?0+$/, '')
}

/**
 * Counts for narrow badges: exact below 1000, then thousands with a `k` suffix.
 * Rounds down so a badge never claims more than there is: 1000 → 1k, 1250 → 1.2k, 12500 → 12k.
 */
export function formatCompactCount(count: number): string {
  if (count < 1000) return String(count)
  if (count < 10_000) return `${Math.floor(count / 100) / 10}k`
  return `${Math.floor(count / 1000)}k`
}
