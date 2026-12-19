import { describe, expect, it } from 'vitest'
import {
  assertEntitlementTerms,
  type EntitlementPeriod,
  formatRedemptionCode,
  generateRedemptionCode,
  isPermanentlyOwned,
  nextEntitlementPeriod,
  normalizeRedemptionCode,
  wordAccessLevel,
  wordbookAccess,
} from '@/modules/wordbook-entitlements/domain'

const now = new Date('2026-12-01T00:00:00Z')
const day = 24 * 60 * 60_000
const at = (days: number) => new Date(now.getTime() + days * day)

function period(overrides: Partial<EntitlementPeriod> = {}): EntitlementPeriod {
  return {
    scope: { type: 'allPaid' },
    startsAt: at(-1),
    expiresAt: at(30),
    revokedAt: null,
    ...overrides,
  }
}

describe('redemption codes', () => {
  it('generates twelve unambiguous characters and accepts what learners type', () => {
    const code = generateRedemptionCode()
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/)
    expect(normalizeRedemptionCode(` ${formatRedemptionCode(code).toLowerCase()} `)).toBe(code)
    expect(normalizeRedemptionCode('ABCD-EFGH-IJK0')).toBeNull()
    expect(normalizeRedemptionCode('ABCDEFGH')).toBeNull()
  })
})

describe('entitlement periods', () => {
  it('extends a limited scope after its furthest expiry and starts other scopes now', () => {
    const periods = [
      period({ expiresAt: at(30) }),
      period({ startsAt: at(30), expiresAt: at(120) }),
    ]
    expect(nextEntitlementPeriod(periods, { type: 'allPaid' }, 90, now)).toEqual({
      startsAt: at(120),
      expiresAt: at(210),
    })
    expect(nextEntitlementPeriod(periods, { type: 'wordbook', wordbookId: 'b1' }, 90, now)).toEqual(
      {
        startsAt: now,
        expiresAt: at(90),
      },
    )
    expect(
      nextEntitlementPeriod(
        [period({ revokedAt: at(-1), expiresAt: at(60) })],
        { type: 'allPaid' },
        10,
        now,
      ),
    ).toEqual({ startsAt: now, expiresAt: at(10) })
  })

  it('treats a permanent all-paid entitlement as owning every scope', () => {
    const permanent = [period({ expiresAt: null })]
    expect(isPermanentlyOwned(permanent, { type: 'wordbook', wordbookId: 'b1' }, now)).toBe(true)
    const book = [period({ scope: { type: 'wordbook', wordbookId: 'b1' }, expiresAt: null })]
    expect(isPermanentlyOwned(book, { type: 'wordbook', wordbookId: 'b1' }, now)).toBe(true)
    expect(isPermanentlyOwned(book, { type: 'allPaid' }, now)).toBe(false)
  })
})

describe('wordbook access', () => {
  it('opens free wordbooks and limits paid ones to trial words without an active entitlement', () => {
    expect(wordbookAccess('free', 'b1', [], now)).toEqual({ learnable: 'all', expiresAt: null })
    expect(wordbookAccess('paid', 'b1', [], now)).toEqual({ learnable: 'trial', expiresAt: null })
    expect(wordbookAccess('paid', 'b1', [period({ startsAt: at(1) })], now).learnable).toBe('trial')
    expect(
      wordbookAccess(
        'paid',
        'b1',
        [period(), period({ startsAt: at(30), expiresAt: at(120) })],
        now,
      ),
    ).toEqual({ learnable: 'all', expiresAt: at(120) })
    expect(wordAccessLevel('paid', 10, 10)).toBe('trial')
    expect(wordAccessLevel('paid', 11, 10)).toBe('paid')
    expect(wordAccessLevel('free', 500, 10)).toBe('free')
  })
})

describe('entitlement terms', () => {
  it('allows a permanent wordbook and quarterly or yearly membership only', () => {
    const wordbook = { type: 'wordbook', wordbookId: 'book' } as const
    const allPaid = { type: 'allPaid' } as const
    expect(() => assertEntitlementTerms({ scope: wordbook, durationDays: null })).not.toThrow()
    expect(() => assertEntitlementTerms({ scope: allPaid, durationDays: 90 })).not.toThrow()
    expect(() => assertEntitlementTerms({ scope: allPaid, durationDays: 365 })).not.toThrow()
    for (const terms of [
      { scope: wordbook, durationDays: 30 },
      { scope: allPaid, durationDays: null },
      { scope: allPaid, durationDays: 7 },
    ])
      expect(() => assertEntitlementTerms(terms)).toThrow('只能发放')
  })
})
