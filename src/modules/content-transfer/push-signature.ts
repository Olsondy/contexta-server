import 'server-only'
import { createHash, createPublicKey, type KeyObject, randomUUID, sign, verify } from 'node:crypto'
import { z } from 'zod'
import { ContentPushError, pushWindowSeconds } from './push-contracts'

const headers = {
  key: 'x-ctxa-key',
  timestamp: 'x-ctxa-time',
  nonce: 'x-ctxa-nonce',
  target: 'x-ctxa-target',
  signature: 'x-ctxa-signature',
}

export function pushOrigin(value: string, test = false) {
  try {
    const url = new URL(value)
    if (
      (url.protocol !== 'https:' &&
        !(test && url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      !/^https?:\/\/[^/?#@\\\s]+\/?$/iu.test(value)
    )
      throw new Error('invalid origin')
    return url.origin
  } catch {
    throw new ContentPushError('target')
  }
}

export function signedPartUrl(value: string, test: boolean) {
  try {
    const url = new URL(value)
    pushOrigin(url.origin, test)
    if (url.username || url.password || url.hash) throw new Error('invalid URL')
    return url.href
  } catch {
    throw new ContentPushError('target')
  }
}

export function decodePushPublicKey(value: string) {
  try {
    const trimmed = value.trim()
    const key = trimmed.startsWith('-----BEGIN PUBLIC KEY-----')
      ? createPublicKey(trimmed)
      : createPublicKey({ key: Buffer.from(trimmed, 'base64url'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('wrong key type')
    const der = key.export({ type: 'spki', format: 'der' })
    return { key, publicKey: der.toString('base64url'), fingerprint: sha256(der) }
  } catch {
    throw new ContentPushError('public_key')
  }
}

function sha256(value: Uint8Array | string) {
  return createHash('sha256').update(value).digest('hex')
}

type SignatureFields = {
  method: string
  path: string
  target: string
  fingerprint: string
  body: Uint8Array | string
  timestamp: number
  nonce: string
}

export function pushRequestPath(url: URL) {
  const path = url.pathname + url.search
  return !url.search && url.href.endsWith('?') ? `${path}?` : path
}

export function canonicalPushRequest(fields: SignatureFields) {
  return JSON.stringify([
    'contexta-content-transfer.v1',
    fields.method,
    fields.path,
    fields.target,
    sha256(fields.body),
    fields.timestamp,
    fields.nonce,
    fields.fingerprint,
  ])
}

export function signPushRequest(
  key: KeyObject,
  fields: Omit<SignatureFields, 'timestamp' | 'nonce'> & { timestamp?: number; nonce?: string },
) {
  const timestamp = fields.timestamp ?? Math.floor(Date.now() / 1000)
  const nonce = fields.nonce ?? randomUUID()
  return {
    [headers.key]: fields.fingerprint,
    [headers.timestamp]: String(timestamp),
    [headers.nonce]: nonce,
    [headers.target]: fields.target,
    [headers.signature]: sign(
      null,
      Buffer.from(canonicalPushRequest({ ...fields, timestamp, nonce })),
      key,
    ).toString('base64url'),
  }
}

export function readPushSignature(
  request: Request,
  body: Uint8Array,
  target: string,
  now = new Date(),
) {
  const fingerprint = request.headers.get(headers.key)
  const nonce = request.headers.get(headers.nonce)
  const rawTime = request.headers.get(headers.timestamp) ?? ''
  const signature = request.headers.get(headers.signature) ?? ''
  if (
    !fingerprint ||
    !/^[a-f0-9]{64}$/u.test(fingerprint) ||
    !nonce ||
    !z.uuid().safeParse(nonce).success ||
    nonce !== nonce.toLowerCase() ||
    !/^\d{1,12}$/u.test(rawTime) ||
    !/^[a-zA-Z0-9_-]{86}$/u.test(signature)
  )
    throw new ContentPushError('authentication')
  const timestamp = Number(rawTime)
  if (
    String(timestamp) !== rawTime ||
    Math.abs(timestamp - Math.floor(+now / 1000)) > pushWindowSeconds
  )
    throw new ContentPushError('expired_signature')
  if (request.headers.get(headers.target) !== target) throw new ContentPushError('target')
  const url = new URL(request.url)
  const message = canonicalPushRequest({
    method: request.method,
    path: pushRequestPath(url),
    target,
    body,
    fingerprint,
    nonce,
    timestamp,
  })
  return {
    fingerprint,
    nonce,
    expiresAt: new Date((timestamp + pushWindowSeconds + 1) * 1000),
    verifies(publicKey: string) {
      return verify(
        null,
        Buffer.from(message),
        decodePushPublicKey(publicKey).key,
        Buffer.from(signature, 'base64url'),
      )
    },
  }
}
