import { z } from 'zod'
import {
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import { rewardBadgeIdSchema } from '@/modules/client-api/contracts/rewards'

const basicFormSchema = z.strictObject({
  formId: opaqueIdSchema,
  name: z.string().min(1),
  requiredLevel: z.number().int().positive().nullable().optional(),
  bundleVersion: z.string().regex(/^[0-9a-f]{12}$/),
  assetBundleUrl: z.url(),
})

export const buddyCatalogResponseV1Schema = withRequestId({
  items: z.array(
    z.strictObject({
      id: opaqueIdSchema,
      name: z.string().min(1),
      kind: z.enum(['animal', 'food', 'object']),
      acquisition: z.enum(['free', 'redeem']),
      pricePoints: z.number().int().nonnegative(),
      available: z.boolean(),
      forms: z.array(basicFormSchema).min(1),
    }),
  ),
})

export const buddyStateSchema = z.strictObject({
  currentBuddyId: opaqueIdSchema.nullable(),
  owned: z.array(
    z.strictObject({
      buddyId: opaqueIdSchema,
      acquiredAt: isoDateTimeSchema,
      selectedFormId: opaqueIdSchema,
    }),
  ),
})

export const buddyStateResponseV1Schema = withRequestId({ buddies: buddyStateSchema })
export const claimFreeBuddyBodySchema = z.strictObject({
  buddyId: opaqueIdSchema.optional(),
})
export const selectBuddyBodySchema = z.strictObject({ buddyId: opaqueIdSchema })
export const redeemBuddyBodySchema = z.strictObject({ buddyId: opaqueIdSchema })
export const buddyFormsPathSchema = z.strictObject({ buddyId: z.string().regex(/^[a-z0-9-]+$/) })
export const selectBuddyFormBodySchema = z.strictObject({
  formId: z.string().regex(/^[a-z0-9-]+$/),
})
export const buddyFormsResponseV1Schema = withRequestId({
  buddyId: opaqueIdSchema,
  accountLevel: z.number().int().positive().nullable(),
  selectedFormId: opaqueIdSchema,
  forms: z
    .array(
      z.strictObject({
        formId: opaqueIdSchema,
        name: z.string().min(1),
        requiredLevel: z.number().int().positive().nullable(),
        unlocked: z.boolean(),
        unlockedAt: isoDateTimeSchema.nullable(),
        available: z.boolean(),
        bundleVersion: z
          .string()
          .regex(/^[0-9a-f]{12}$/)
          .nullable(),
        assetBundleUrl: z.url().nullable(),
      }),
    )
    .min(1),
})
export const buddyRedemptionResponseV1Schema = withRequestId({
  redemption: z.strictObject({
    redemptionId: opaqueIdSchema,
    buddyId: opaqueIdSchema,
    pointsSpent: z.number().int().positive(),
    redeemedAt: isoDateTimeSchema,
  }),
  buddies: buddyStateSchema,
  pointsBalance: z.number().int().nonnegative(),
  badgesGranted: z.array(rewardBadgeIdSchema),
})
