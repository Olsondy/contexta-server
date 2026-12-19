import { z } from 'zod'

export const subscriptionVendors = {
  codex: { name: 'Codex', icon: 'openai.svg', monochrome: true, baseUrl: 'http://127.0.0.1:3103' },
  agy: {
    name: 'Antigravity',
    icon: 'gemini-color.svg',
    monochrome: false,
    baseUrl: 'http://127.0.0.1:3104',
  },
} as const

export type SubscriptionVendor = keyof typeof subscriptionVendors
export const subscriptionVendorIds = Object.keys(subscriptionVendors) as SubscriptionVendor[]
export const subscriptionVendorSchema = z.enum(subscriptionVendorIds)
const recordedEngineSchema = z.object({ engine: subscriptionVendorSchema })

export function providerSubscriptionVendor(provider: {
  protocol: string
  validationSummary: Record<string, unknown> | null
}): SubscriptionVendor | undefined {
  if (provider.protocol !== 'cli-bridge') return undefined
  const summary = provider.validationSummary
  // Providers created before vendor selection recorded only the observed engine.
  return (
    subscriptionVendorSchema.safeParse(summary?.subscriptionVendor).data ??
    recordedEngineSchema.safeParse(summary?.bridge).data?.engine
  )
}

export function providerConnectionDisplayName(provider: {
  protocol: string
  displayName: string
  validationSummary: Record<string, unknown> | null
}): string {
  const legacyPrefix = 'CLI Bridge · '
  if (provider.protocol !== 'cli-bridge' || !provider.displayName.startsWith(legacyPrefix))
    return provider.displayName
  const vendor = providerSubscriptionVendor(provider)
  const account = provider.displayName.slice(legacyPrefix.length)
  return vendor ? `${subscriptionVendors[vendor].name} · ${account}` : account || '订阅'
}
