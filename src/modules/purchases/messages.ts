import 'server-only'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser'
import { z } from 'zod'
import { PurchaseError } from '@/modules/purchases/domain'
import type { PurchaseService } from '@/modules/purchases/service'

export type WechatMessageConfiguration = {
  token: string
  appId: string
  encodingAesKey?: string
}
const sizeLimit = 128 * 1024
const signatureWindowMs = 5 * 60_000
const parser = new XMLParser({
  parseTagValue: false,
  ignoreAttributes: false,
  processEntities: false,
  maxNestedTags: 12,
})
const builder = new XMLBuilder({ ignoreAttributes: false })
const nonempty = z.string().min(1).max(512)
const integer = z.coerce.number().int().safe()
const envelopeSchema = z.object({ Encrypt: z.string().min(1).max(sizeLimit) })
const deliverySchema = z.object({
  OpenId: nonempty,
  OutTradeNo: nonempty,
  Env: integer,
  GoodsInfo: z.object({
    ProductId: nonempty,
    Quantity: integer,
    OrigPrice: integer,
    ActualPrice: integer,
    Attach: nonempty,
  }),
  WeChatPayInfo: z.object({ TransactionId: nonempty.optional() }).optional(),
})
const refundSchema = z.object({
  OpenId: nonempty,
  MchOrderId: nonempty,
  WxRefundId: nonempty,
  RefundFee: integer,
  RetCode: integer,
})

export function wechatMessageSignature(...parts: string[]): string {
  return createHash('sha1').update(parts.sort().join('')).digest('hex')
}

function equalSignature(expected: string, received: string | null) {
  if (
    !received ||
    !/^[a-f0-9]{40}$/.test(received) ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(received))
  )
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
}

function aesKey(configuration: WechatMessageConfiguration) {
  const raw = configuration.encodingAesKey
  if (!raw || !/^[A-Za-z0-9+/]{43}$/.test(raw))
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  const key = Buffer.from(`${raw}=`, 'base64')
  if (key.length !== 32) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  return key
}

export function decryptWechatMessage(
  encrypted: string,
  configuration: WechatMessageConfiguration,
): string {
  try {
    const key = aesKey(configuration)
    const cipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
    cipher.setAutoPadding(false)
    const padded = Buffer.concat([cipher.update(Buffer.from(encrypted, 'base64')), cipher.final()])
    const padding = padded.at(-1) ?? 0
    if (
      padding < 1 ||
      padding > 32 ||
      padded.length % 32 !== 0 ||
      !padded.subarray(-padding).every((byte) => byte === padding)
    )
      throw new Error()
    const clear = padded.subarray(0, padded.length - padding)
    if (clear.length < 20) throw new Error()
    const length = clear.readUInt32BE(16)
    if (
      length > clear.length - 20 ||
      clear.subarray(20 + length).toString('utf8') !== configuration.appId
    )
      throw new Error()
    return clear.subarray(20, 20 + length).toString('utf8')
  } catch {
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  }
}

export function encryptWechatMessage(
  message: string,
  configuration: WechatMessageConfiguration,
): string {
  const key = aesKey(configuration)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(Buffer.byteLength(message))
  const clear = Buffer.concat([
    randomBytes(16),
    length,
    Buffer.from(message),
    Buffer.from(configuration.appId),
  ])
  const padding = 32 - (clear.length % 32)
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([
    cipher.update(Buffer.concat([clear, Buffer.alloc(padding, padding)])),
    cipher.final(),
  ]).toString('base64')
}

function parseMessage(text: string): { payload: Record<string, unknown>; xml: boolean } {
  try {
    if (Buffer.byteLength(text) > sizeLimit) throw new Error()
    const xml = text.trimStart().startsWith('<')
    if (xml && (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true))
      throw new Error()
    const value: unknown = xml ? parser.parse(text) : JSON.parse(text)
    const record = z.record(z.string(), z.unknown()).parse(value)
    return { payload: xml ? z.record(z.string(), z.unknown()).parse(record.xml) : record, xml }
  } catch {
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  }
}

async function bodyText(request: Request): Promise<string> {
  if (Number(request.headers.get('content-length') ?? 0) > sizeLimit)
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  const reader = request.body?.getReader()
  if (!reader) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.byteLength
      if (size > sizeLimit) {
        await reader.cancel()
        throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
      }
      chunks.push(Buffer.from(result.value))
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    reader.releaseLock()
  }
}

/** No request or provider payload logging: callback bodies can contain identity and credentials. */
export async function handleWechatPaymentMessage(
  request: Request,
  configuration: WechatMessageConfiguration | null,
  service: Pick<PurchaseService, 'receiveDelivery' | 'receiveRefund' | 'refundInquiry'>,
): Promise<Response> {
  let xmlResponse = false
  try {
    if (!configuration?.token) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
    const query = new URL(request.url).searchParams
    const timestamp = query.get('timestamp') ?? ''
    const nonce = query.get('nonce') ?? ''
    if (
      !/^\d{1,12}$/.test(timestamp) ||
      !nonce ||
      nonce.length > 128 ||
      Math.abs(Date.now() - Number(timestamp) * 1000) > signatureWindowMs
    )
      throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
    const encryptedMode = query.get('encrypt_type') === 'aes'
    if (request.method === 'GET') {
      const echo = query.get('echostr') ?? ''
      if (encryptedMode) {
        equalSignature(
          wechatMessageSignature(configuration.token, timestamp, nonce, echo),
          query.get('msg_signature'),
        )
        return new Response(decryptWechatMessage(echo, configuration), {
          headers: { 'Cache-Control': 'no-store' },
        })
      }
      // URL verification uses token/timestamp/nonce even when POST messages use secure mode.
      equalSignature(
        wechatMessageSignature(configuration.token, timestamp, nonce),
        query.get('signature'),
      )
      return new Response(echo, { headers: { 'Cache-Control': 'no-store' } })
    }
    const outer = parseMessage(await bodyText(request))
    xmlResponse = outer.xml
    let { payload } = outer
    if (encryptedMode || 'Encrypt' in payload) {
      const encrypted = envelopeSchema.parse(payload).Encrypt
      equalSignature(
        wechatMessageSignature(configuration.token, timestamp, nonce, encrypted),
        query.get('msg_signature'),
      )
      payload = parseMessage(decryptWechatMessage(encrypted, configuration)).payload
    } else {
      // Configuring an AES key selects secure mode; do not allow a plaintext downgrade.
      if (configuration.encodingAesKey) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
      equalSignature(
        wechatMessageSignature(configuration.token, timestamp, nonce),
        query.get('signature'),
      )
    }
    if (payload.MsgType !== 'event') throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
    if (payload.Event === 'xpay_goods_deliver_notify') {
      const value = deliverySchema.parse(payload)
      await service.receiveDelivery({
        outTradeNo: value.OutTradeNo,
        openid: value.OpenId,
        env: value.Env,
        productId: value.GoodsInfo.ProductId,
        quantity: value.GoodsInfo.Quantity,
        priceFen: value.GoodsInfo.OrigPrice,
        actualFen: value.GoodsInfo.ActualPrice,
        attach: value.GoodsInfo.Attach,
        transactionId: value.WeChatPayInfo?.TransactionId,
      })
    } else if (payload.Event === 'xpay_refund_notify') {
      const value = refundSchema.parse(payload)
      await service.receiveRefund({
        outTradeNo: value.MchOrderId,
        openid: value.OpenId,
        refundId: value.WxRefundId,
        refundFen: value.RefundFee,
        success: value.RetCode === 0,
      })
    } else if (payload.Event === 'xpay_subscribe_ios_refund_query_notify') {
      const value = z.object({ pay_order_id: nonempty, product_id: nonempty }).parse(payload)
      const advice = await service.refundInquiry(value.pay_order_id, value.product_id)
      const reply = { ErrCode: 0, ErrMsg: 'success', IosRefundQueryResponse: advice }
      const clear = outer.xml ? builder.build({ xml: reply }) : JSON.stringify(reply)
      if (encryptedMode || 'Encrypt' in outer.payload) {
        const Encrypt = encryptWechatMessage(clear, configuration)
        const response = {
          Encrypt,
          MsgSignature: wechatMessageSignature(configuration.token, timestamp, nonce, Encrypt),
          TimeStamp: timestamp,
          Nonce: nonce,
        }
        return outer.xml
          ? new Response(builder.build({ xml: response }), {
              headers: { 'content-type': 'application/xml', 'Cache-Control': 'no-store' },
            })
          : Response.json(response, { headers: { 'Cache-Control': 'no-store' } })
      }
      return outer.xml
        ? new Response(clear, {
            headers: { 'content-type': 'application/xml', 'Cache-Control': 'no-store' },
          })
        : Response.json(reply, { headers: { 'Cache-Control': 'no-store' } })
    } else {
      // Other message-push events are not financial delivery facts.
      return new Response('success', { headers: { 'Cache-Control': 'no-store' } })
    }
    return new Response('success', { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    // WeChat's callback protocol uses HTTP 200 and non-zero ErrCode to request a retry.
    if (xmlResponse)
      return new Response(
        '<xml><ErrCode>1</ErrCode><ErrMsg>PAYMENT_NOTIFICATION_REJECTED</ErrMsg></xml>',
        { headers: { 'content-type': 'application/xml', 'Cache-Control': 'no-store' } },
      )
    return Response.json(
      { ErrCode: 1, ErrMsg: 'PAYMENT_NOTIFICATION_REJECTED' },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
