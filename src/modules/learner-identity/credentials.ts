import { createHmac, randomBytes } from 'node:crypto'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'

const credentialDigestContext = 'contexta:learner-client-credential-digest:v1'

function credentialKey(rawKey: string): Buffer {
  const key = Buffer.from(rawKey, 'base64')
  if (key.length !== 32) {
    throw new LearnerIdentityError('学习者凭证保护密钥配置无效', 'INVALID_INPUT')
  }
  return key
}

export function createOpaqueCredential(): string {
  return randomBytes(32).toString('base64url')
}

export function digestClientCredential(credential: string, rawKey: string): string {
  return createHmac('sha256', credentialKey(rawKey))
    .update(credentialDigestContext)
    .update('\0')
    .update(credential)
    .digest('hex')
}

export function deriveRotatedCredential(
  input: {
    sourceCredential: string
    sessionId: string
    rotation: number
    kind: 'access' | 'refresh'
  },
  rawKey: string,
): string {
  return createHmac('sha256', credentialKey(rawKey))
    .update('contexta:learner-client-credential-rotation:v1')
    .update('\0')
    .update(input.kind)
    .update('\0')
    .update(input.sessionId)
    .update('\0')
    .update(String(input.rotation))
    .update('\0')
    .update(input.sourceCredential)
    .digest('base64url')
}
