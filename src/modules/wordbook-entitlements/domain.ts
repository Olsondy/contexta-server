import { randomInt } from 'node:crypto'

export type WordbookAccessTier = 'free' | 'paid'
export type EntitlementScope = { type: 'wordbook'; wordbookId: string } | { type: 'allPaid' }
export type EntitlementSource = 'grant' | 'redemption' | 'purchase'
export type RedemptionCodePurpose = 'gift' | 'partner' | 'campaign'

export type WordbookEntitlementErrorCode =
  | 'WORDBOOK_ACCESS_REQUIRED'
  | 'REDEMPTION_CODE_INVALID'
  | 'REDEMPTION_CODE_EXPIRED'
  | 'ENTITLEMENT_ALREADY_OWNED'
  | 'RATE_LIMITED'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'FORBIDDEN'

export class WordbookEntitlementError extends Error {
  constructor(
    message: string,
    readonly code: WordbookEntitlementErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'WordbookEntitlementError'
  }
}

/**
 * Phase one hands out three kinds only (ADR 0104 §3–4): a single wordbook forever, or a quarterly or
 * yearly membership covering every paid wordbook. Both memberships carry the same access.
 */
export const membershipDays = { quarterly: 90, yearly: 365 } as const
export type MembershipKind = keyof typeof membershipDays

export type EntitlementTerms = { scope: EntitlementScope; durationDays: number | null }

export function assertEntitlementTerms({ scope, durationDays }: EntitlementTerms): void {
  const allowed =
    scope.type === 'wordbook'
      ? durationDays === null
      : durationDays === membershipDays.quarterly || durationDays === membershipDays.yearly
  if (!allowed)
    throw new WordbookEntitlementError('只能发放单本永久、季度会员或年度会员', 'INVALID_INPUT')
}

export function membershipLabel(durationDays: number | null): string {
  if (durationDays === membershipDays.yearly) return '年度会员'
  if (durationDays === membershipDays.quarterly) return '季度会员'
  return '会员'
}

/** Uppercase letters and digits without the look-alikes 0, O, 1 and I. */
export const redemptionCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const redemptionCodeLength = 12
const redemptionCodePattern = /^[A-HJ-NP-Z2-9]{12}$/

export function generateRedemptionCode(random: (max: number) => number = randomInt): string {
  return Array.from(
    { length: redemptionCodeLength },
    () => redemptionCodeAlphabet[random(redemptionCodeAlphabet.length)],
  ).join('')
}

/** Accepts what a learner types: any case, spaces or hyphens between groups. */
export function normalizeRedemptionCode(raw: string): string | null {
  const code = raw.replace(/[\s-]/g, '').toUpperCase()
  return redemptionCodePattern.test(code) ? code : null
}

/** Shows a code in three groups of four for reading aloud or copying. */
export function formatRedemptionCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code
}

export type EntitlementPeriod = {
  scope: EntitlementScope
  startsAt: Date
  expiresAt: Date | null
  revokedAt: Date | null
}

export function scopeCovers(scope: EntitlementScope, wordbookId: string): boolean {
  return scope.type === 'allPaid' || scope.wordbookId === wordbookId
}

function sameScope(left: EntitlementScope, right: EntitlementScope): boolean {
  if (left.type === 'allPaid' || right.type === 'allPaid') return left.type === right.type
  return left.wordbookId === right.wordbookId
}

export function isActive(period: EntitlementPeriod, now: Date): boolean {
  return (
    period.revokedAt === null &&
    period.startsAt <= now &&
    (period.expiresAt === null || period.expiresAt > now)
  )
}

/** A permanent entitlement already covers every wordbook the requested scope could open. */
export function isPermanentlyOwned(
  periods: EntitlementPeriod[],
  scope: EntitlementScope,
  now: Date,
): boolean {
  return periods.some(
    (period) =>
      period.expiresAt === null &&
      isActive(period, now) &&
      (period.scope.type === 'allPaid' || sameScope(period.scope, scope)),
  )
}

/**
 * A limited entitlement of the same scope extends from the later of now and the furthest current
 * expiry (ADR 0104 §3); a permanent one starts now.
 */
export function nextEntitlementPeriod(
  periods: EntitlementPeriod[],
  scope: EntitlementScope,
  durationDays: number | null,
  now: Date,
): { startsAt: Date; expiresAt: Date | null } {
  if (durationDays === null) return { startsAt: now, expiresAt: null }
  const furthest = periods
    .filter(
      (period) =>
        period.revokedAt === null &&
        period.expiresAt !== null &&
        period.expiresAt > now &&
        sameScope(period.scope, scope),
    )
    .reduce<Date>(
      (latest, period) =>
        period.expiresAt && period.expiresAt > latest ? period.expiresAt : latest,
      now,
    )
  return {
    startsAt: furthest,
    expiresAt: new Date(furthest.getTime() + durationDays * 24 * 60 * 60_000),
  }
}

export type WordbookAccess = {
  /** `trial` means only the leading trial words can be studied. */
  learnable: 'all' | 'trial'
  /** End of the covering entitlement chain; null while learnable is `all` permanently or for free. */
  expiresAt: Date | null
}

export function wordbookAccess(
  tier: WordbookAccessTier,
  wordbookId: string,
  periods: EntitlementPeriod[],
  now: Date,
): WordbookAccess {
  if (tier === 'free') return { learnable: 'all', expiresAt: null }
  const covering = periods.filter(
    (period) => period.revokedAt === null && scopeCovers(period.scope, wordbookId),
  )
  if (!covering.some((period) => isActive(period, now)))
    return { learnable: 'trial', expiresAt: null }
  if (covering.some((period) => period.expiresAt === null && isActive(period, now)))
    return { learnable: 'all', expiresAt: null }
  const expiresAt = covering.reduce<Date | null>(
    (latest, period) =>
      period.expiresAt && (!latest || period.expiresAt > latest) ? period.expiresAt : latest,
    null,
  )
  return { learnable: 'all', expiresAt }
}

export type WordAccessLevel = 'free' | 'trial' | 'paid'

/** Account-independent access of one wordbook member, by its 1-based position. */
export function wordAccessLevel(
  tier: WordbookAccessTier,
  position: number,
  trialWordCount: number,
): WordAccessLevel {
  if (tier === 'free') return 'free'
  return position <= trialWordCount ? 'trial' : 'paid'
}
