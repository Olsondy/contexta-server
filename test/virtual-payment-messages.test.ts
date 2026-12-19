import { XMLBuilder } from 'fast-xml-parser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decryptWechatMessage,
  encryptWechatMessage,
  handleWechatPaymentMessage,
  wechatMessageSignature,
} from '@/modules/purchases/messages'

const plainConfiguration = { appId: 'wx-fixture', token: 'message-token' }
const messageTime = 1796212800 * 1000
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(messageTime)
})
afterEach(() => {
  vi.restoreAllMocks()
})
const secureConfiguration = {
  ...plainConfiguration,
  encodingAesKey: Buffer.alloc(32, 11).toString('base64').replace(/=$/, ''),
}
const payload = {
  MsgType: 'event',
  Event: 'xpay_goods_deliver_notify',
  OpenId: 'learner-subject',
  FromUserName: 'wechat-official-subject',
  OutTradeNo: 'VP123456789012345678901234567890',
  Env: 1,
  GoodsInfo: {
    ProductId: 'membership_quarter',
    Quantity: 1,
    OrigPrice: 6900,
    ActualPrice: 6900,
    Attach: 'order-fixture',
  },
}
function service() {
  return {
    receiveDelivery: vi.fn().mockResolvedValue(undefined),
    receiveRefund: vi.fn().mockResolvedValue(undefined),
    refundInquiry: vi.fn().mockResolvedValue({
      result_code: 1,
      result_info: 'Delivered',
      evidence: 'Order delivered at fixture time',
    }),
  }
}
function message(value: unknown, { xml = false, secure = false } = {}) {
  const timestamp = '1796212800'
  const nonce = 'nonce-fixture'
  const text = xml
    ? new XMLBuilder({ cdataPropName: '__cdata' }).build({ xml: value })
    : JSON.stringify(value)
  const query = new URLSearchParams({ timestamp, nonce })
  if (secure) {
    const Encrypt = encryptWechatMessage(text, secureConfiguration)
    query.set('encrypt_type', 'aes')
    query.set(
      'msg_signature',
      wechatMessageSignature(plainConfiguration.token, timestamp, nonce, Encrypt),
    )
    return new Request(`https://api.example.com/wechat/messages?${query}`, {
      method: 'POST',
      body: xml ? new XMLBuilder().build({ xml: { Encrypt } }) : JSON.stringify({ Encrypt }),
    })
  }
  query.set('signature', wechatMessageSignature(plainConfiguration.token, timestamp, nonce))
  return new Request(`https://api.example.com/wechat/messages?${query}`, {
    method: 'POST',
    body: text,
  })
}

describe('WeChat virtual-payment message push', () => {
  it.each([-301_000, 301_000])(
    'rejects correctly signed but stale or future requests (%i ms)',
    async (offset) => {
      vi.mocked(Date.now).mockReturnValue(messageTime + offset)
      const runtime = service()
      const response = await handleWechatPaymentMessage(
        message(payload),
        plainConfiguration,
        runtime,
      )
      expect((await response.json()).ErrCode).toBe(1)
      expect(runtime.receiveDelivery).not.toHaveBeenCalled()
    },
  )
  it.each([
    { xml: false, secure: false },
    { xml: true, secure: false },
    { xml: false, secure: true },
    { xml: true, secure: true },
  ])('validates and delivers JSON/XML with encryption=$secure xml=$xml', async (mode) => {
    const runtime = service()
    const response = await handleWechatPaymentMessage(
      message(payload, mode),
      mode.secure ? secureConfiguration : plainConfiguration,
      runtime,
    )
    expect(await response.text()).toBe('success')
    expect(runtime.receiveDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        openid: 'learner-subject',
        outTradeNo: payload.OutTradeNo,
        env: 1,
        productId: 'membership_quarter',
        priceFen: 6900,
        actualFen: 6900,
        quantity: 1,
        attach: 'order-fixture',
      }),
    )
  })

  it('rejects bad signatures, AES AppID mismatches, malformed padding, DTDs, oversized messages and plaintext downgrades', async () => {
    const runtime = service()
    const request = message(payload)
    const badUrl = new URL(request.url)
    badUrl.searchParams.set('signature', '0'.repeat(40))
    const bad = new Request(badUrl, { method: 'POST', body: JSON.stringify(payload) })
    expect(
      (await (await handleWechatPaymentMessage(bad, plainConfiguration, runtime)).json()).ErrCode,
    ).toBe(1)
    expect(
      (
        await (
          await handleWechatPaymentMessage(message(payload), secureConfiguration, runtime)
        ).json()
      ).ErrCode,
    ).toBe(1)
    const encrypted = encryptWechatMessage('test', secureConfiguration)
    expect(() =>
      decryptWechatMessage(encrypted, { ...secureConfiguration, appId: 'wrong-app' }),
    ).toThrow()
    expect(() =>
      decryptWechatMessage(`${encrypted.slice(0, -16)}AAAAAAAAAAAAAAAA`, secureConfiguration),
    ).toThrow()
    const oversized = new Request(request.url, { method: 'POST', body: 'x'.repeat(130 * 1024) })
    expect(
      (await (await handleWechatPaymentMessage(oversized, plainConfiguration, runtime)).json())
        .ErrCode,
    ).toBe(1)
    const dtd = new Request(request.url, {
      method: 'POST',
      body: '<!DOCTYPE xml [<!ENTITY x "forged">]><xml><Event>&x;</Event></xml>',
    })
    expect(
      (await (await handleWechatPaymentMessage(dtd, plainConfiguration, runtime)).json()).ErrCode,
    ).toBe(1)
    expect(runtime.receiveDelivery).not.toHaveBeenCalled()
  })

  it('does not acknowledge failed transactions and preserves the XML response format', async () => {
    const runtime = service()
    runtime.receiveDelivery.mockRejectedValue(new Error('SQL with private data'))
    const response = await handleWechatPaymentMessage(
      message(payload, { xml: true }),
      plainConfiguration,
      runtime,
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('<ErrCode>1</ErrCode>')
  })

  it('routes refunds by OpenId and only RetCode zero means success', async () => {
    const runtime = service()
    await handleWechatPaymentMessage(
      message({
        ...payload,
        Event: 'xpay_refund_notify',
        MchOrderId: payload.OutTradeNo,
        WxRefundId: 'refund-fixture',
        RefundFee: 6900,
        RetCode: 0,
      }),
      plainConfiguration,
      runtime,
    )
    expect(runtime.receiveRefund).toHaveBeenCalledWith({
      outTradeNo: payload.OutTradeNo,
      openid: 'learner-subject',
      refundId: 'refund-fixture',
      refundFen: 6900,
      success: true,
    })
  })

  it('returns the official iOS inquiry envelope, encrypts it in secure mode, and never grants or revokes on inquiry', async () => {
    const runtime = service()
    const response = await handleWechatPaymentMessage(
      message(
        {
          ...payload,
          Event: 'xpay_subscribe_ios_refund_query_notify',
          pay_order_id: payload.OutTradeNo,
          product_id: 'membership_quarter',
        },
        { secure: true },
      ),
      secureConfiguration,
      runtime,
    )
    const encrypted = await response.json()
    expect(encrypted.MsgSignature).toBe(
      wechatMessageSignature(
        plainConfiguration.token,
        encrypted.TimeStamp,
        encrypted.Nonce,
        encrypted.Encrypt,
      ),
    )
    expect(JSON.parse(decryptWechatMessage(encrypted.Encrypt, secureConfiguration))).toMatchObject({
      ErrCode: 0,
      ErrMsg: 'success',
      IosRefundQueryResponse: { result_code: 1, evidence: expect.any(String) },
    })
    expect(runtime.receiveDelivery).not.toHaveBeenCalled()
    expect(runtime.receiveRefund).not.toHaveBeenCalled()
  })

  it.each([plainConfiguration, secureConfiguration])(
    'supports the GET verification challenge independently of POST encryption',
    async (configuration) => {
      const timestamp = '1796212800'
      const nonce = 'fixture'
      const signature = wechatMessageSignature(plainConfiguration.token, timestamp, nonce)
      const response = await handleWechatPaymentMessage(
        new Request(
          `https://api.example.com/wechat/messages?timestamp=${timestamp}&nonce=${nonce}&signature=${signature}&echostr=challenge`,
        ),
        configuration,
        service(),
      )
      expect(await response.text()).toBe('challenge')
    },
  )
})
