import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  membershipProductIds,
  storeConfigurationSchema,
  wordbookProductId,
} from '@/modules/purchases/domain'
import { protectPaymentOpenid, revealPaymentOpenid } from '@/modules/purchases/openid-protection'
import {
  createWechatVirtualPaymentProvider,
  paymentHmac,
} from '@/modules/purchases/wechat-provider'

const signData = {
  offerId: 'offer-fixture',
  buyQuantity: 1 as const,
  env: 1 as const,
  currencyType: 'CNY' as const,
  productId: 'membership_quarter',
  goodsPrice: 6900,
  outTradeNo: 'VP123456789012345678901234567890',
  attach: 'order-fixture',
}

describe('WeChat virtual-payment Provider protocol', () => {
  it('refuses to sign production payment data with a sandbox-selected credential', async () => {
    const provider = createWechatVirtualPaymentProvider(
      {
        appId: 'app',
        appSecret: 'test-secret',
        appKey: 'sandbox-fixture',
      },
      {
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json({ openid: 'subject', session_key: 'ephemeral-key' })),
      },
    )
    await expect(
      provider.sign('fresh-code', async () => ({ ...signData, env: 0 })),
    ).rejects.toMatchObject({ code: 'PAYMENT_SIGNING_FAILED' })
  })
  it('matches the official HMAC test vectors', () => {
    const body =
      '{"offer_id": "12345678", "openid": "oUrsfxxxxxxxxxx", "ts": 1668136271, "zone_id": "1", "env": 0}'
    expect(paymentHmac('12345', `/wxa/game/getbalance&${body}`)).toBe(
      '11bac6388871d29c055c7d16fbe42e8d646855b666faf89b15c815218b1b23bd',
    )
    expect(paymentHmac('9hAb/NEYUlkaMBEsmFgzig==', body)).toBe(
      '42fe1d3341fb1c8bd6f5014ba735ab04eacc80a2deb3ab4669eab4700b5b6729',
    )
  })

  it('uses AppKey for paySig and only the fresh session_key for signature, without returning either key', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        openid: 'wechat-subject',
        session_key: 'ephemeral-session-key',
      }),
    )
    const provider = createWechatVirtualPaymentProvider(
      {
        appId: 'app-fixture',
        appSecret: 'secret-fixture',
        appKey: 'sandbox-key-fixture',
      },
      { fetch: mockFetch },
    )
    const prepare = vi.fn(async () => signData)
    const result = await provider.sign('fresh-login-code', prepare)
    expect(prepare).toHaveBeenCalledWith('wechat-subject')
    expect(result.signData).toBe(JSON.stringify(signData))
    expect(result.paySig).toBe(
      paymentHmac('sandbox-key-fixture', `requestVirtualPayment&${result.signData}`),
    )
    expect(result.signature).toBe(paymentHmac('ephemeral-session-key', result.signData))
    const url = new URL(String(mockFetch.mock.calls[0]?.[0]))
    expect(url.origin + url.pathname).toBe('https://api.weixin.qq.com/sns/jscode2session')
    expect(url.searchParams.get('js_code')).toBe('fresh-login-code')
    expect(JSON.stringify(result)).not.toMatch(
      /ephemeral-session-key|sandbox-key-fixture|secret-fixture|fresh-login-code|wechat-subject/,
    )
  })

  it('signs the exact query body, caches stable tokens and accepts the documented empty delivery response', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: 'server-token', expires_in: 7200 }))
      .mockResolvedValueOnce(
        Response.json({
          errcode: 0,
          order: {
            order_id: signData.outTradeNo,
            status: 2,
            order_fee: 6900,
            paid_fee: 6900,
            env_type: 2,
            order_type: 0,
            wx_order_id: 'wx-order-fixture',
          },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    const provider = createWechatVirtualPaymentProvider(
      { appId: 'app', appSecret: 'secret', appKey: 'sandbox' },
      { fetch: mockFetch },
    )
    expect((await provider.query('subject', signData.outTradeNo))?.status).toBe(2)
    const [endpoint, init] = mockFetch.mock.calls[1] ?? []
    const url = new URL(String(endpoint))
    expect(url.pathname).toBe('/xpay/query_order')
    expect(JSON.parse(String(init?.body))).toEqual({
      openid: 'subject',
      env: 1,
      order_id: signData.outTradeNo,
    })
    expect(url.searchParams.get('pay_sig')).toBe(
      createHmac('sha256', 'sandbox').update(`${url.pathname}&${init?.body}`).digest('hex'),
    )
    await provider.confirmDelivery(signData.outTradeNo)
    const confirm = new URL(String(mockFetch.mock.calls[2]?.[0]))
    expect(confirm.pathname).toBe('/xpay/notify_provide_goods')
    expect(confirm.searchParams.has('pay_sig')).toBe(false)
    expect(mockFetch).toHaveBeenCalledTimes(3)
  })

  it('reads a cancelled order without paid_fee as closed instead of failing the query', async () => {
    // Shape returned by the sandbox for a payment sheet the learner cancelled (2026-12-21).
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: 'server-token', expires_in: 7200 }))
      .mockResolvedValueOnce(
        Response.json({
          errcode: 0,
          errmsg: 'OK',
          order: {
            order_id: signData.outTradeNo,
            create_time: 1797835704,
            update_time: 1797835720,
            status: 6,
            biz_type: 2,
            order_fee: 6900,
            order_type: 0,
            ext: {},
            env_type: 2,
            wx_order_id: 'wx-order-fixture',
            sett_time: 0,
            sett_state: 0,
          },
        }),
      )
    const provider = createWechatVirtualPaymentProvider(
      { appId: 'app', appSecret: 'secret', appKey: 'sandbox' },
      { fetch: mockFetch },
    )
    const order = await provider.query('subject', signData.outTradeNo)
    expect(order?.status).toBe(6)
    expect(order?.paid_fee).toBeUndefined()
  })

  it('replaces credential-bearing transport and invalid-provider errors with stable safe errors', async () => {
    const provider = createWechatVirtualPaymentProvider(
      { appId: 'app', appSecret: 'never-log', appKey: 'never-log-appkey' },
      {
        fetch: vi
          .fn<typeof fetch>()
          .mockRejectedValue(
            new Error('https://api.weixin.qq.com/?secret=never-log&session_key=never-log-key'),
          ),
      },
    )
    await expect(provider.sign('code', async () => signData)).rejects.toMatchObject({
      code: 'PAYMENT_SIGNING_FAILED',
    })
    try {
      await provider.sign('code', async () => signData)
    } catch (error) {
      expect(JSON.stringify(error) + String(error)).not.toMatch(/never-log|https:|session_key/)
    }
  })

  it.each([53100, 930563, 268490002])(
    'maps official missing-order code %i and preserves other failures',
    async (missingCode) => {
      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ access_token: 'token', expires_in: 7200 }))
        .mockResolvedValueOnce(Response.json({ errcode: missingCode, errmsg: 'order not exists' }))
        .mockResolvedValueOnce(Response.json({ errcode: 268490003, errmsg: 'signature error' }))
        .mockResolvedValueOnce(Response.json({ errcode: -1, errmsg: 'order not exists' }))
      const provider = createWechatVirtualPaymentProvider(
        { appId: 'app', appSecret: 'secret', appKey: 'sandbox' },
        { fetch: mockFetch },
      )
      expect(await provider.query('subject', signData.outTradeNo)).toBeNull()
      await expect(provider.query('subject', signData.outTradeNo)).rejects.toMatchObject({
        code: 'PAYMENT_SIGNING_FAILED',
      })
      await expect(provider.query('subject', signData.outTradeNo)).rejects.toMatchObject({
        code: 'PAYMENT_SIGNING_FAILED',
      })
    },
  )

  it('encrypts the polling subject with an order-bound context and never stores a reusable plaintext identity', () => {
    const key = Buffer.alloc(32, 9).toString('base64')
    const protectedSubject = protectPaymentOpenid('wechat-subject', 'order-id', key)
    expect(protectedSubject).not.toContain('wechat-subject')
    expect(revealPaymentOpenid(protectedSubject, 'order-id', key)).toBe('wechat-subject')
    expect(() => revealPaymentOpenid(protectedSubject, 'other-order', key)).toThrow()
  })

  it('derives deterministic bounded item ids and defaults to no listed products', () => {
    const id = wordbookProductId('a-very-long-wordbook-code-含中文')
    expect(id).toMatch(/^[a-f0-9]{20}$/)
    expect(wordbookProductId('a-very-long-wordbook-code-含中文')).toBe(id)
    expect(wordbookProductId('different')).not.toBe(id)
    expect(
      Object.values(membershipProductIds).every((value) => /^[A-Za-z0-9_-]{1,20}$/.test(value)),
    ).toBe(true)
    expect(storeConfigurationSchema.parse({})).toMatchObject({
      memberships: {
        quarterly: {
          currentItem: { productId: membershipProductIds.quarterly, priceFen: 6900 },
          listed: false,
          scheduledSwitch: null,
        },
        yearly: {
          currentItem: { productId: membershipProductIds.yearly, priceFen: 19900 },
          listed: false,
          scheduledSwitch: null,
        },
      },
      tiers: [],
      wordbookTiers: {},
    })
  })
})
