import type { LoginIdentityProvider } from '@/modules/learner-identity/contracts'

export type ResolvedProviderIdentity = {
  provider: LoginIdentityProvider
  providerAppId: string
  providerSubject: string
}

/**
 * Provider credentials such as WeChat session_key stay inside the adapter call.
 * The adapter returns only the stable subject needed by the identity service.
 */
export interface WechatIdentityAdapter {
  resolveIdentity(
    authorizationCode: string,
  ): Promise<ResolvedProviderIdentity & { provider: 'wechat' }>
}

export interface QqIdentityAdapter {
  resolveIdentity(input: {
    authorizationCode: string
    callbackContext: string
  }): Promise<ResolvedProviderIdentity & { provider: 'qq' }>
}

export interface WechatPhoneAdapter {
  resolvePhoneNumber(authorizationCode: string): Promise<{ e164PhoneNumber: string }>
}

export type LearnerProviderFailureCode = 'REJECTED' | 'UNAVAILABLE' | 'INVALID_RESPONSE'

export class LearnerProviderError extends Error {
  constructor(readonly code: LearnerProviderFailureCode) {
    super('外部身份认证失败')
    this.name = 'LearnerProviderError'
  }
}
