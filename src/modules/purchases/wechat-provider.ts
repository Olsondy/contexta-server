import 'server-only'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import {
  type PaymentEnvironment,
  type PaymentSignData,
  type ProviderOrder,
  PurchaseError,
  type VirtualPaymentProvider,
} from '@/modules/purchases/domain'

const baseResponse = z.object({ errcode: z.number().optional() })
// query_order links the official common table: order not found / order not exists.
// 268490002 ("数据不存在") is what the sandbox returns for an order the learner never
// reached the payment sheet for (observed 2026-12-21).
const orderNotExistsCodes = new Set([53100, 930563, 268490002])
const orderResponse = baseResponse.extend({
  order: z.object({
    order_id: z.string().min(1),
    status: z.number().int().min(0).max(10),
    order_fee: z.number().int().nonnegative(),
    // Unpaid and closed orders omit paid_fee (observed in sandbox 2026-12-21).
    paid_fee: z.number().int().nonnegative().optional(),
    env_type: z.number().int(),
    order_type: z.number().int(),
    wx_order_id: z.string().min(1),
    wxpay_order_id: z.string().optional(),
  }),
})

export function paymentHmac(key: string, message: string): string {
  return createHmac('sha256', key).update(message, 'utf8').digest('hex')
}

/** Credentials are selected explicitly per environment. Provider errors never retain raw data. */
export function createWechatVirtualPaymentProvider(
  configuration: {
    appId: string
    appSecret: string
    appKey: string
    environment?: PaymentEnvironment
  },
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): VirtualPaymentProvider {
  const providerFetch = options.fetch ?? fetch
  const now = options.now ?? (() => new Date())
  const env = configuration.environment === 'production' ? 0 : 1
  let token: { value: string; until: number } | undefined
  let tokenRequest: Promise<string> | undefined

  async function request(endpoint: URL | string, body?: string): Promise<unknown> {
    try {
      const response = await providerFetch(endpoint, {
        method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }),
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
        redirect: 'error',
      })
      if (!response.ok) throw new Error()
      const text = await response.text()
      if (!text && new URL(endpoint).pathname === '/xpay/notify_provide_goods') return {}
      return JSON.parse(text)
    } catch {
      throw new PurchaseError('PAYMENT_SIGNING_FAILED')
    }
  }

  async function accessToken(): Promise<string> {
    if (token && token.until > now().getTime()) return token.value
    if (tokenRequest) return tokenRequest
    tokenRequest = (async () => {
      const payload = z
        .object({ access_token: z.string().min(1), expires_in: z.number().positive() })
        .safeParse(
          await request(
            'https://api.weixin.qq.com/cgi-bin/stable_token',
            JSON.stringify({
              grant_type: 'client_credential',
              appid: configuration.appId,
              secret: configuration.appSecret,
              force_refresh: false,
            }),
          ),
        )
      if (!payload.success) throw new PurchaseError('PAYMENT_SIGNING_FAILED')
      token = {
        value: payload.data.access_token,
        until: now().getTime() + Math.max(1, payload.data.expires_in - 300) * 1000,
      }
      return token.value
    })().finally(() => {
      tokenRequest = undefined
    })
    return tokenRequest
  }

  async function call(path: string, body: Record<string, unknown>, signed: boolean) {
    const serialized = JSON.stringify(body)
    const endpoint = new URL(`https://api.weixin.qq.com${path}`)
    endpoint.searchParams.set('access_token', await accessToken())
    if (signed)
      endpoint.searchParams.set(
        'pay_sig',
        paymentHmac(configuration.appKey, `${path}&${serialized}`),
      )
    const result = await request(endpoint, serialized)
    const parsed = baseResponse.safeParse(result)
    if (
      path === '/xpay/query_order' &&
      parsed.success &&
      orderNotExistsCodes.has(parsed.data.errcode ?? 0)
    )
      return null
    if (!parsed.success || (parsed.data.errcode !== undefined && parsed.data.errcode !== 0)) {
      // Expired tokens are retried on the next bounded reconciliation; no raw URL/error escapes.
      if (parsed.success && [40001, 40014, 42001].includes(parsed.data.errcode ?? 0))
        token = undefined
      throw new PurchaseError('PAYMENT_SIGNING_FAILED')
    }
    return result
  }

  return {
    async sign(loginCode, prepare) {
      const endpoint = new URL('https://api.weixin.qq.com/sns/jscode2session')
      endpoint.searchParams.set('appid', configuration.appId)
      endpoint.searchParams.set('secret', configuration.appSecret)
      endpoint.searchParams.set('js_code', loginCode)
      endpoint.searchParams.set('grant_type', 'authorization_code')
      const session = z
        .object({
          openid: z.string().min(1),
          session_key: z.string().min(1),
          errcode: z.number().optional(),
        })
        .safeParse(await request(endpoint))
      if (!session.success || session.data.errcode)
        throw new PurchaseError('PAYMENT_SIGNING_FAILED')
      const data: PaymentSignData = await prepare(session.data.openid)
      if (data.env !== env) throw new PurchaseError('PAYMENT_SIGNING_FAILED')
      const signData = JSON.stringify(data)
      return {
        mode: 'short_series_goods',
        signData,
        paySig: paymentHmac(configuration.appKey, `requestVirtualPayment&${signData}`),
        signature: paymentHmac(session.data.session_key, signData),
      }
    },
    async query(openid, outTradeNo): Promise<ProviderOrder | null> {
      const result = await call(
        '/xpay/query_order',
        {
          openid,
          env,
          order_id: outTradeNo,
        },
        true,
      )
      if (result === null) return null
      const parsed = orderResponse.safeParse(result)
      if (!parsed.success) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
      return parsed.data.order
    },
    async confirmDelivery(outTradeNo) {
      await call('/xpay/notify_provide_goods', { env, order_id: outTradeNo }, false)
    },
  }
}
