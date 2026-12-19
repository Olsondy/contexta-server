import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { digestProviderSubject } from '@/modules/learner-identity/subject-digest'
import {
  membershipProductIds,
  type PaymentSignData,
  type ProviderOrder,
  PurchaseError,
  type StoreConfiguration,
  storeConfigurationSchema,
  type VirtualPaymentProvider,
} from '@/modules/purchases/domain'
import { createTestContentTheme } from './fixtures/content-theme'
import { createIsolatedLearnerRepository } from './fixtures/isolated-learner-repository'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })
const identityKey = Buffer.alloc(32, 17).toString('base64')
const appId = 'wx-purchase-integration'
const offerId = 'offer-integration'
let clock = new Date('2026-12-02T12:00:00Z')
let createService: typeof import('@/modules/purchases/service').createPurchaseService
let entitlementModule: typeof import('@/modules/wordbook-entitlements/service')
const providerOrders = new Map<string, ProviderOrder>()
const snapshots = new Map<string, PaymentSignData>()
let signingFails = false
const confirmDelivery = vi.fn(async (_outTradeNo: string) => {})
const provider: VirtualPaymentProvider = {
  async sign(loginCode, prepare) {
    const data = await prepare(loginCode)
    if (signingFails) throw new PurchaseError('PAYMENT_SIGNING_FAILED')
    snapshots.set(data.attach, data)
    if (!providerOrders.has(data.outTradeNo))
      providerOrders.set(data.outTradeNo, {
        order_id: data.outTradeNo,
        status: 1,
        order_fee: data.goodsPrice,
        paid_fee: 0,
        env_type: 2,
        order_type: 0,
        wx_order_id: `wx-${data.outTradeNo}`,
      })
    return {
      mode: 'short_series_goods',
      signData: JSON.stringify(data),
      paySig: 'a'.repeat(64),
      signature: 'b'.repeat(64),
    }
  },
  async query(_openid, outTradeNo) {
    const order = providerOrders.get(outTradeNo)
    return order ?? null
  },
  confirmDelivery,
}
const smallTierId = randomUUID()
const largeTierId = randomUUID()
const fixture = { adminId: '', smallBook: '', largeBook: '', smallProduct: '', largeProduct: '' }

function service(override: Partial<Parameters<typeof createService>[0]> = {}) {
  return createService({
    provider,
    appId,
    offerId,
    identityKey,
    applicationEnvironment: 'local',
    now: () => clock,
    ...override,
  })
}
function admin() {
  return { adminUserId: fixture.adminId, role: 'admin' as const }
}

async function account() {
  const [row] = await sql<
    Array<{ id: string }>
  >`insert into learner_accounts default values returning id`
  if (!row) throw new Error('No account')
  const openid = `wechat-subject-${randomUUID()}`
  const digest = digestProviderSubject(
    { provider: 'wechat', providerAppId: appId, providerSubject: openid },
    identityKey,
  )
  await sql`insert into learner_external_identities (account_id, provider, provider_app_id, provider_subject_digest)
    values (${row.id}, 'wechat', ${appId}, ${digest})`
  return { accountId: row.id, loginCode: openid }
}
async function create(
  input: Awaited<ReturnType<typeof account>>,
  productId: string,
  wordbookId?: string,
  key = randomUUID(),
) {
  return service().createOrder({ ...input, productId, wordbookId, idempotencyKey: key })
}
function snapshot(orderId: string) {
  const value = snapshots.get(orderId)
  if (!value) throw new Error('No payment snapshot')
  return value
}
async function deliver(orderId: string, openid: string) {
  const data = snapshot(orderId)
  // Delivery fixtures represent a real settled payment, independently verified by the query.
  if (providerOrders.get(data.outTradeNo)?.status === 1) setProviderStatus(orderId, 2)
  return service().receiveDelivery({
    outTradeNo: data.outTradeNo,
    openid,
    env: 1,
    productId: data.productId,
    quantity: 1,
    priceFen: data.goodsPrice,
    actualFen: data.goodsPrice,
    attach: orderId,
    transactionId: `transaction-${data.outTradeNo}`,
  })
}
function setProviderStatus(orderId: string, status: number) {
  const data = snapshot(orderId)
  providerOrders.set(data.outTradeNo, {
    order_id: data.outTradeNo,
    status,
    order_fee: data.goodsPrice,
    paid_fee: status >= 2 ? data.goodsPrice : 0,
    env_type: 2,
    order_type: 0,
    wx_order_id: `wx-${data.outTradeNo}`,
  })
}

async function makeBook(size: number) {
  const suffix = randomUUID()
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources(name,kind,license_note,created_by_admin_user_id)
    values (${`Purchase ${suffix}`},'manual','Original integration fixture',${fixture.adminId}) returning id`
  if (!source) throw new Error('No source')
  const { themeId, scopeId } = await createTestContentTheme(sql, fixture.adminId)
  const purpose = await ensureTestLearningPurpose(sql)
  const code = `purchase-${suffix}`
  const [book] = await sql<Array<{ id: string }>>`insert into wordbooks
    (code,name,title_en,purpose_id,theme_id,cover_preset_key,access_tier,created_by_admin_user_id)
    values (${code},'购买词本','Purchase',${purpose.id},${themeId},'arch-book','paid',${fixture.adminId}) returning id`
  if (!book) throw new Error('No book')
  const [release] = await sql<Array<{ id: string }>>`insert into wordbook_releases
    (wordbook_id,environment,version,status,activated_at,created_by_admin_user_id,activated_by_admin_user_id)
    values (${book.id},'local',1,'active',now(),${fixture.adminId},${fixture.adminId}) returning id`
  if (!release) throw new Error('No release')
  const prefix = `vp-${suffix}-`
  await sql`insert into words (lemma,normalized_lemma,created_by_admin_user_id)
    select ${prefix} || i, ${prefix} || i, ${fixture.adminId} from generate_series(1,${size}) i`
  await sql`insert into word_revisions (
    word_id,purpose_id,theme_id,theme_scope_revision_id,creation_method,revision_number,
    status,content_hash,created_by_admin_user_id,approved_by_admin_user_id,approved_at)
    select id,${purpose.id},${themeId},${scopeId},'manual',1,'approved',${'b'.repeat(64)},${fixture.adminId},${fixture.adminId},now()
    from words where lemma like ${`${prefix}%`}`
  await sql`insert into wordbook_release_items (
    release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at)
    select ${release.id},word_id,id,row_number() over (order by id),'release-content-snapshot.v1',${'c'.repeat(64)},'{}'::jsonb,now()
    from word_revisions where theme_id=${themeId}`
  return { id: book.id, productId: randomUUID().replaceAll('-', '').slice(0, 20) }
}

async function withConfiguration(work: (config: StoreConfiguration) => Promise<void>) {
  const [row] = await sql<
    Array<{ value: StoreConfiguration }>
  >`select value from system_parameter_overrides where key='store.virtual_payment'`
  if (!row) throw new Error('Missing store configuration')
  const originalClock = clock
  try {
    await work(storeConfigurationSchema.parse(row.value))
  } finally {
    clock = originalClock
    await sql`update system_parameter_overrides set value=${sql.json(row.value)} where key='store.virtual_payment'`
  }
}
async function configure(value: StoreConfiguration) {
  await sql`update system_parameter_overrides set value=${sql.json(storeConfigurationSchema.parse(value))} where key='store.virtual_payment'`
}

beforeAll(async () => {
  ;({ createPurchaseService: createService } = await import('@/modules/purchases/service'))
  entitlementModule = await import('@/modules/wordbook-entitlements/service')
  const [row] = await sql<
    Array<{ id: string }>
  >`select id from admin_users where role='admin' limit 1`
  if (!row) throw new Error('No admin')
  fixture.adminId = row.id
  const small = await makeBook(2)
  const large = await makeBook(200)
  Object.assign(fixture, {
    smallBook: small.id,
    smallProduct: small.productId,
    largeBook: large.id,
    largeProduct: large.productId,
  })
  await sql`insert into system_parameter_overrides(key,value,revision)
    values ('store.virtual_payment',${sql.json(
      storeConfigurationSchema.parse({
        enabledItemIds: Object.values(membershipProductIds),
        tiers: [
          {
            id: smallTierId,
            currentItem: { productId: small.productId, name: '单本词本永久解锁A', priceFen: 1990 },
            listed: true,
          },
          {
            id: largeTierId,
            currentItem: { productId: large.productId, name: '单本词本永久解锁B', priceFen: 2990 },
            listed: true,
          },
        ],
        wordbookTiers: { [small.id]: smallTierId, [large.id]: largeTierId },
      }),
    )},1)`
})

afterAll(async () => {
  await sql.end()
  const client = await import('@/db/client')
  await client.sql.end()
})

describe('sandbox virtual-payment purchase transactions', () => {
  it('prices memberships and assigned wordbook tiers, and fails closed without sandbox configuration', async () => {
    const user = await account()
    const small = await service().listProducts(user.accountId, fixture.smallBook)
    expect(small.map((p) => p.priceFen)).toEqual([6900, 19900, 1990])
    expect(small.every((p) => p.purchasable)).toBe(true)
    expect((await service().listProducts(user.accountId, fixture.largeBook)).at(-1)).toMatchObject({
      priceFen: 2990,
      durationDays: null,
    })
    expect(
      (await service({ provider: null }).listProducts(user.accountId)).every(
        (p) => p.reason === 'unavailable',
      ),
    ).toBe(true)
    await expect(
      service({ applicationEnvironment: 'production' }).createOrder({
        ...user,
        productId: membershipProductIds.quarterly,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'PRODUCT_UNAVAILABLE' })
  })

  it.each([
    ['wordbook', null],
    ['quarterly', 90],
    ['yearly', 365],
  ] as const)(
    'grants exactly one %s entitlement under concurrent duplicate delivery and preserves history',
    async (kind, durationDays) => {
      const user = await account()
      const productId = kind === 'wordbook' ? fixture.smallProduct : membershipProductIds[kind]
      const order = await create(
        user,
        productId,
        kind === 'wordbook' ? fixture.smallBook : undefined,
      )
      expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
      await Promise.all([
        deliver(order.orderId, user.loginCode),
        deliver(order.orderId, user.loginCode),
      ])
      const result = await service().getOrder(user.accountId, order.orderId)
      expect(result).toMatchObject({
        status: 'granted',
        entitlement: { source: 'purchase', durationDays },
        badgesGranted: kind === 'yearly' ? ['yearlyMembershipActivated'] : [],
      })
      expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual(
        result.badgesGranted,
      )
      const rows =
        await sql`select id from wordbook_entitlements where account_id=${user.accountId}`
      expect(rows).toHaveLength(1)
      const events = await sql<
        Array<{ status: string }>
      >`select status from purchase_order_events where order_id=${order.orderId} order by sequence`
      expect(events.map((e) => e.status)).toEqual(
        kind === 'yearly'
          ? ['created', 'paid', 'granted', 'granted']
          : ['created', 'paid', 'granted'],
      )
      const adminView = await entitlementModule
        .createWordbookEntitlementService()
        .listAccountEntitlements(admin(), user.accountId)
      expect(adminView[0]?.purchaseOrderNo).toBe(snapshot(order.orderId).outTradeNo)
      const [audit] = await sql<
        Array<{ metadata: Record<string, unknown> }>
      >`select metadata from audit_logs where target_id=${user.accountId} and action='wordbookEntitlement.purchase'`
      expect(audit?.metadata).toMatchObject({
        source: 'purchase',
        outTradeNo: snapshot(order.orderId).outTradeNo,
      })
    },
  )

  it('reuses one unpaid order number across keys, rejects conflicting keys and permits a different membership after cancellation or a missing order', async () => {
    const user = await account()
    const key = randomUUID()
    const first = await create(user, membershipProductIds.quarterly, undefined, key)
    expect((await create(user, membershipProductIds.quarterly, undefined, key)).orderId).toBe(
      first.orderId,
    )
    expect((await create(user, membershipProductIds.quarterly)).orderId).toBe(first.orderId)
    await expect(create(user, membershipProductIds.yearly, undefined, key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    })
    expect((await service().listProducts(user.accountId)).every((p) => p.purchasable)).toBe(true)
    providerOrders.delete(snapshot(first.orderId).outTradeNo)
    expect((await create(user, membershipProductIds.quarterly)).orderId).toBe(first.orderId)
    const yearly = await create(user, membershipProductIds.yearly)
    expect(yearly.orderId).not.toBe(first.orderId)
    expect(
      await sql`select id from purchase_orders where account_id=${user.accountId}`,
    ).toHaveLength(2)
  })

  it('serializes concurrent different-key creates onto the same unpaid order number', async () => {
    const user = await account()
    const [a, b] = await Promise.all([
      create(user, membershipProductIds.quarterly),
      create(user, membershipProductIds.quarterly),
    ])
    expect(a.orderId).toBe(b.orderId)
    expect(
      await sql`select id from purchase_orders where account_id=${user.accountId}`,
    ).toHaveLength(1)
  })

  it('allows quarterly purchase immediately after cancelling a yearly sheet and stacks both if both are later paid', async () => {
    const user = await account()
    const yearly = await create(user, membershipProductIds.yearly)
    expect((await service().listProducts(user.accountId)).every((item) => item.purchasable)).toBe(
      true,
    )
    const quarterly = await create(user, membershipProductIds.quarterly)
    expect(quarterly.orderId).not.toBe(yearly.orderId)
    await deliver(yearly.orderId, user.loginCode)
    await deliver(quarterly.orderId, user.loginCode)
    const year = (await service().getOrder(user.accountId, yearly.orderId)).entitlement
    const quarter = (await service().getOrder(user.accountId, quarterly.orderId)).entitlement
    expect(quarter?.startsAt).toBe(year?.expiresAt)
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(2)
  })

  it.each([2, 3, 4])(
    'blocks an order only when its live query proves payment (status %i), committing the grant',
    async (status) => {
      const user = await account()
      const original = await create(user, membershipProductIds.yearly)
      setProviderStatus(original.orderId, status)
      await expect(create(user, membershipProductIds.quarterly)).rejects.toMatchObject({
        code: 'PENDING_ORDER',
      })
      expect((await service().getOrder(user.accountId, original.orderId)).status).toBe('granted')
      expect(
        await sql`select id from purchase_orders where account_id=${user.accountId}`,
      ).toHaveLength(1)
    },
  )

  it('keeps a locally paid order blocked in the catalog without treating every created order as paid', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    await sql`insert into purchase_order_events(order_id,status,cause) values (${order.orderId},'paid','query')`
    expect(
      (await service().listProducts(user.accountId)).every(
        (item) => item.reason === 'pending_order',
      ),
    ).toBe(true)
    await expect(create(user, membershipProductIds.quarterly)).rejects.toMatchObject({
      code: 'PENDING_ORDER',
    })
  })

  it('closes explicitly missing orders after the grace period and reopens the same immutable number on reuse', async () => {
    const user = await account()
    const key = randomUUID()
    const original = await create(user, membershipProductIds.quarterly, undefined, key)
    const outTradeNo = snapshot(original.orderId).outTradeNo
    providerOrders.delete(outTradeNo)
    clock = new Date(clock.getTime() + 179_999)
    expect((await service().getOrder(user.accountId, original.orderId)).status).toBe('created')
    clock = new Date(clock.getTime() + 5_001)
    expect((await service().getOrder(user.accountId, original.orderId)).status).toBe('closed')
    const [event] =
      await sql`select cause from purchase_order_events where order_id=${original.orderId} order by sequence desc limit 1`
    expect(event?.cause).toBe('provider_missing')
    const [completed] =
      await sql`select completed_at from purchase_reconciliations where order_id=${original.orderId}`
    expect(completed?.completed_at).not.toBeNull()
    const retry = await create(user, membershipProductIds.quarterly, undefined, key)
    expect(retry.orderId).toBe(original.orderId)
    expect(snapshot(retry.orderId).outTradeNo).toBe(outTradeNo)
    expect((await service().getOrder(user.accountId, original.orderId)).status).toBe('created')
    const [reopened] =
      await sql`select completed_at from purchase_reconciliations where order_id=${original.orderId}`
    expect(reopened?.completed_at).toBeNull()
  })

  it('stops polling an order still unpaid after 24 hours and gives its reused number a fresh payment-attempt lifetime', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    clock = new Date(clock.getTime() + 24 * 3600_000 + 1)
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)} where order_id<>${order.orderId}`
    expect(await service().processNext('expiry-worker')).toMatchObject({
      status: 'processed',
      orderId: order.orderId,
    })
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('closed')
    const [expired] =
      await sql`select cause from purchase_order_events where order_id=${order.orderId} order by sequence desc limit 1`
    expect(expired?.cause).toBe('unpaid_expired')
    expect(await service().processNext('expiry-worker')).toEqual({ status: 'idle' })
    expect((await create(user, membershipProductIds.quarterly)).orderId).toBe(order.orderId)
    clock = new Date(clock.getTime() + 181_000)
    expect(await service().processNext('reuse-worker')).toMatchObject({
      status: 'processed',
      orderId: order.orderId,
    })
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
    const [job] =
      await sql`select completed_at from purchase_reconciliations where order_id=${order.orderId}`
    expect(job?.completed_at).toBeNull()
  })

  it('accepts a verified late payment after a local missing-order closure without dropping the entitlement', async () => {
    const user = await account()
    const order = await create(user, fixture.smallProduct, fixture.smallBook)
    providerOrders.delete(snapshot(order.orderId).outTradeNo)
    clock = new Date(clock.getTime() + 181_000)
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('closed')
    setProviderStatus(order.orderId, 2)
    await Promise.all([
      deliver(order.orderId, user.loginCode),
      deliver(order.orderId, user.loginCode),
    ])
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('granted')
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(1)
  })

  it('reopens expired scheduling on reuse even when an abandoned Worker still owns the lease', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    clock = new Date(clock.getTime() + 25 * 3600_000)
    await sql`update purchase_reconciliations set locked_at=${clock},locked_by='abandoned-before-reuse'
      where order_id=${order.orderId}`
    expect((await create(user, membershipProductIds.quarterly)).orderId).toBe(order.orderId)
    const [job] =
      await sql`select completed_at,locked_by from purchase_reconciliations where order_id=${order.orderId}`
    expect(job?.completed_at).toBeNull()
    expect(job?.locked_by).toBe('abandoned-before-reuse')
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)}
      where order_id<>${order.orderId}`
    clock = new Date(clock.getTime() + 181_000)
    expect(await service().processNext('recover-reused-order')).toMatchObject({
      status: 'processed',
      orderId: order.orderId,
    })
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
  })

  it('can recover a late payment on a locally closed order through an explicit query even without a delivery push', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    providerOrders.delete(snapshot(order.orderId).outTradeNo)
    clock = new Date(clock.getTime() + 181_000)
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('closed')
    setProviderStatus(order.orderId, 2)
    clock = new Date(clock.getTime() + 5_000)
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('granted')
    const [job] =
      await sql`select completed_at,available_at from purchase_reconciliations where order_id=${order.orderId}`
    expect(job?.completed_at).toBeNull()
    expect(job?.available_at).toEqual(clock)
  })

  it('refreshes concurrent order polls no more than once in five seconds and grants within the client polling window', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    const query = vi.spyOn(provider, 'query')
    try {
      const first = await Promise.all(
        Array.from({ length: 3 }, () => service().getOrder(user.accountId, order.orderId)),
      )
      expect(first.every((result) => result.status === 'created')).toBe(true)
      expect(query).toHaveBeenCalledTimes(1)
      setProviderStatus(order.orderId, 2)
      clock = new Date(clock.getTime() + 4_999)
      expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
      expect(query).toHaveBeenCalledTimes(1)
      clock = new Date(clock.getTime() + 1)
      expect(await service().getOrder(user.accountId, order.orderId)).toMatchObject({
        status: 'granted',
        entitlement: { source: 'purchase' },
      })
      expect(query).toHaveBeenCalledTimes(2)
      expect(
        await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
      ).toHaveLength(1)
    } finally {
      query.mockRestore()
    }
  })

  it('throttles failed live polls, never invents a missing-order terminal state from transport errors and permits another membership', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    clock = new Date(clock.getTime() + 25 * 3600_000)
    const query = vi
      .spyOn(provider, 'query')
      .mockRejectedValue(new Error('Temporary network failure'))
    try {
      expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
      expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
      expect(query).toHaveBeenCalledTimes(1)
      const other = await create(user, membershipProductIds.quarterly)
      expect(other.orderId).not.toBe(order.orderId)
    } finally {
      query.mockRestore()
    }
  })

  it('never sells unlisted/free/unpublished wordbooks and opens a new number only after the old one is confirmed closed', async () => {
    const user = await account()
    const productId = fixture.smallProduct
    await sql`update system_parameter_overrides set value=jsonb_set(value,'{tiers,0,listed}','false'::jsonb) where key='store.virtual_payment'`
    try {
      expect((await service().listProducts(user.accountId, fixture.smallBook)).at(-1)?.reason).toBe(
        'unavailable',
      )
      await expect(create(user, productId, fixture.smallBook)).rejects.toMatchObject({
        code: 'PRODUCT_UNAVAILABLE',
      })
    } finally {
      await sql`update system_parameter_overrides set value=jsonb_set(value,'{tiers,0,listed}','true'::jsonb) where key='store.virtual_payment'`
    }
    await sql`update wordbooks set access_tier='free' where id=${fixture.smallBook}`
    try {
      await expect(create(user, productId, fixture.smallBook)).rejects.toMatchObject({
        code: 'PRODUCT_UNAVAILABLE',
      })
    } finally {
      await sql`update wordbooks set access_tier='paid' where id=${fixture.smallBook}`
    }
    await sql`update wordbook_releases set status='inactive' where wordbook_id=${fixture.smallBook} and status='active'`
    try {
      await expect(create(user, productId, fixture.smallBook)).rejects.toMatchObject({
        code: 'PRODUCT_UNAVAILABLE',
      })
    } finally {
      await sql`update wordbook_releases set status='active' where wordbook_id=${fixture.smallBook}`
    }
    const original = await create(user, productId, fixture.smallBook)
    setProviderStatus(original.orderId, 6)
    const replacement = await create(user, productId, fixture.smallBook)
    expect(replacement.orderId).not.toBe(original.orderId)
    expect(snapshot(replacement.orderId).outTradeNo).not.toBe(snapshot(original.orderId).outTradeNo)
    expect((await service().getOrder(user.accountId, original.orderId)).status).toBe('closed')
  })

  it('commits a newly discovered payment before returning pending_order, and permits renewal after delivery', async () => {
    const user = await account()
    const first = await create(user, membershipProductIds.quarterly)
    setProviderStatus(first.orderId, 2)
    await expect(create(user, membershipProductIds.yearly)).rejects.toMatchObject({
      code: 'PENDING_ORDER',
    })
    expect((await service().getOrder(user.accountId, first.orderId)).status).toBe('granted')
    const expiry = (await service().getOrder(user.accountId, first.orderId)).entitlement?.expiresAt
    const products = await service().listProducts(user.accountId, fixture.smallBook)
    expect(products.slice(0, 2).every((p) => p.purchasable)).toBe(true)
    expect(products.at(-1)?.reason).toBe('membership_active')
    await expect(create(user, fixture.smallProduct, fixture.smallBook)).rejects.toMatchObject({
      code: 'MEMBERSHIP_ACTIVE',
    })
    const renewal = await create(user, membershipProductIds.yearly)
    await deliver(renewal.orderId, user.loginCode)
    const term = (await service().getOrder(user.accountId, renewal.orderId)).entitlement
    expect(term?.startsAt).toBe(expiry)
    expect(
      new Date(term?.expiresAt ?? '').getTime() - new Date(term?.startsAt ?? '').getTime(),
    ).toBe(365 * 86400_000)
  })

  it('blocks owned buyouts and does not create a payable order on login identity mismatch or signing failure', async () => {
    const owner = await account()
    const order = await create(owner, fixture.smallProduct, fixture.smallBook)
    await deliver(order.orderId, owner.loginCode)
    await expect(create(owner, fixture.smallProduct, fixture.smallBook)).rejects.toMatchObject({
      code: 'ENTITLEMENT_ALREADY_OWNED',
    })
    const user = await account()
    await expect(
      create({ ...user, loginCode: owner.loginCode }, membershipProductIds.quarterly),
    ).rejects.toMatchObject({ code: 'PAYMENT_SIGNING_FAILED' })
    signingFails = true
    try {
      await expect(create(user, membershipProductIds.quarterly)).rejects.toMatchObject({
        code: 'PAYMENT_SIGNING_FAILED',
      })
    } finally {
      signingFails = false
    }
    expect(
      await sql`select id from purchase_orders where account_id=${user.accountId}`,
    ).toHaveLength(0)
  })

  it('validates delivery identity, environment, amount, quantity, product and attachment before changing any financial facts', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    const data = snapshot(order.orderId)
    const delivery = {
      outTradeNo: data.outTradeNo,
      openid: user.loginCode,
      env: 1,
      productId: data.productId,
      quantity: 1,
      priceFen: data.goodsPrice,
      actualFen: data.goodsPrice,
      attach: order.orderId,
    }
    for (const change of [
      { env: 0 },
      { openid: 'other' },
      { quantity: 2 },
      { productId: 'other' },
      { priceFen: 1 },
      { actualFen: 1 },
      { attach: 'other' },
    ]) {
      await expect(service().receiveDelivery({ ...delivery, ...change })).rejects.toMatchObject({
        code: 'PAYMENT_NOTIFICATION_INVALID',
      })
    }
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
    await expect(
      service().getOrder((await account()).accountId, order.orderId),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
  })

  it('uses Worker fallback with one grant, retries failed delivery confirmation and tolerates late pushes', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    setProviderStatus(order.orderId, 2)
    // Other tests leave unpaid fixtures; keep this probe focused on its one reconciliation.
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)} where order_id<>${order.orderId}`
    clock = new Date(clock.getTime() + 181_000)
    const confirmationsBefore = confirmDelivery.mock.calls.length
    confirmDelivery.mockImplementationOnce(async () => {
      setProviderStatus(order.orderId, 4)
      throw new Error('Delivery confirmed upstream but HTTP reply lost')
    })
    expect(await service().processNext('worker-fixture')).toMatchObject({
      status: 'deferred',
      orderId: order.orderId,
    })
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('granted')
    const [job] = await sql<
      Array<{ completed_at: Date | null }>
    >`select completed_at from purchase_reconciliations where order_id=${order.orderId}`
    expect(job?.completed_at).toBeNull()
    clock = new Date(clock.getTime() + 121_000)
    expect(await service().processNext('worker-fixture')).toMatchObject({
      status: 'processed',
      orderId: order.orderId,
    })
    expect(confirmDelivery.mock.calls.length).toBe(confirmationsBefore + 1)
    await deliver(order.orderId, user.loginCode)
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(1)
  })

  it('rejects forged delivery bodies until an independent query confirms payment, and retries query failures without granting', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    const data = snapshot(order.orderId)
    const body = {
      outTradeNo: data.outTradeNo,
      openid: user.loginCode,
      env: 1,
      productId: data.productId,
      quantity: 1,
      priceFen: data.goodsPrice,
      actualFen: data.goodsPrice,
      attach: order.orderId,
    }
    await expect(service().receiveDelivery(body)).rejects.toMatchObject({
      code: 'PAYMENT_NOTIFICATION_INVALID',
    })
    const query = vi.spyOn(provider, 'query').mockRejectedValueOnce(new Error('Unavailable'))
    try {
      await expect(service().receiveDelivery(body)).rejects.toThrow('Unavailable')
    } finally {
      query.mockRestore()
    }
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(0)
    expect(
      await sql`select status from purchase_order_events where order_id=${order.orderId}`,
    ).toEqual([{ status: 'created' }])
    setProviderStatus(order.orderId, 2)
    await service().receiveDelivery(body)
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('granted')
  })

  it('never hides the purchase entry after a cancelled unpaid sheet and reuses its original order number', async () => {
    const user = await account()
    const original = await create(user, membershipProductIds.quarterly)
    expect((await service().listProducts(user.accountId))[0]?.purchasable).toBe(true)
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)} where order_id<>${original.orderId}`
    clock = new Date(clock.getTime() + 181_000)
    expect(await service().processNext('unpaid-recovery')).toMatchObject({
      status: 'processed',
      orderId: original.orderId,
    })
    const items = await service().listProducts(user.accountId)
    expect(items[0]).toMatchObject({ purchasable: true, reason: null })
    expect(items[1]?.purchasable).toBe(true)
    const retry = await create(user, membershipProductIds.quarterly)
    expect(retry.orderId).toBe(original.orderId)
    expect(snapshot(retry.orderId).outTradeNo).toBe(snapshot(original.orderId).outTradeNo)
    expect((await service().listProducts(user.accountId))[0]?.purchasable).toBe(true)
    await deliver(retry.orderId, user.loginCode)
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(1)
  })

  it('does not grant mismatched query results, recovers abandoned leases and caps consecutive Provider failures', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    setProviderStatus(order.orderId, 2)
    const data = snapshot(order.orderId)
    const remote = providerOrders.get(data.outTradeNo)
    if (!remote) throw new Error('Missing provider fixture')
    providerOrders.set(data.outTradeNo, { ...remote, paid_fee: 1 })
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)} where order_id<>${order.orderId}`
    await sql`update purchase_reconciliations set attempts=11,available_at=${clock},locked_by='abandoned',locked_at=${new Date(clock.getTime() - 121_000)} where order_id=${order.orderId}`
    expect(await service().processNext('worker-fixture')).toMatchObject({
      status: 'deferred',
      orderId: order.orderId,
    })
    expect((await service().getOrder(user.accountId, order.orderId)).status).toBe('created')
    clock = new Date(clock.getTime() + 3601_000)
    expect(await service().processNext('worker-fixture')).toEqual({ status: 'idle' })
    const [job] = await sql<
      Array<{ last_failure_code: string }>
    >`select last_failure_code from purchase_reconciliations where order_id=${order.orderId}`
    expect(job?.last_failure_code).toBe('RECONCILIATION_EXHAUSTED')
    await sql`update purchase_reconciliations set locked_by='last-attempt-crash',locked_at=${new Date(clock.getTime() - 121_000)},available_at=${clock} where order_id=${order.orderId}`
    expect(await service().processNext('recovery-worker')).toMatchObject({
      status: 'deferred',
      orderId: order.orderId,
    })
    const [recovered] = await sql<
      Array<{ locked_at: Date | null }>
    >`select locked_at from purchase_reconciliations where order_id=${order.orderId}`
    expect(recovered?.locked_at).toBeNull()
  })

  it('records partial refunds for admin review, deduplicates refund ids, revokes only the matching order on a full refund and ignores failed refunds', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    await deliver(order.orderId, user.loginCode)
    const second = await create(user, membershipProductIds.yearly)
    await deliver(second.orderId, user.loginCode)
    const data = snapshot(order.orderId)
    const refund = {
      outTradeNo: data.outTradeNo,
      openid: user.loginCode,
      refundId: randomUUID(),
      refundFen: 1000,
      success: true,
    }
    await service().receiveRefund({ ...refund, success: false })
    expect(await sql`select id from purchase_refunds where order_id=${order.orderId}`).toHaveLength(
      0,
    )
    await Promise.all([service().receiveRefund(refund), service().receiveRefund(refund)])
    const view = await entitlementModule
      .createWordbookEntitlementService()
      .listAccountEntitlements(admin(), user.accountId)
    expect(view.find((e) => e.purchaseOrderNo === data.outTradeNo)).toMatchObject({
      purchaseRefundNeedsReview: true,
      purchaseRefundFen: 1000,
      revokedAt: null,
    })
    await service().receiveRefund({ ...refund, refundId: randomUUID(), refundFen: 5900 })
    await deliver(order.orderId, user.loginCode)
    expect(await service().getOrder(user.accountId, order.orderId)).toMatchObject({
      status: 'closed',
      entitlement: null,
    })
    expect((await service().getOrder(user.accountId, second.orderId)).entitlement).not.toBeNull()
    const [audit] = await sql<
      Array<{ metadata: Record<string, unknown> }>
    >`select metadata from audit_logs where target_id=${user.accountId} and action='wordbookEntitlement.purchaseRefund'`
    expect(audit?.metadata).toMatchObject({
      source: 'purchase_refund',
      outTradeNo: data.outTradeNo,
      totalRefundFen: 6900,
    })
  })

  it('accepts a full refund before its delivery push and never later creates an entitlement for that order', async () => {
    const user = await account()
    const order = await create(user, fixture.smallProduct, fixture.smallBook)
    const data = snapshot(order.orderId)
    await service().receiveRefund({
      outTradeNo: data.outTradeNo,
      openid: user.loginCode,
      refundId: randomUUID(),
      refundFen: data.goodsPrice,
      success: true,
    })
    await deliver(order.orderId, user.loginCode)
    expect(await service().getOrder(user.accountId, order.orderId)).toMatchObject({
      status: 'closed',
      entitlement: null,
    })
    expect(
      await sql`select id from wordbook_entitlements where account_id=${user.accountId}`,
    ).toHaveLength(0)
  })

  it('answers refund inquiries from delivery facts without changing entitlements or trusting the supplied delivery status', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    const data = snapshot(order.orderId)
    expect(await service().refundInquiry(data.outTradeNo, data.productId)).toMatchObject({
      result_code: 0,
    })
    await deliver(order.orderId, user.loginCode)
    expect(await service().refundInquiry(data.outTradeNo, data.productId)).toMatchObject({
      result_code: 1,
      evidence: expect.stringContaining(data.outTradeNo),
    })
    expect((await service().getOrder(user.accountId, order.orderId)).entitlement).not.toBeNull()
  })

  it('keeps orders and events immutable and stores neither the login code nor plaintext subject', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.quarterly)
    const [row] =
      await sql`select row_to_json(purchase_orders) as data from purchase_orders where id=${order.orderId}`
    expect(JSON.stringify(row)).not.toContain(user.loginCode)
    expect(JSON.stringify(row)).not.toMatch(/session_key|sessionKey|appKey|loginCode/)
    await expect(
      sql`update purchase_orders set price_fen=1 where id=${order.orderId}`,
    ).rejects.toThrow('append-only')
    await expect(
      sql`delete from purchase_order_events where order_id=${order.orderId}`,
    ).rejects.toThrow('append-only')
    await expect(
      sql`update purchase_orders set subject_digest=null,protected_openid=null where id=${order.orderId}`,
    ).rejects.toThrow('append-only')
  })

  it('erases payment identities during real account finalization, retains financial history and never restores access on late delivery', async () => {
    const { createPurchaseClosureParticipant } = await import('@/modules/purchases/closure')
    const { createLearnerIdentityService } = await import('@/modules/learner-identity/service')
    const { createLearningFactsClosureParticipant } = await import(
      '@/modules/learning-facts/adapters'
    )
    const { createDrizzleLearningFactsRepository } = await import(
      '@/modules/learning-facts/repository'
    )
    const user = await account()
    const paid = await create(user, fixture.smallProduct, fixture.smallBook)
    const pending = await create(user, membershipProductIds.yearly)
    await deliver(paid.orderId, user.loginCode)
    const identity = createLearnerIdentityService({
      repository: createIsolatedLearnerRepository(sql),
      subjectDigestKey: identityKey,
      now: () => clock,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: appId, providerSubject: user.loginCode }
        },
      },
      closureParticipants: [
        createLearningFactsClosureParticipant(createDrizzleLearningFactsRepository()),
        createPurchaseClosureParticipant(() => clock),
        entitlementModule.createWordbookEntitlementClosureParticipant(() => clock),
      ],
    })
    const reauth = await identity.loginWithWechat('fresh-closure-code', 'accountClosure')
    if (reauth.purpose !== 'accountClosure') throw new Error('Missing closure proof')
    const closure = await identity.initiateClosure({
      closureReauthToken: reauth.closureReauthToken,
      confirmed: true,
      idempotencyKey: randomUUID(),
    })
    clock = new Date(clock.getTime() + 8 * 86400_000)
    expect(await identity.finalizeDueClosures(1)).toEqual({ completed: 1, deferred: 0 })
    await createPurchaseClosureParticipant(() => clock).finalize({
      accountId: user.accountId,
      closureRequestId: closure.id,
    })
    const orders = await sql`select out_trade_no,price_fen,subject_digest,protected_openid
      from purchase_orders where account_id=${user.accountId}`
    expect(orders).toHaveLength(2)
    expect(
      orders.every((row) => row.subject_digest === null && row.protected_openid === null),
    ).toBe(true)
    expect(orders.map((row) => row.out_trade_no).sort()).toEqual(
      [snapshot(paid.orderId).outTradeNo, snapshot(pending.orderId).outTradeNo].sort(),
    )
    expect(orders.map((row) => row.price_fen).sort()).toEqual([1990, 19900])
    const [closed] = await sql`select status from learner_accounts where id=${user.accountId}`
    expect(closed?.status).toBe('closed')
    expect((await service().getOrder(user.accountId, paid.orderId)).entitlement).toBeNull()
    expect(
      await sql`select id from learner_external_identities where account_id=${user.accountId}`,
    ).toHaveLength(0)
    const jobs = await sql`select completed_at,locked_at from purchase_reconciliations
      where order_id in (select id from purchase_orders where account_id=${user.accountId})`
    expect(jobs.every((job) => job.completed_at !== null && job.locked_at === null)).toBe(true)
    await Promise.all([
      deliver(pending.orderId, user.loginCode),
      deliver(pending.orderId, user.loginCode),
    ])
    const late =
      await sql`select revoked_at,revoke_reason from wordbook_entitlements where account_id=${user.accountId}`
    expect(late).toHaveLength(2)
    expect((await service().getOrder(user.accountId, pending.orderId)).badgesGranted).toEqual([])
    expect(
      await sql`select 1 from learning_reward_badges where account_id=${user.accountId}`,
    ).toHaveLength(0)
    expect(
      late.every((row) => row.revoked_at !== null && row.revoke_reason === 'accountClosed'),
    ).toBe(true)
    expect(
      await sql`select id from purchase_orders where account_id=${user.accountId} and
      (subject_digest is not null or protected_openid is not null)`,
    ).toHaveLength(0)
    const data = snapshot(pending.orderId)
    await service().receiveRefund({
      outTradeNo: data.outTradeNo,
      openid: user.loginCode,
      refundId: randomUUID(),
      refundFen: data.goodsPrice,
      success: true,
    })
    expect((await service().getOrder(user.accountId, pending.orderId)).status).toBe('closed')
    await expect(sql`update purchase_orders set subject_digest='restored',protected_openid='restored'
      where id=${pending.orderId}`).rejects.toThrow('append-only')
  })

  it('keeps late grants revoked while irreversible finalization is retried and does not query erased identities', async () => {
    const { createPurchaseClosureParticipant } = await import('@/modules/purchases/closure')
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    const closureId = randomUUID()
    await sql`update learner_accounts set status='closure_pending' where id=${user.accountId}`
    await sql`insert into learner_closure_requests
      (id,account_id,prior_status,status,scheduled_for,finalization_available_at,attempts)
      values (${closureId},${user.accountId},'active','finalizing',${clock},${clock},1)`
    await expect(sql`update purchase_orders set price_fen=1,subject_digest=null,protected_openid=null
      where id=${order.orderId}`).rejects.toThrow('append-only')
    await createPurchaseClosureParticipant(() => clock).finalize({
      accountId: user.accountId,
      closureRequestId: closureId,
    })
    // A failed neighboring Participant returns the request to pending, after erasure committed.
    await sql`update learner_closure_requests set status='pending' where id=${closureId}`
    await deliver(order.orderId, user.loginCode)
    const [entitlement] = await sql`select revoked_at,revoke_reason from wordbook_entitlements
      where account_id=${user.accountId}`
    expect(entitlement?.revoked_at).not.toBeNull()
    expect(entitlement?.revoke_reason).toBe('accountClosed')
    expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
    expect(
      await sql`select 1 from learning_reward_badges where account_id=${user.accountId}`,
    ).toHaveLength(0)
    await sql`update purchase_reconciliations set available_at=${new Date(clock.getTime() + 86400_000)}
      where order_id<>${order.orderId}`
    await sql`update purchase_reconciliations set available_at=${clock},completed_at=null
      where order_id=${order.orderId}`
    const query = vi.spyOn(provider, 'query')
    try {
      expect(await service().processNext('closure-race-worker')).toMatchObject({
        status: 'processed',
        orderId: order.orderId,
      })
      expect(query).not.toHaveBeenCalled()
    } finally {
      query.mockRestore()
    }
  })
})

describe('yearly purchase medal notification facts', () => {
  const badgeId = 'yearlyMembershipActivated'
  const facts = (accountId: string) =>
    sql`select badge_id,granted_at from learning_reward_badges where account_id=${accountId} and badge_id=${badgeId}`

  it('serializes concurrent purchase, code and operator activations with one badge and three valid periods', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    const entitlements = entitlementModule.createWordbookEntitlementService({ now: () => clock })
    const batchId = await entitlements.createRedemptionBatch(admin(), {
      name: 'Concurrent annual channels',
      purpose: 'gift',
      scope: { type: 'allPaid' },
      durationDays: 365,
      codeCount: 1,
      codesExpireAt: new Date(clock.getTime() + 86400_000),
    })
    const [code] = await sql<
      Array<{ code: string }>
    >`select code from redemption_codes where batch_id=${batchId}`
    if (!code) throw new Error('Missing concurrent annual code')
    const [, redeemed, granted] = await Promise.all([
      deliver(order.orderId, user.loginCode),
      entitlements.redeem({
        accountId: user.accountId,
        code: code.code,
        idempotencyKey: randomUUID(),
      }),
      entitlements.grantEntitlement(admin(), {
        accountId: user.accountId,
        scope: { type: 'allPaid' },
        durationDays: 365,
        reason: 'Concurrent operator activation',
      }),
    ])
    expect(typeof granted).toBe('string')
    const periods = await entitlements.listActiveEntitlements(user.accountId)
    expect(periods).toHaveLength(3)
    expect(periods[1]?.startsAt).toEqual(periods[0]?.expiresAt)
    expect(periods[2]?.startsAt).toEqual(periods[1]?.expiresAt)
    expect(await facts(user.accountId)).toHaveLength(1)
    const purchased = await service().getOrder(user.accountId, order.orderId)
    expect([...redeemed.badgesGranted, ...purchased.badgesGranted].length).toBeLessThanOrEqual(1)
  })

  it('rolls back the entitlement, medal and order marker on a failed delivery transaction and retries safely', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    const url = new URL(process.env.DATABASE_URL ?? '')
    url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
    url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
    const migrator = postgres(url.toString(), { max: 1, prepare: false })
    await migrator.unsafe(
      `create function reject_purchase_medal_audit() returns trigger language plpgsql as $$ begin if NEW.action='wordbookEntitlement.purchase' then raise exception 'Purchase medal rollback probe'; end if; return NEW; end $$`,
    )
    await migrator.unsafe(
      'create trigger reject_purchase_medal_audit before insert on audit_logs for each row execute function reject_purchase_medal_audit()',
    )
    try {
      await expect(deliver(order.orderId, user.loginCode)).rejects.toThrow()
      expect(await facts(user.accountId)).toHaveLength(0)
      expect(
        await sql`select 1 from wordbook_entitlements where account_id=${user.accountId}`,
      ).toHaveLength(0)
      expect(
        await sql`select 1 from purchase_order_events where order_id=${order.orderId} and cause in ('delivery','badge:yearlyMembershipActivated')`,
      ).toHaveLength(0)
    } finally {
      await migrator.unsafe('drop trigger reject_purchase_medal_audit on audit_logs')
      await migrator.unsafe('drop function reject_purchase_medal_audit()')
      await migrator.end()
    }
    await deliver(order.orderId, user.loginCode)
    expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([
      badgeId,
    ])
    expect(await facts(user.accountId)).toHaveLength(1)
  })

  it('persists the award from query-confirmed delivery and returns it unchanged on refresh, duplicate push, disable and refund', async () => {
    const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
    setProviderStatus(order.orderId, 2)
    clock = new Date(clock.getTime() + 6000)
    const confirmed = await service().getOrder(user.accountId, order.orderId)
    expect(confirmed.badgesGranted).toEqual([badgeId])
    const original = await facts(user.accountId)
    expect(original).toHaveLength(1)
    await Promise.all([
      deliver(order.orderId, user.loginCode),
      deliver(order.orderId, user.loginCode),
    ])
    await setBadgeEnabled(admin(), badgeId, false)
    try {
      expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([
        badgeId,
      ])
      const data = snapshot(order.orderId)
      await service().receiveRefund({
        outTradeNo: data.outTradeNo,
        openid: user.loginCode,
        refundId: randomUUID(),
        refundFen: data.goodsPrice,
        success: true,
      })
      expect(await service().getOrder(user.accountId, order.orderId)).toMatchObject({
        status: 'closed',
        entitlement: null,
        badgesGranted: [badgeId],
      })
      expect(await facts(user.accountId)).toEqual(original)
      expect(
        await sql`select 1 from purchase_order_events where order_id=${order.orderId} and cause='badge:yearlyMembershipActivated'`,
      ).toHaveLength(1)
    } finally {
      await setBadgeEnabled(admin(), badgeId, true)
    }
  })

  it('does not award for a disabled or historical delivered order, but permits a fresh renewal after re-enabling', async () => {
    const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    await setBadgeEnabled(admin(), badgeId, false)
    try {
      await deliver(order.orderId, user.loginCode)
      expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
      expect(await facts(user.accountId)).toHaveLength(0)
    } finally {
      await setBadgeEnabled(admin(), badgeId, true)
    }
    await deliver(order.orderId, user.loginCode)
    expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
    expect(await facts(user.accountId)).toHaveLength(0)
    const renewal = await create(user, membershipProductIds.yearly)
    await deliver(renewal.orderId, user.loginCode)
    expect((await service().getOrder(user.accountId, renewal.orderId)).badgesGranted).toEqual([
      badgeId,
    ])
    const original = await facts(user.accountId)
    const further = await create(user, membershipProductIds.yearly)
    await deliver(further.orderId, user.loginCode)
    expect((await service().getOrder(user.accountId, further.orderId)).badgesGranted).toEqual([])
    expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
    expect(await facts(user.accountId)).toEqual(original)
  })

  it.each(['grant', 'redemption'] as const)(
    'does not attribute a pre-existing %s medal to a later purchase order',
    async (channel) => {
      const user = await account()
      const entitlements = entitlementModule.createWordbookEntitlementService({ now: () => clock })
      if (channel === 'grant') {
        await entitlements.grantEntitlement(admin(), {
          accountId: user.accountId,
          scope: { type: 'allPaid' },
          durationDays: 365,
          reason: 'Annual membership fixture',
        })
      } else {
        const batchId = await entitlements.createRedemptionBatch(admin(), {
          name: 'Annual fixture',
          purpose: 'gift',
          scope: { type: 'allPaid' },
          durationDays: 365,
          codeCount: 1,
          codesExpireAt: new Date(clock.getTime() + 86400_000),
        })
        const [code] = await sql<
          Array<{ code: string }>
        >`select code from redemption_codes where batch_id=${batchId}`
        if (!code) throw new Error('Missing annual code')
        expect(
          (
            await entitlements.redeem({
              accountId: user.accountId,
              code: code.code,
              idempotencyKey: randomUUID(),
            })
          ).badgesGranted,
        ).toEqual([badgeId])
      }
      const original = await facts(user.accountId)
      const order = await create(user, membershipProductIds.yearly)
      await deliver(order.orderId, user.loginCode)
      expect((await service().getOrder(user.accountId, order.orderId)).badgesGranted).toEqual([])
      expect(await facts(user.accountId)).toEqual(original)
    },
  )

  it('shares the purchase award with later code and silent operator renewals', async () => {
    const user = await account()
    const order = await create(user, membershipProductIds.yearly)
    await deliver(order.orderId, user.loginCode)
    const original = await facts(user.accountId)
    const entitlements = entitlementModule.createWordbookEntitlementService({ now: () => clock })
    const batchId = await entitlements.createRedemptionBatch(admin(), {
      name: 'Renewal fixture',
      purpose: 'gift',
      scope: { type: 'allPaid' },
      durationDays: 365,
      codeCount: 1,
      codesExpireAt: new Date(clock.getTime() + 86400_000),
    })
    const [code] = await sql<
      Array<{ code: string }>
    >`select code from redemption_codes where batch_id=${batchId}`
    if (!code) throw new Error('Missing annual code')
    expect(
      (
        await entitlements.redeem({
          accountId: user.accountId,
          code: code.code,
          idempotencyKey: randomUUID(),
        })
      ).badgesGranted,
    ).toEqual([])
    expect(
      typeof (await entitlements.grantEntitlement(admin(), {
        accountId: user.accountId,
        scope: { type: 'allPaid' },
        durationDays: 365,
        reason: 'Operator renewal',
      })),
    ).toBe('string')
    expect(await facts(user.accountId)).toEqual(original)
  })

  it('lets two books share one tier without a paid order for either blocking the other', async () => {
    await withConfiguration(async (config) => {
      config.wordbookTiers[fixture.largeBook] = smallTierId
      await configure(config)
      const user = await account()
      const first = await create(user, fixture.smallProduct, fixture.smallBook)
      // A persisted paid event is the duplicate-payment gate, before entitlement delivery.
      await sql`insert into purchase_order_events(order_id,status,cause) values (${first.orderId},'paid','query')`
      expect((await service().listProducts(user.accountId, fixture.smallBook)).at(-1)?.reason).toBe(
        'pending_order',
      )
      expect(
        (await service().listProducts(user.accountId, fixture.largeBook)).at(-1),
      ).toMatchObject({ productId: fixture.smallProduct, priceFen: 1990, purchasable: true })
      const second = await create(user, fixture.smallProduct, fixture.largeBook)
      expect(second.orderId).not.toBe(first.orderId)
      await deliver(first.orderId, user.loginCode)
      await deliver(second.orderId, user.loginCode)
      const rows =
        await sql`select wordbook_id from wordbook_entitlements where account_id=${user.accountId} and scope_type='wordbook'`
      expect(rows.map((row) => row.wordbook_id).sort()).toEqual(
        [fixture.smallBook, fixture.largeBook].sort(),
      )
    })
  })

  it('keeps a fixed tier price when a replacement release has more published words', async () => {
    const user = await account()
    const before = (await service().listProducts(user.accountId, fixture.smallBook)).at(-1)
    const [release] = await sql<
      Array<{ id: string }>
    >`select id from wordbook_releases where wordbook_id=${fixture.smallBook} and status='active' and environment='local'`
    if (!release) throw new Error('No original release')
    await sql`update wordbook_releases set status='inactive' where id=${release.id}`
    const [replacement] = await sql<
      Array<{ id: string }>
    >`insert into wordbook_releases(wordbook_id,environment,version,status,activated_at,created_by_admin_user_id,activated_by_admin_user_id) values (${fixture.smallBook},'local',2,'active',now(),${fixture.adminId},${fixture.adminId}) returning id`
    if (!replacement) throw new Error('No replacement')
    try {
      await sql`insert into wordbook_release_items(release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at) select ${replacement.id},word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at from wordbook_release_items where release_id=(select id from wordbook_releases where wordbook_id=${fixture.largeBook} and environment='local' and status='active')`
      expect((await service().listProducts(user.accountId, fixture.smallBook)).at(-1)).toEqual(
        before,
      )
    } finally {
      await sql`update wordbook_releases set status='inactive' where id=${replacement.id}`
      await sql`update wordbook_releases set status='active' where id=${release.id}`
    }
  })

  it('stops selling an archived book without changing the tier item or other books', async () => {
    const user = await account()
    await sql`update wordbooks set archived_at=now() where id=${fixture.smallBook}`
    try {
      expect((await service().listProducts(user.accountId, fixture.smallBook)).at(-1)?.reason).toBe(
        'unavailable',
      )
      await expect(create(user, fixture.smallProduct, fixture.smallBook)).rejects.toMatchObject({
        code: 'PRODUCT_UNAVAILABLE',
      })
      expect(
        (await service().listProducts(user.accountId, fixture.largeBook)).at(-1)?.purchasable,
      ).toBe(true)
    } finally {
      await sql`update wordbooks set archived_at=null where id=${fixture.smallBook}`
    }
  })

  it('switches both memberships at the deadline and queries, delivers and refunds the old snapshot', async () => {
    await withConfiguration(async (config) => {
      const deadline = new Date(clock.getTime() + 60_000)
      for (const kind of ['quarterly', 'yearly'] as const) {
        config.memberships[kind].scheduledSwitch = {
          switchAt: deadline.toISOString(),
          item: {
            productId: kind === 'quarterly' ? 'membership_qtr_reg' : 'membership_year_reg',
            name: kind === 'quarterly' ? '季度会员正式价' : '年度会员正式价',
            priceFen: kind === 'quarterly' ? 9900 : 29900,
          },
        }
      }
      await configure(config)
      const oldUser = await account()
      const oldOrder = await create(oldUser, membershipProductIds.yearly)
      expect((await service().listProducts(oldUser.accountId))[1]).toMatchObject({
        productId: membershipProductIds.yearly,
        priceFen: 19900,
        regularPriceFen: 29900,
        priceSwitchAt: deadline.toISOString(),
      })
      clock = deadline
      const nextUser = await account()
      const products = await service().listProducts(nextUser.accountId)
      expect(products.map((item) => [item.productId, item.priceFen])).toEqual([
        ['membership_qtr_reg', 9900],
        ['membership_year_reg', 29900],
      ])
      expect(
        products.every((item) => !('regularPriceFen' in item) && !('priceSwitchAt' in item)),
      ).toBe(true)
      const nextOrder = await create(nextUser, 'membership_year_reg')
      expect(snapshot(nextOrder.orderId)).toMatchObject({
        productId: 'membership_year_reg',
        goodsPrice: 29900,
      })
      expect((await service().getOrder(oldUser.accountId, oldOrder.orderId)).status).toBe('created')
      await deliver(oldOrder.orderId, oldUser.loginCode)
      expect(
        (await service().getOrder(oldUser.accountId, oldOrder.orderId)).entitlement?.durationDays,
      ).toBe(365)
      expect(snapshot(oldOrder.orderId)).toMatchObject({
        productId: membershipProductIds.yearly,
        goodsPrice: 19900,
      })
      await service().receiveRefund({
        outTradeNo: snapshot(oldOrder.orderId).outTradeNo,
        openid: oldUser.loginCode,
        refundId: randomUUID(),
        refundFen: 19900,
        success: true,
      })
      expect((await service().getOrder(oldUser.accountId, oldOrder.orderId)).entitlement).toBeNull()
    })
  })

  it('switches tier items and replaces an earlier unpaid book order at the current item and price', async () => {
    await withConfiguration(async (config) => {
      const tier = config.tiers.find((entry) => entry.id === smallTierId)
      if (!tier) throw new Error('Missing small tier')
      const deadline = new Date(clock.getTime() + 60_000)
      tier.scheduledSwitch = {
        switchAt: deadline.toISOString(),
        item: { productId: 'next_wordbook_tier', name: '单本词本永久解锁新价', priceFen: 3990 },
      }
      await configure(config)
      const user = await account()
      const old = await create(user, fixture.smallProduct, fixture.smallBook)
      clock = deadline
      const otherUser = await account()
      const fresh = await create(otherUser, 'next_wordbook_tier', fixture.smallBook)
      expect(snapshot(fresh.orderId)).toMatchObject({
        productId: 'next_wordbook_tier',
        goodsPrice: 3990,
      })
      const retry = await create(user, 'next_wordbook_tier', fixture.smallBook)
      expect(retry.orderId).not.toBe(old.orderId)
      expect(snapshot(retry.orderId)).toMatchObject({
        productId: 'next_wordbook_tier',
        goodsPrice: 3990,
      })
      expect(snapshot(old.orderId)).toMatchObject({
        productId: fixture.smallProduct,
        goodsPrice: 1990,
      })
      expect((await service().getOrder(user.accountId, old.orderId)).status).toBe('created')
      await deliver(retry.orderId, user.loginCode)
      expect(
        (await service().getOrder(user.accountId, retry.orderId)).entitlement?.scope,
      ).toMatchObject({ type: 'wordbook', wordbookId: fixture.smallBook })
    })
  })

  it.each([0, 1])(
    'replaces an unpaid order after repricing the same item (provider status %i) without rebinding its key',
    async (status) => {
      await withConfiguration(async (config) => {
        const user = await account()
        const key = randomUUID()
        const old = await create(user, fixture.smallProduct, fixture.smallBook, key)
        setProviderStatus(old.orderId, status)
        const tier = config.tiers.find((entry) => entry.id === smallTierId)
        if (!tier) throw new Error('Missing tier')
        tier.currentItem.priceFen = 3990
        await configure(config)
        await expect(
          create(user, fixture.smallProduct, fixture.smallBook, key),
        ).rejects.toMatchObject({ code: 'PRODUCT_UNAVAILABLE' })
        const current = await create(user, fixture.smallProduct, fixture.smallBook)
        expect(current.orderId).not.toBe(old.orderId)
        expect(snapshot(current.orderId)).toMatchObject({
          productId: fixture.smallProduct,
          goodsPrice: 3990,
        })
        expect(snapshot(old.orderId).goodsPrice).toBe(1990)
        expect((await create(user, fixture.smallProduct, fixture.smallBook)).orderId).toBe(
          current.orderId,
        )
        expect(
          await sql`select id from purchase_orders where account_id=${user.accountId}`,
        ).toHaveLength(2)
      })
    },
  )

  it.each(['item', 'price'] as const)(
    'blocks replacement after an %s change when the old payment cannot be queried',
    async (change) => {
      await withConfiguration(async (config) => {
        const user = await account()
        const old = await create(user, fixture.smallProduct, fixture.smallBook)
        const query = vi.spyOn(provider, 'query').mockRejectedValue(new Error('Query unavailable'))
        try {
          // Re-signing a matching quote keeps the same merchant number and cannot double charge.
          expect((await create(user, fixture.smallProduct, fixture.smallBook)).orderId).toBe(
            old.orderId,
          )
          const tier = config.tiers.find((entry) => entry.id === smallTierId)
          if (!tier) throw new Error('Missing tier')
          if (change === 'price') tier.currentItem.priceFen = 3990
          else tier.currentItem.productId = 'replacement_tier'
          await configure(config)
          await expect(
            create(user, tier.currentItem.productId, fixture.smallBook),
          ).rejects.toMatchObject({ code: 'PENDING_ORDER' })
          expect(
            await sql`select id from purchase_orders where account_id=${user.accountId}`,
          ).toHaveLength(1)
          expect(snapshot(old.orderId)).toMatchObject({
            productId: fixture.smallProduct,
            goodsPrice: 1990,
          })
        } finally {
          query.mockRestore()
        }
      })
    },
  )

  it.each(['missing', 'locally_closed'] as const)(
    'does not retain an expired membership launch price when the prior order is %s',
    async (state) => {
      await withConfiguration(async (config) => {
        const deadline = new Date(clock.getTime() + 60_000)
        for (const kind of ['quarterly', 'yearly'] as const) {
          config.memberships[kind].scheduledSwitch = {
            switchAt: deadline.toISOString(),
            item: {
              productId: kind === 'quarterly' ? 'regular_quarter' : 'regular_year',
              name: kind === 'quarterly' ? '季度会员正式价' : '年度会员正式价',
              priceFen: kind === 'quarterly' ? 9900 : 29900,
            },
          }
        }
        await configure(config)
        const user = await account()
        const old = await create(user, membershipProductIds.yearly)
        clock = new Date(deadline.getTime() + 100 * 86400_000)
        providerOrders.delete(snapshot(old.orderId).outTradeNo)
        if (state === 'locally_closed') {
          expect((await service().getOrder(user.accountId, old.orderId)).status).toBe('closed')
        }
        const query =
          state === 'locally_closed'
            ? vi
                .spyOn(provider, 'query')
                .mockRejectedValue(new Error('Query unavailable after local closure'))
            : undefined
        try {
          const current = await create(user, 'regular_year')
          expect(current.orderId).not.toBe(old.orderId)
          expect(snapshot(current.orderId)).toMatchObject({
            productId: 'regular_year',
            goodsPrice: 29900,
          })
          expect(snapshot(old.orderId)).toMatchObject({
            productId: membershipProductIds.yearly,
            goodsPrice: 19900,
          })
        } finally {
          query?.mockRestore()
        }
      })
    },
  )

  it.each([2, 3, 4])(
    'keeps a prior quote with confirmed payment blocked after repricing (status %i)',
    async (status) => {
      await withConfiguration(async (config) => {
        const user = await account()
        const old = await create(user, fixture.smallProduct, fixture.smallBook)
        const tier = config.tiers.find((entry) => entry.id === smallTierId)
        if (!tier) throw new Error('Missing tier')
        tier.currentItem.priceFen = 3990
        await configure(config)
        setProviderStatus(old.orderId, status)
        await expect(create(user, fixture.smallProduct, fixture.smallBook)).rejects.toMatchObject({
          code: 'PENDING_ORDER',
        })
        expect((await service().getOrder(user.accountId, old.orderId)).status).toBe('granted')
        expect(
          await sql`select id from purchase_orders where account_id=${user.accountId}`,
        ).toHaveLength(1)
      })
    },
  )

  it('rejects a quote that changes price while the previous order is being queried', async () => {
    await withConfiguration(async (config) => {
      const user = await account()
      const old = await create(user, fixture.smallProduct, fixture.smallBook)
      const tier = config.tiers.find((entry) => entry.id === smallTierId)
      if (!tier) throw new Error('Missing tier')
      const originalQuery = provider.query.bind(provider)
      const query = vi.spyOn(provider, 'query').mockImplementation(async (...args) => {
        tier.currentItem.priceFen = 3990
        await configure(config)
        return originalQuery(...args)
      })
      try {
        await expect(create(user, fixture.smallProduct, fixture.smallBook)).rejects.toMatchObject({
          code: 'PRODUCT_UNAVAILABLE',
        })
        expect(
          await sql`select id from purchase_orders where account_id=${user.accountId}`,
        ).toHaveLength(1)
        expect(snapshot(old.orderId).goodsPrice).toBe(1990)
      } finally {
        query.mockRestore()
      }
    })
  })
})
