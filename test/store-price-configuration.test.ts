import { describe, expect, it } from 'vitest'
import {
  defaultMemberships,
  effectiveStoreItem,
  type PriceTier,
  type StoreOffer,
  storeConfigurationSchema,
  storeItemSchema,
  upcomingStorePrice,
  wordbookProductId,
} from '@/modules/purchases/domain'

const tierId = '11111111-1111-4111-8111-111111111111'
const bookId = '22222222-2222-4222-8222-222222222222'
const switchAt = '2030-04-01T00:00:00.000Z'
const tier = (): PriceTier => ({
  id: tierId,
  active: true,
  listed: false,
  currentItem: { productId: 'tier_standard', name: '单本词本永久解锁·标准', priceFen: 2990 },
  scheduledSwitch: null,
})
const scheduledMemberships = () => {
  const memberships = defaultMemberships()
  return {
    quarterly: {
      ...memberships.quarterly,
      scheduledSwitch: {
        item: { productId: 'quarter_regular', name: '季度会员正式价', priceFen: 9900 },
        switchAt,
      },
    },
    yearly: {
      ...memberships.yearly,
      scheduledSwitch: {
        item: { productId: 'year_regular', name: '年度会员正式价', priceFen: 29900 },
        switchAt,
      },
    },
  }
}

describe('store price configuration normalization', () => {
  it('ships unlisted launch memberships with legacy IDs and no wordbook pricing', () => {
    expect(storeConfigurationSchema.parse({})).toEqual({
      memberships: {
        quarterly: {
          currentItem: { productId: 'membership_quarter', name: '季度会员', priceFen: 6900 },
          scheduledSwitch: null,
          listed: false,
        },
        yearly: {
          currentItem: { productId: 'membership_year', name: '年度会员', priceFen: 19900 },
          scheduledSwitch: null,
          listed: false,
        },
      },
      tiers: [],
      wordbookTiers: {},
    })
  })

  it('preserves explicit legacy membership prices and listings, ignoring word-count prices and hashed listings', () => {
    const legacy = {
      quarterlyPriceFen: 7900,
      yearlyPriceFen: 23900,
      wordbookThreshold: 300,
      wordbookSmallPriceFen: 100,
      wordbookLargePriceFen: 200,
      enabledItemIds: ['membership_year', wordbookProductId('legacy-book'), 'unknown_legacy'],
    }
    const original = structuredClone(legacy)
    const normalized = storeConfigurationSchema.parse(legacy)
    expect(normalized).toEqual({
      memberships: {
        quarterly: {
          currentItem: { productId: 'membership_quarter', name: '季度会员', priceFen: 7900 },
          scheduledSwitch: null,
          listed: false,
        },
        yearly: {
          currentItem: { productId: 'membership_year', name: '年度会员', priceFen: 23900 },
          scheduledSwitch: null,
          listed: true,
        },
      },
      tiers: [],
      wordbookTiers: {},
    })
    expect(legacy).toEqual(original)
    expect(storeConfigurationSchema.parse(normalized)).toEqual(normalized)
  })

  it('prefers the explicit new memberships over legacy fields and returns independent defaults', () => {
    const memberships = scheduledMemberships()
    const result = storeConfigurationSchema.parse({
      memberships,
      quarterlyPriceFen: 1,
      yearlyPriceFen: 1,
      enabledItemIds: ['membership_quarter', 'membership_year'],
    })
    expect(result.memberships).toEqual(memberships)
    result.memberships.quarterly.currentItem.priceFen = 1
    expect(storeConfigurationSchema.parse({}).memberships.quarterly.currentItem.priceFen).toBe(6900)
  })

  it('round-trips tier assignments and accepts equivalent membership switch instants with different offsets', () => {
    const memberships = scheduledMemberships()
    memberships.yearly.scheduledSwitch.switchAt = '2030-04-01T08:00:00.000+08:00'
    const value = { memberships, tiers: [tier()], wordbookTiers: { [bookId]: tierId } }
    expect(storeConfigurationSchema.parse(value)).toEqual(value)
  })

  it.each(['one missing', 'different instants'] as const)(
    'rejects membership schedules with %s',
    (scenario) => {
      const memberships: { quarterly: StoreOffer; yearly: StoreOffer } = scheduledMemberships()
      memberships.yearly.scheduledSwitch =
        scenario === 'one missing'
          ? null
          : {
              item: scheduledMemberships().yearly.scheduledSwitch.item,
              switchAt: '2030-04-02T00:00:00Z',
            }
      expect(storeConfigurationSchema.safeParse({ memberships }).success).toBe(false)
    },
  )

  it.each(['', 'x'.repeat(21), '商品', 'has space', 'item/one', 'item.one'])(
    'rejects malformed item ID %j',
    (productId) => {
      expect(storeItemSchema.safeParse({ ...tier().currentItem, productId }).success).toBe(false)
    },
  )

  it('accepts 20-character IDs and trimmed names, rejecting empty or overlong names', () => {
    expect(
      storeItemSchema.parse({
        productId: 'Ab_9-'.repeat(4),
        name: ` ${'价'.repeat(20)} `,
        priceFen: 1,
      }),
    ).toEqual({
      productId: 'Ab_9-'.repeat(4),
      name: '价'.repeat(20),
      priceFen: 1,
    })
    for (const name of ['', '   ', '价'.repeat(21)]) {
      expect(storeItemSchema.safeParse({ ...tier().currentItem, name }).success).toBe(false)
    }
  })

  it.each([0, -1, 1.5, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid fen amount %s',
    (priceFen) => {
      expect(storeItemSchema.safeParse({ ...tier().currentItem, priceFen }).success).toBe(false)
    },
  )

  it.each(['same offer', 'membership', 'other tier', 'scheduled item'] as const)(
    'rejects item ID collisions with %s',
    (collision) => {
      const first = tier()
      const second = {
        ...tier(),
        id: bookId,
        currentItem: { ...tier().currentItem, productId: 'other_tier' },
      }
      const memberships = scheduledMemberships()
      if (collision === 'same offer') first.scheduledSwitch = { item: first.currentItem, switchAt }
      if (collision === 'membership')
        first.currentItem.productId = memberships.quarterly.currentItem.productId
      if (collision === 'other tier') second.currentItem.productId = first.currentItem.productId
      if (collision === 'scheduled item')
        first.currentItem.productId = memberships.yearly.scheduledSwitch.item.productId
      expect(
        storeConfigurationSchema.safeParse({ memberships, tiers: [first, second] }).success,
      ).toBe(false)
    },
  )

  it('rejects duplicate or malformed tier IDs and dangling or inactive assignments', () => {
    const valid = tier()
    const invalid = [
      { tiers: [valid, { ...valid, currentItem: { ...valid.currentItem, productId: 'other' } }] },
      { tiers: [{ ...valid, id: 'not-a-uuid' }] },
      { tiers: [valid], wordbookTiers: { [bookId]: bookId } },
      { tiers: [{ ...valid, active: false }], wordbookTiers: { [bookId]: tierId } },
      { tiers: [valid], wordbookTiers: { 'not-a-uuid': tierId } },
    ]
    for (const input of invalid)
      expect(storeConfigurationSchema.safeParse(input).success).toBe(false)
  })

  it.each(['not-a-date', '2030-04-01', '2030-04-01T00:00:00'])(
    'rejects malformed or timezone-free switch timestamp %j',
    (timestamp) => {
      const offer = tier()
      offer.scheduledSwitch = {
        item: { ...offer.currentItem, productId: 'next_tier' },
        switchAt: timestamp,
      }
      expect(storeConfigurationSchema.safeParse({ tiers: [offer] }).success).toBe(false)
    },
  )

  it('rejects unknown credential fields', () => {
    expect(storeConfigurationSchema.safeParse({ appKey: 'forbidden' }).success).toBe(false)
    expect(
      storeConfigurationSchema.safeParse({ tiers: [{ ...tier(), appKey: 'forbidden' }] }).success,
    ).toBe(false)
  })
})

describe('store scheduled item clock resolution', () => {
  it.each([
    ['before', -1, false],
    ['at', 0, true],
    ['after', 1, true],
  ] as const)(
    'resolves memberships and tiers %s the deadline without changing snapshots',
    (_, offset, switched) => {
      const memberships = scheduledMemberships()
      const priceTier = tier()
      priceTier.scheduledSwitch = {
        item: { productId: 'tier_next', name: '单本词本永久解锁·新版', priceFen: 3990 },
        switchAt,
      }
      for (const offer of [memberships.quarterly, memberships.yearly, priceTier]) {
        const original = structuredClone(offer)
        const snapshot = structuredClone(
          effectiveStoreItem(offer, new Date(Date.parse(switchAt) - 1)),
        )
        const at = new Date(Date.parse(switchAt) + offset)
        expect(effectiveStoreItem(offer, at)).toEqual(
          switched ? offer.scheduledSwitch?.item : offer.currentItem,
        )
        expect(upcomingStorePrice(offer, at)).toEqual(
          switched
            ? {}
            : {
                regularPriceFen: offer.scheduledSwitch?.item.priceFen,
                priceSwitchAt: switchAt,
              },
        )
        expect(snapshot).toEqual(original.currentItem)
        expect(offer).toEqual(original)
      }
    },
  )

  it('keeps unscheduled items at all times without advertising a future price', () => {
    const offer = tier()
    for (const at of [new Date('2020-01-01Z'), new Date('2040-01-01Z')]) {
      expect(effectiveStoreItem(offer, at)).toEqual(offer.currentItem)
      expect(upcomingStorePrice(offer, at)).toEqual({})
    }
  })
})
