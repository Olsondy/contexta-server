import { Temporal } from '@js-temporal/polyfill'

const calendarRuntime = globalThis as typeof globalThis & { contextaBusinessTimeZone?: string }

export function validateTimeZone(value: string): string {
  if (!value || /^[+-]/u.test(value)) throw new RangeError('请使用有效的 IANA 时区')
  return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
}

/** Set once at process startup from the database's active business calendar. */
export function initializeRuntimeTimeZone(value: string): void {
  const zone = validateTimeZone(value)
  if (calendarRuntime.contextaBusinessTimeZone && calendarRuntime.contextaBusinessTimeZone !== zone)
    throw new Error('业务时区已变化，请重启服务')
  calendarRuntime.contextaBusinessTimeZone = zone
}

/** The browser consumes the server's runtime setting; it never chooses a business timezone. */
export function getSystemTimeZone(): string {
  if (typeof document !== 'undefined') {
    const value = document.documentElement.dataset.systemTimeZone
    if (!value) throw new Error('服务端未提供业务时区')
    return validateTimeZone(value)
  }
  if (!calendarRuntime.contextaBusinessTimeZone) throw new Error('业务时区尚未初始化')
  return calendarRuntime.contextaBusinessTimeZone
}

export function businessDate(value: Date, timeZone = getSystemTimeZone()): string {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString()
}

/** A real `YYYY-MM-DD` calendar date, so hand-edited URLs like `2026-02-31` are rejected. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' })
    return true
  } catch {
    return false
  }
}

export function addCalendarDays(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString()
}

export function sevenBusinessDates(now: Date, timeZone = getSystemTimeZone()): string[] {
  const today = businessDate(now, timeZone)
  return Array.from({ length: 7 }, (_, index) => addCalendarDays(today, index - 6))
}

export function businessDayBounds(date: string, timeZone = getSystemTimeZone()) {
  const day = Temporal.PlainDate.from(date)
  return {
    start: new Date(day.toZonedDateTime(timeZone).epochMilliseconds),
    end: new Date(day.add({ days: 1 }).toZonedDateTime(timeZone).epochMilliseconds),
  }
}

/** Reject ambiguous/nonexistent wall times; explicit offsets remain unambiguous instants. */
export function parseBusinessDateTime(value: string, timeZone = getSystemTimeZone()): Date {
  if (/(?:Z|[+-]\d{2}:\d{2})$/iu.test(value)) {
    return new Date(Temporal.Instant.from(value).epochMilliseconds)
  }
  return new Date(
    Temporal.PlainDateTime.from(value).toZonedDateTime(timeZone, { disambiguation: 'reject' })
      .epochMilliseconds,
  )
}

export function businessDateTimeInput(value: Date, timeZone = getSystemTimeZone()): string {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'second' })
}
