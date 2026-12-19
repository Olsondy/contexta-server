import { beforeEach, describe, expect, it, vi } from 'vitest'

const configuration = vi.hoisted(() => ({
  APP_ENV: 'staging',
  WECHAT_VIRTUAL_PAYMENT_ENABLED: true,
  WECHAT_VIRTUAL_PAYMENT_ENVIRONMENT: 'sandbox',
  WECHAT_MINI_APP_ID: 'app-fixture',
  WECHAT_MINI_APP_SECRET: 'app-secret-fixture',
  WECHAT_VIRTUAL_PAYMENT_OFFER_ID: 'offer-fixture',
  WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY: 'sandbox-fixture',
  LEARNER_IDENTITY_SECRET_KEY: 'identity-fixture',
  WECHAT_MESSAGE_TOKEN: undefined as string | undefined,
}))
const boundary = vi.hoisted(() => ({
  provider: { sign: vi.fn(), query: vi.fn(), confirmDelivery: vi.fn() },
  service: { marker: 'configured-service' },
  createProvider: vi.fn(),
  createService: vi.fn(),
}))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => configuration }))
vi.mock('@/modules/purchases/wechat-provider', () => ({
  createWechatVirtualPaymentProvider: boundary.createProvider,
}))
vi.mock('@/modules/purchases/service', () => ({ createPurchaseService: boundary.createService }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  boundary.createProvider.mockReturnValue(boundary.provider)
  boundary.createService.mockReturnValue(boundary.service)
  configuration.WECHAT_MESSAGE_TOKEN = undefined
  configuration.WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY = 'sandbox-fixture'
})

describe('virtual payment runtime without message-push configuration', () => {
  it('keeps query/reconciliation credentials available when message push has no Token', async () => {
    const production = await import('@/modules/purchases/production')
    expect(production.getPurchaseService()).toBe(boundary.service)
    expect(boundary.createService).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: boundary.provider,
        paymentEnvironment: 'sandbox',
      }),
    )
    expect(production.getWechatMessageConfiguration()).toBeNull()
    expect(boundary.createProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        appKey: 'sandbox-fixture',
        environment: 'sandbox',
      }),
    )
  })

  it('still disables the payment Provider when its actual payment credential is missing', async () => {
    configuration.WECHAT_VIRTUAL_PAYMENT_SANDBOX_APP_KEY = ''
    const production = await import('@/modules/purchases/production')
    production.getPurchaseService()
    expect(boundary.createProvider).not.toHaveBeenCalled()
    expect(boundary.createService).toHaveBeenCalledWith(expect.objectContaining({ provider: null }))
  })
})
