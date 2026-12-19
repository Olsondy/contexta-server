import { z } from 'zod'
import {
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import { rewardBadgeIdSchema } from '@/modules/client-api/contracts/rewards'

/** API 12.3.0 (ADR 0104): one current or queued wordbook entitlement of the signed-in account. */
export const wordbookEntitlementV1Schema = z.strictObject({
  entitlementId: opaqueIdSchema,
  scope: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('wordbook'),
      wordbookId: opaqueIdSchema,
      wordbookTitleZh: z.string().trim().min(1),
    }),
    z.strictObject({ type: z.literal('allPaid') }),
  ]),
  startsAt: isoDateTimeSchema,
  /** Null for a permanent entitlement. */
  expiresAt: isoDateTimeSchema.nullable(),
  /** Length of this period: 90 or 365 for a membership, null for a permanent wordbook. */
  durationDays: z.number().int().positive().nullable(),
  source: z.enum(['grant', 'redemption', 'purchase']),
})

export const wordbookEntitlementsResponseV1Schema = withRequestId({
  items: z.array(wordbookEntitlementV1Schema),
})

export const redeemCodeBodySchema = z.strictObject({
  /** Case, spaces and hyphens are ignored. */
  code: z.string().trim().min(1).max(64),
})

export const redeemCodeResponseV1Schema = withRequestId({
  entitlement: wordbookEntitlementV1Schema,
  badgesGranted: z.array(rewardBadgeIdSchema),
})
