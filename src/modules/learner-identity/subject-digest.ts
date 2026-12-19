import { createHmac } from 'node:crypto'
import type { LoginIdentityProvider } from '@/modules/learner-identity/contracts'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'

const digestContext = 'contexta:learner-provider-subject:v1'

function digestKey(rawKey: string): Buffer {
  const key = Buffer.from(rawKey, 'base64')
  if (key.length !== 32) {
    throw new LearnerIdentityError('学习者身份保护密钥配置无效', 'INVALID_INPUT')
  }
  return key
}

export function digestProviderSubject(
  input: {
    provider: LoginIdentityProvider
    providerAppId: string
    providerSubject: string
  },
  rawKey: string,
): string {
  return createHmac('sha256', digestKey(rawKey))
    .update(digestContext)
    .update('\0')
    .update(input.provider)
    .update('\0')
    .update(input.providerAppId)
    .update('\0')
    .update(input.providerSubject)
    .digest('hex')
}
