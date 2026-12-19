import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'

const phonePattern = /^\+[1-9]\d{7,14}$/u

function masterKey(rawKey: string): Buffer {
  const key = Buffer.from(rawKey, 'base64')
  if (key.length !== 32) {
    throw new LearnerIdentityError('学习者身份保护密钥配置无效', 'INVALID_INPUT')
  }
  return key
}

function encryptionKey(rawKey: string): Buffer {
  return createHmac('sha256', masterKey(rawKey))
    .update('contexta:learner-phone-encryption-key:v1')
    .digest()
}

export function normalizeE164PhoneNumber(rawPhoneNumber: string): string {
  const phoneNumber = rawPhoneNumber.trim()
  if (!phonePattern.test(phoneNumber)) {
    throw new LearnerIdentityError('手机号验证结果无效', 'AUTHENTICATION_FAILED')
  }
  return phoneNumber
}

export function digestPhoneNumber(phoneNumber: string, rawKey: string): string {
  return createHmac('sha256', masterKey(rawKey))
    .update('contexta:learner-phone-digest:v1')
    .update('\0')
    .update(phoneNumber)
    .digest('hex')
}

export function encryptPhoneNumber(phoneNumber: string, rawKey: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(rawKey), iv)
  cipher.setAAD(Buffer.from('contexta:learner-phone:v1', 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(phoneNumber, 'utf8'), cipher.final()])
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.')
}

export function phoneNumberHint(phoneNumber: string): string {
  return `尾号 ${phoneNumber.slice(-4)}`
}
