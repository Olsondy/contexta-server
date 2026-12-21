import { createHash } from 'node:crypto'
import { z } from 'zod'

export type ProductKind = 'wordbook' | 'quarterly' | 'yearly'
export type PurchaseStatus = 'created' | 'paid' | 'granted' | 'failed' | 'closed'
export type PaymentEnvironment = 'sandbox' | 'production'

export function paymentEnvironmentAllowed(
  applicationEnvironment: string,
  paymentEnvironment: PaymentEnvironment,
) {
  return applicationEnvironment === 'production'
    ? paymentEnvironment === 'production'
    : paymentEnvironment === 'sandbox'
}
export type ProductReason = 'owned' | 'membership_active' | 'pending_order' | 'unavailable'
export type StoreProduct = {
  productId: string
  kind: ProductKind
  priceFen: number
  durationDays: number | null
  purchasable: boolean
  reason: ProductReason | null
  regularPriceFen?: number
  priceSwitchAt?: string
}

export const membershipProductIds = {
  quarterly: 'membership_quarter',
  yearly: 'membership_year',
} as const

/** Legacy per-book ID calculation, retained for historical snapshot compatibility. */
export function wordbookProductId(code: string): string {
  return createHash('sha256').update(`contexta:wordbook:${code}`).digest('hex').slice(0, 20)
}

export const storeItemSchema = z.strictObject({
  productId: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
  name: z.string().trim().min(1).max(20),
  priceFen: z.number().int().min(1).max(1_000_000),
})
export const scheduledItemSwitchSchema = z.strictObject({
  item: storeItemSchema,
  switchAt: z.iso.datetime({ offset: true }),
})
export const storeOfferSchema = z.strictObject({
  currentItem: storeItemSchema,
  scheduledSwitch: scheduledItemSwitchSchema.nullable().default(null),
  listed: z.boolean().default(false),
})
export const priceTierSchema = storeOfferSchema.extend({
  id: z.uuid(),
  active: z.boolean().default(true),
})
export type StoreItem = z.infer<typeof storeItemSchema>
export type StoreOffer = z.infer<typeof storeOfferSchema>
export type PriceTier = z.infer<typeof priceTierSchema>
export type MembershipKind = 'quarterly' | 'yearly'

export function defaultMemberships() {
  return {
    quarterly: {
      currentItem: { productId: membershipProductIds.quarterly, name: '季度会员', priceFen: 6900 },
      scheduledSwitch: null,
      listed: false,
    },
    yearly: {
      currentItem: { productId: membershipProductIds.yearly, name: '年度会员', priceFen: 19900 },
      scheduledSwitch: null,
      listed: false,
    },
  }
}

const configurationInput = z.strictObject({
  memberships: z.strictObject({ quarterly: storeOfferSchema, yearly: storeOfferSchema }).optional(),
  tiers: z.array(priceTierSchema).max(1000).default([]),
  wordbookTiers: z.record(z.uuid(), z.uuid()).default({}),
  // Accepted only for loading old snapshots. Hashed per-book listings and word-count prices
  // never participate in the new catalog. Explicit membership prices/listings are preserved.
  quarterlyPriceFen: z.number().int().min(1).max(1_000_000).optional(),
  yearlyPriceFen: z.number().int().min(1).max(1_000_000).optional(),
  wordbookThreshold: z.number().int().min(1).max(100_000).optional(),
  wordbookSmallPriceFen: z.number().int().min(1).max(1_000_000).optional(),
  wordbookLargePriceFen: z.number().int().min(1).max(1_000_000).optional(),
  enabledItemIds: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,20}$/))
    .max(10000)
    .optional(),
})
export const storeConfigurationSchema = configurationInput
  .transform((value) => {
    const memberships = value.memberships ?? defaultMemberships()
    if (!value.memberships) {
      for (const kind of ['quarterly', 'yearly'] as const) {
        memberships[kind].currentItem.priceFen =
          (kind === 'quarterly' ? value.quarterlyPriceFen : value.yearlyPriceFen) ??
          memberships[kind].currentItem.priceFen
        memberships[kind].listed =
          value.enabledItemIds?.includes(membershipProductIds[kind]) ?? false
      }
    }
    return { memberships, tiers: value.tiers, wordbookTiers: value.wordbookTiers }
  })
  .superRefine((value, ctx) => {
    const tierIds = new Set<string>()
    const itemIds = new Set<string>()
    for (const tier of value.tiers) {
      if (tierIds.has(tier.id)) ctx.addIssue({ code: 'custom', message: '价位重复' })
      tierIds.add(tier.id)
    }
    for (const offer of [...Object.values(value.memberships), ...value.tiers]) {
      for (const item of [
        offer.currentItem,
        ...(offer.scheduledSwitch ? [offer.scheduledSwitch.item] : []),
      ]) {
        if (itemIds.has(item.productId))
          ctx.addIssue({ code: 'custom', message: '道具 ID 不可重复' })
        itemIds.add(item.productId)
      }
    }
    for (const tierId of Object.values(value.wordbookTiers)) {
      if (!value.tiers.some((tier) => tier.id === tierId && tier.active))
        ctx.addIssue({ code: 'custom', message: '词本指定的价位不存在或已停用' })
    }
    const quarter = value.memberships.quarterly.scheduledSwitch
    const year = value.memberships.yearly.scheduledSwitch
    if (
      Boolean(quarter) !== Boolean(year) ||
      (quarter && year && Date.parse(quarter.switchAt) !== Date.parse(year.switchAt))
    )
      ctx.addIssue({ code: 'custom', message: '两种会员必须使用同一切换时间' })
  })
export type StoreConfiguration = z.infer<typeof storeConfigurationSchema>

/** Resolve from the clock without mutating persisted configuration or historical orders. */
export function effectiveStoreItem(offer: StoreOffer, at: Date): StoreItem {
  return offer.scheduledSwitch && at.getTime() >= Date.parse(offer.scheduledSwitch.switchAt)
    ? offer.scheduledSwitch.item
    : offer.currentItem
}
export function upcomingStorePrice(offer: StoreOffer, at: Date) {
  return offer.scheduledSwitch && at.getTime() < Date.parse(offer.scheduledSwitch.switchAt)
    ? {
        regularPriceFen: offer.scheduledSwitch.item.priceFen,
        priceSwitchAt: offer.scheduledSwitch.switchAt,
      }
    : {}
}
export const storeConfigurationParameter = {
  key: 'store.virtual_payment',
  defaultValue: {},
} as const

const messages = {
  PRODUCT_UNAVAILABLE: '商品暂不可购买',
  ENTITLEMENT_ALREADY_OWNED: '已经拥有该词本权益',
  MEMBERSHIP_ACTIVE: '会员有效期内无需购买单本',
  PENDING_ORDER: '支付正在确认，请稍后查看',
  PAYMENT_SIGNING_FAILED: '支付签名失败，请重新登录后重试',
  ORDER_NOT_FOUND: '购买订单不存在',
  IDEMPOTENCY_KEY_CONFLICT: '幂等键已用于其他请求',
  PAYMENT_NOTIFICATION_INVALID: '支付通知无效',
  ACCOUNT_UNAVAILABLE: '账户当前不可购买',
} as const
export type PurchaseErrorCode = keyof typeof messages
export class PurchaseError extends Error {
  constructor(readonly code: PurchaseErrorCode) {
    super(messages[code])
    this.name = 'PurchaseError'
  }
}

export type PaymentSignData = {
  offerId: string
  buyQuantity: 1
  env: 0 | 1
  currencyType: 'CNY'
  productId: string
  goodsPrice: number
  outTradeNo: string
  attach: string
}
export type PaymentParameters = {
  mode: 'short_series_goods'
  signData: string
  paySig: string
  signature: string
}
export type ProviderOrder = {
  order_id: string
  status: number
  order_fee: number
  paid_fee?: number
  env_type: number
  order_type: number
  wx_order_id: string
  wxpay_order_id?: string
}
export interface VirtualPaymentProvider {
  sign(
    loginCode: string,
    prepare: (openid: string) => Promise<PaymentSignData>,
  ): Promise<PaymentParameters>
  /** null means the official ORDER_NOT_EXISTS error, never a transport/signature failure. */
  query(openid: string, outTradeNo: string): Promise<ProviderOrder | null>
  confirmDelivery(outTradeNo: string): Promise<void>
}
