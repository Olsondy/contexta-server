import { describe, expect, it } from 'vitest'
import { providerCallFilterSchema } from '@/modules/content/generation/governance-contracts'
import {
  parseProviderCallFilters,
  providerCallDateTimeInput,
} from '@/modules/content/generation/provider-call-filters'

describe('provider call admin filters', () => {
  it('interprets the server-provided timezone independently of the browser or process default', () => {
    const timezone = process.env.TZ
    try {
      for (const zone of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
        process.env.TZ = zone
        const { filter, fieldErrors } = parseProviderCallFilters(
          {
            from: '2026-10-06T12:00',
            to: '2026-10-06T13:00',
            status: 'cancelled',
            page: '2',
          },
          'Asia/Shanghai',
        )
        expect(fieldErrors).toEqual({})
        expect(filter?.from?.toISOString()).toBe('2026-10-06T04:00:00.000Z')
        expect(filter?.to?.toISOString()).toBe('2026-10-06T05:00:00.000Z')
        expect(filter).toMatchObject({ status: 'cancelled', page: 2, pageSize: 25 })
      }
    } finally {
      if (timezone === undefined) delete process.env.TZ
      else process.env.TZ = timezone
    }
  })

  it('keeps explicit offsets and converts them back to the displayed input timezone', () => {
    const { filter } = parseProviderCallFilters({ from: '2026-10-06T12:00:00Z' })
    expect(filter?.from?.toISOString()).toBe('2026-10-06T12:00:00.000Z')
    expect(providerCallDateTimeInput('2026-10-06T12:00:00Z')).toBe('2026-10-06T20:00:00')
    expect(providerCallDateTimeInput('2026-10-06T12:00:00+08:00')).toBe('2026-10-06T12:00:00')
    expect(providerCallDateTimeInput('2026-10-06T12:00')).toBe('2026-10-06T12:00')
  })

  it.each(['not-a-date', '2026-02-30T12:00', '2026-13-01T12:00', '2026-10-06T25:00'])(
    'rejects invalid date input %s instead of broadening the query',
    (from) => {
      const result = parseProviderCallFilters({ from, provider: 'example' })
      expect(result.filter).toBeNull()
      expect(result.fieldErrors.from).toBe('请输入有效的日期和时间')
    },
  )

  it('rejects reversed ranges both at the admin boundary and in the service contract', () => {
    const input = { from: '2026-10-06T13:00', to: '2026-10-06T12:00' }
    expect(parseProviderCallFilters(input)).toMatchObject({
      filter: null,
      fieldErrors: { from: '开始时间不能晚于结束时间' },
    })
    expect(providerCallFilterSchema.safeParse(input).success).toBe(false)
  })

  it('reports every invalid field without sending a partial query', () => {
    const result = parseProviderCallFilters({
      provider: 'x'.repeat(81),
      model: 'x'.repeat(161),
      status: 'invalid',
    })
    expect(result.filter).toBeNull()
    expect(Object.keys(result.fieldErrors).sort()).toEqual(['model', 'provider', 'status'])
  })

  it.each(['NaN', '-1', '1.5', 'Infinity'])('resets invalid page %s', (page) => {
    expect(parseProviderCallFilters({ page, provider: '  模型服务  ' }).filter).toMatchObject({
      page: 1,
      provider: '模型服务',
    })
  })
})
