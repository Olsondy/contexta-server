import 'server-only'
import { getServerEnvironment } from '@/config/env'
import { paymentEnvironmentAllowed } from '@/modules/purchases/domain'
import type { WechatMessageConfiguration } from '@/modules/purchases/messages'
import { createPurchaseService, type PurchaseService } from '@/modules/purchases/service'
import { createWechatVirtualPaymentProvider } from '@/modules/purchases/wechat-provider'

let service: PurchaseService | undefined

export function getPurchaseService(): PurchaseService {
  if (service) return service
  const env = getServerEnvironment()
  const environment = env.WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT
  const appKey =
    environment === 'sandbox'
      ? env.WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY
      : env.WECHAT_VIRTUAL_PAYMENT_PRODUCTION_APP_KEY
  const configured =
    env.WECHAT_VIRTUAL_PAYMENT_ENABLED &&
    paymentEnvironmentAllowed(env.APP_ENV, environment) &&
    env.WECHAT_MINI_APP_ID &&
    env.WECHAT_MINI_APP_SECRET &&
    env.WECHAT_VIRTUAL_PAYMENT_OFFER_ID &&
    appKey &&
    env.LEARNER_IDENTITY_SECRET_KEY
  service = createPurchaseService({
    provider: configured
      ? createWechatVirtualPaymentProvider({
          appId: env.WECHAT_MINI_APP_ID ?? '',
          appSecret: env.WECHAT_MINI_APP_SECRET ?? '',
          appKey: appKey ?? '',
          environment,
        })
      : null,
    appId: env.WECHAT_MINI_APP_ID ?? '',
    offerId: env.WECHAT_VIRTUAL_PAYMENT_OFFER_ID ?? '',
    identityKey: env.LEARNER_IDENTITY_SECRET_KEY ?? '',
    applicationEnvironment: env.APP_ENV,
    paymentEnvironment: environment,
  })
  return service
}

export function getWechatMessageConfiguration(): WechatMessageConfiguration | null {
  const env = getServerEnvironment()
  if (
    !env.WECHAT_VIRTUAL_PAYMENT_ENABLED ||
    !paymentEnvironmentAllowed(env.APP_ENV, env.WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT) ||
    !env.WECHAT_MESSAGE_TOKEN ||
    !env.WECHAT_MINI_APP_ID
  )
    return null
  return {
    token: env.WECHAT_MESSAGE_TOKEN,
    appId: env.WECHAT_MINI_APP_ID,
    encodingAesKey: env.WECHAT_MESSAGE_ENCODING_AES_KEY,
  }
}
