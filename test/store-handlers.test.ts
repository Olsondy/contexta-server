import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { storeProductV1Schema } from '@/modules/client-api/contracts/store'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import {
  type ClientStoreRuntime,
  handleCreateStoreOrder,
  handleStoreOrder,
  handleStoreProducts,
} from '@/modules/client-api/store-handlers'
import { PurchaseError } from '@/modules/purchases/domain'

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: logs }))
const accountId = randomUUID()
const orderId = randomUUID()
const wordbookId = randomUUID()
const product = {
  productId: 'membership_quarter',
  kind: 'quarterly',
  priceFen: 6900,
  durationDays: 90,
  purchasable: true,
  reason: null,
}
function runtime() {
  return {
    learnerIdentity: {
      authenticateAccessToken: vi.fn(async () => ({
        account: { id: accountId },
        session: { channel: 'wechat' },
      })),
      requireCapability: vi.fn(async () => {}),
    },
    purchases: {
      listProducts: vi.fn(async () => [product]),
      createOrder: vi.fn(async () => ({
        orderId,
        payment: {
          mode: 'short_series_goods',
          signData: '{"fixture":"signData-private-preview"}',
          paySig: 'a'.repeat(64),
          signature: 'b'.repeat(64),
        },
      })),
      getOrder: vi.fn(async () => ({
        orderId,
        status: 'created',
        entitlement: null,
        badgesGranted: [] as string[],
      })),
    },
  }
}
function request(
  body: unknown = { productId: 'membership_quarter', loginCode: 'sensitive-login-code' },
  key = 'purchase-idempotency-key',
) {
  return new Request('https://api.example.com/api/v1/store/orders', {
    method: 'POST',
    headers: {
      authorization: 'Bearer fixture-token',
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: JSON.stringify(body),
  })
}
beforeEach(() => {
  vi.clearAllMocks()
})

describe('Client store protocol boundaries and logging', () => {
  it.each([
    {
      ...product,
      regularPriceFen: 9900,
      priceSwitchAt: '2027-03-14T00:00:00+08:00',
    },
    { ...product, productId: 'quarter_regular', priceFen: 9900 },
    { ...product },
  ])('preserves the catalog fields supplied by the runtime: %j', async (offer) => {
    const stub = runtime()
    stub.purchases.listProducts.mockResolvedValueOnce([offer])
    const response = await handleStoreProducts(
      new Request('https://api.example.com/api/v1/store/products', {
        headers: { authorization: 'Bearer fixture-token' },
      }),
      stub as unknown as ClientStoreRuntime,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      items: [offer],
      requestId: expect.any(String),
    })
  })

  it.each([
    { regularPriceFen: 0 },
    { regularPriceFen: -1 },
    { regularPriceFen: 99.5 },
    { regularPriceFen: '9900' },
    { regularPriceFen: null },
    { priceSwitchAt: '2027-03-14' },
    { priceSwitchAt: 'not-a-date' },
    { priceSwitchAt: null },
  ])('rejects malformed optional catalog fields: %j', (fields) => {
    expect(storeProductV1Schema.safeParse({ ...product, ...fields }).success).toBe(false)
  })

  it('forwards an opaque tier item ID together with the selected wordbook', async () => {
    const stub = runtime()
    const response = await handleCreateStoreOrder(
      request({
        productId: 'tier_fixture_01',
        wordbookId,
        loginCode: 'sensitive-login-code',
      }),
      stub as unknown as ClientStoreRuntime,
    )
    expect(response.status).toBe(201)
    expect(stub.purchases.createOrder).toHaveBeenCalledWith({
      accountId,
      productId: 'tier_fixture_01',
      wordbookId,
      loginCode: 'sensitive-login-code',
      idempotencyKey: 'purchase-idempotency-key',
    })
  })

  it('authenticates a WeChat account, passes the idempotency key and returns the exact flat payment parameters without caching', async () => {
    const stub = runtime()
    const response = await withClientApiLogging((req) =>
      handleCreateStoreOrder(req, stub as unknown as ClientStoreRuntime),
    )(request())
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const body = await response.json()
    expect(body).toEqual({
      orderId,
      mode: 'short_series_goods',
      signData: '{"fixture":"signData-private-preview"}',
      paySig: 'a'.repeat(64),
      signature: 'b'.repeat(64),
      requestId: expect.any(String),
    })
    expect(stub.purchases.createOrder).toHaveBeenCalledWith({
      accountId,
      productId: 'membership_quarter',
      loginCode: 'sensitive-login-code',
      idempotencyKey: 'purchase-idempotency-key',
    })
    expect(stub.learnerIdentity.requireCapability).toHaveBeenCalledWith(accountId, 'ordinaryAccess')
    const logged = JSON.stringify(logs.info.mock.calls)
    expect(logged).not.toMatch(
      /sensitive-login-code|fixture-token|signData-private-preview|paySig|signature/,
    )
  })

  it('requires authentication and an idempotency key before calling the purchase service', async () => {
    const stub = runtime()
    const noKey = await handleCreateStoreOrder(
      request(undefined, ''),
      stub as unknown as ClientStoreRuntime,
    )
    expect((await noKey.json()).code).toBe('IDEMPOTENCY_KEY_REQUIRED')
    const unauthenticated = new Request('https://api.example.com/api/v1/store/products')
    expect(
      (await handleStoreProducts(unauthenticated, stub as unknown as ClientStoreRuntime)).status,
    ).toBe(401)
    expect(stub.purchases.createOrder).not.toHaveBeenCalled()
  })

  it('rejects client-supplied prices, environment and other unknown fields', async () => {
    const stub = runtime()
    const response = await handleCreateStoreOrder(
      request({
        productId: 'membership_quarter',
        loginCode: 'private',
        priceFen: 1,
        env: 0,
      }),
      stub as unknown as ClientStoreRuntime,
    )
    expect(response.status).toBe(422)
    expect(stub.purchases.createOrder).not.toHaveBeenCalled()
  })

  it.each([
    ['PENDING_ORDER', 409],
    ['MEMBERSHIP_ACTIVE', 409],
    ['PRODUCT_UNAVAILABLE', 409],
    ['ENTITLEMENT_ALREADY_OWNED', 409],
    ['PAYMENT_SIGNING_FAILED', 503],
  ] as const)(
    'maps %s without leaking login codes in rejected-request logs',
    async (code, status) => {
      const stub = runtime()
      stub.purchases.createOrder.mockRejectedValueOnce(new PurchaseError(code))
      const response = await withClientApiLogging((req) =>
        handleCreateStoreOrder(req, stub as unknown as ClientStoreRuntime),
      )(request())
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ code, requestId: expect.any(String) })
      expect(JSON.stringify([...logs.warn.mock.calls, ...logs.error.mock.calls])).not.toContain(
        'sensitive-login-code',
      )
    },
  )

  it('forwards only the authenticated owner and validated query/path values', async () => {
    const stub = runtime()
    const headers = { authorization: 'Bearer fixture-token' }
    expect(
      (
        await handleStoreProducts(
          new Request(`https://api.example.com/api/v1/store/products?wordbookId=${wordbookId}`, {
            headers,
          }),
          stub as unknown as ClientStoreRuntime,
        )
      ).status,
    ).toBe(200)
    expect(stub.purchases.listProducts).toHaveBeenCalledWith(accountId, wordbookId)
    const response = await handleStoreOrder(
      new Request(`https://api.example.com/api/v1/store/orders/${orderId}`, { headers }),
      orderId,
      stub as unknown as ClientStoreRuntime,
    )
    expect(await response.json()).toMatchObject({
      orderId,
      status: 'created',
      entitlement: null,
      badgesGranted: [],
    })
    expect(stub.purchases.getOrder).toHaveBeenCalledWith(accountId, orderId)
  })

  it('does not expose the store to a QQ session', async () => {
    const stub = runtime()
    stub.learnerIdentity.authenticateAccessToken.mockResolvedValueOnce({
      account: { id: accountId },
      session: { channel: 'qq' },
    })
    const response = await handleCreateStoreOrder(request(), stub as unknown as ClientStoreRuntime)
    expect(response.status).toBe(403)
    expect(stub.purchases.createOrder).not.toHaveBeenCalled()
  })
})
