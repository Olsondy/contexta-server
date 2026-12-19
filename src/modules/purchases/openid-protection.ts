import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { PurchaseError } from '@/modules/purchases/domain'

function key(master: string) {
  const bytes = Buffer.from(master, 'base64')
  if (bytes.length !== 32) throw new PurchaseError('PRODUCT_UNAVAILABLE')
  return createHmac('sha256', bytes).update('contexta:purchase-openid-key:v1').digest()
}

export function protectPaymentOpenid(openid: string, orderId: string, master: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(master), iv)
  cipher.setAAD(Buffer.from(`contexta:purchase-openid:v1:${orderId}`))
  const encrypted = Buffer.concat([cipher.update(openid, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.')
}

export function revealPaymentOpenid(envelope: string, orderId: string, master: string): string {
  try {
    const parts = envelope.split('.')
    if (parts.length !== 3) throw new Error()
    const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64url'))
    if (!iv || !tag || !ciphertext || iv.length !== 12 || tag.length !== 16) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', key(master), iv)
    decipher.setAAD(Buffer.from(`contexta:purchase-openid:v1:${orderId}`))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  }
}
