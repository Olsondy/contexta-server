import { z } from 'zod'
import { isoDateTimeSchema, withRequestId } from '@/modules/client-api/contracts/common'
import { wordbookEntitlementV1Schema } from '@/modules/client-api/contracts/entitlements'
import { rewardBadgeIdSchema } from '@/modules/client-api/contracts/rewards'

export const storeProductsQuerySchema = z.strictObject({ wordbookId: z.uuid().optional() })
export const storeProductV1Schema = z.strictObject({
  productId: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
  kind: z.enum(['wordbook', 'quarterly', 'yearly']),
  priceFen: z.number().int().positive(),
  regularPriceFen: z.number().int().positive().optional(),
  priceSwitchAt: isoDateTimeSchema.optional(),
  durationDays: z.number().int().positive().nullable(),
  purchasable: z.boolean(),
  reason: z.enum(['owned', 'membership_active', 'pending_order', 'unavailable']).nullable(),
})
export const storeProductsResponseV1Schema = withRequestId({ items: z.array(storeProductV1Schema) })
export const createStoreOrderBodySchema = z.strictObject({
  productId: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
  wordbookId: z.uuid().optional(),
  loginCode: z.string().trim().min(1).max(512),
})
export const storeOrderPathSchema = z.strictObject({ orderId: z.uuid() })
export const createStoreOrderResponseV1Schema = withRequestId({
  orderId: z.uuid(),
  mode: z.literal('short_series_goods'),
  signData: z.string().min(1),
  paySig: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
})
export const storeOrderResponseV1Schema = withRequestId({
  orderId: z.uuid(),
  status: z.enum(['created', 'paid', 'granted', 'failed', 'closed']),
  entitlement: wordbookEntitlementV1Schema.nullable(),
  badgesGranted: z.array(rewardBadgeIdSchema),
})
