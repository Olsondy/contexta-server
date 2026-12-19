import { z } from 'zod'
import {
  businessDateTimeInput,
  getSystemTimeZone,
  parseBusinessDateTime,
} from '@/lib/business-calendar'
import { providerCallFilterSchema } from '@/modules/content/generation/governance-contracts'

const dateTime = z.iso.datetime({ local: true, offset: true, error: '请输入有效的日期和时间' })
const localDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/u
const filterKeys = [
  'from',
  'to',
  'provider',
  'model',
  'sourceType',
  'turnId',
  'operation',
  'status',
] as const

/** Wall times use the same server timezone as the displayed records. */
export function parseProviderCallFilters(
  raw: Record<string, string | string[] | undefined>,
  timeZone = getSystemTimeZone(),
) {
  const input: Record<string, unknown> = { page: 1, pageSize: 25 }
  const fieldErrors: Record<string, string> = {}
  const page = Number(raw.page)
  if (Number.isSafeInteger(page) && page > 0) input.page = page
  for (const key of filterKeys) {
    const value = typeof raw[key] === 'string' ? raw[key].trim() : ''
    if (!value) continue
    if (key === 'from' || key === 'to') {
      if (!dateTime.safeParse(value).success) {
        fieldErrors[key] = '请输入有效的日期和时间'
        continue
      }
      try {
        input[key] = parseBusinessDateTime(value, timeZone).toISOString()
      } catch {
        fieldErrors[key] =
          '该当地时间不存在或重复，请输入带时区偏移的时间，如 2026-11-01T01:30:00-04:00'
      }
    } else {
      input[key] = value
    }
  }
  const checked = providerCallFilterSchema.safeParse(input)
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      const field = String(issue.path[0] ?? '')
      fieldErrors[field] ??=
        field === 'status'
          ? '请选择有效的调用状态'
          : field === 'sourceType'
            ? '请选择有效的业务来源'
            : issue.message
    }
  }
  return {
    filter: checked.success && !Object.keys(fieldErrors).length ? checked.data : null,
    fieldErrors,
  }
}

export function providerCallDateTimeInput(value: string | null, timeZone = getSystemTimeZone()) {
  if (!value || localDateTime.test(value)) return value ?? undefined
  if (!dateTime.safeParse(value).success) return value
  return businessDateTimeInput(new Date(value), timeZone)
}
