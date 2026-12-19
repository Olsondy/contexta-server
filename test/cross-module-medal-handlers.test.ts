import { describe, expect, it, vi } from 'vitest'
import {
  type ClientEntitlementRuntime,
  handleRedeemCode,
} from '@/modules/client-api/entitlement-handlers'
import { generateClientApiFixtureDocument } from '@/modules/client-api/fixtures'
import { type ClientStoreRuntime, handleStoreOrder } from '@/modules/client-api/store-handlers'

describe('cross-module medal HTTP responses', () => {
  it('publishes version 12.10.0 and keeps challenge success payloads free of medal fields', () => {
    const document = generateClientApiFixtureDocument()
    expect(document.clientApiVersion).toBe('12.10.0')
    const challengeFixtures = document.fixtures.filter((fixture) =>
      /challenge/i.test(fixture.operationId),
    )
    expect(challengeFixtures.length).toBeGreaterThan(0)
    for (const fixture of challengeFixtures)
      expect(fixture.body).not.toHaveProperty('badgesGranted')
  })

  it.each([{ badgesGranted: ['yearlyMembershipActivated'] }, { badgesGranted: [] }])(
    'returns the code redemption result for $badgesGranted without leaking internal fields',
    async ({ badgesGranted }) => {
      const redeem = vi.fn(async () => ({
        entitlementId: 'entitlement-fixture',
        scope: { type: 'allPaid' as const },
        wordbookName: null,
        startsAt: new Date('2026-12-13T00:00:00Z'),
        expiresAt: new Date('2027-12-13T00:00:00Z'),
        source: 'redemption' as const,
        createdAt: new Date('2026-12-13T00:00:00Z'),
        badgesGranted,
      }))
      const runtime = {
        learnerIdentity: {
          authenticateAccessToken: vi.fn(async () => ({ account: { id: 'account-fixture' } })),
          requireCapability: vi.fn(async () => {}),
        },
        entitlements: { redeem },
      } as unknown as ClientEntitlementRuntime
      const response = await handleRedeemCode(
        new Request('https://api.example.test/api/v1/me/entitlements/redemptions', {
          method: 'POST',
          headers: {
            authorization: 'Bearer fixture',
            'idempotency-key': 'fixture-key',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ code: 'ABCDABCDABCD' }),
        }),
        runtime,
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      const body = await response.json()
      expect(body.badgesGranted).toEqual(badgesGranted)
      expect(body.entitlement.durationDays).toBe(365)
      expect(body.entitlement).not.toHaveProperty('badgesGranted')
      expect(body.entitlement).not.toHaveProperty('createdAt')
      expect(redeem).toHaveBeenCalledWith({
        accountId: 'account-fixture',
        code: 'ABCDABCDABCD',
        idempotencyKey: 'fixture-key',
      })
    },
  )

  it('retains the order-scoped medal result on repeated HTTP reads', async () => {
    const orderId = '20000000-0000-4000-8000-0000000000f2'
    const fixture = generateClientApiFixtureDocument().fixtures.find(
      (entry) => entry.name === 'store-order-yearly-membership-medal',
    )
    if (!fixture) throw new Error('Missing yearly order fixture')
    const { requestId: _requestId, ...order } = fixture.body
    const getOrder = vi.fn(async () => order)
    const runtime = {
      learnerIdentity: {
        authenticateAccessToken: vi.fn(async () => ({
          account: { id: 'account-fixture' },
          session: { channel: 'wechat' },
        })),
        requireCapability: vi.fn(async () => {}),
      },
      purchases: { getOrder },
    } as unknown as ClientStoreRuntime
    for (let i = 0; i < 2; i++) {
      const response = await handleStoreOrder(
        new Request(`https://api.example.test/api/v1/store/orders/${orderId}`, {
          headers: { authorization: 'Bearer fixture' },
        }),
        orderId,
        runtime,
      )
      expect(response.status).toBe(200)
      expect((await response.json()).badgesGranted).toEqual(['yearlyMembershipActivated'])
    }
    expect(getOrder).toHaveBeenCalledWith('account-fixture', orderId)
  })
})
