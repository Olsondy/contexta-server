import Image from 'next/image'
import { cn } from '@/lib/utils'
import {
  type SubscriptionVendor,
  subscriptionVendors,
} from '@/modules/content/generation/subscription-vendors'

export function SubscriptionVendorLogo({
  vendor,
  size = 24,
}: {
  vendor: SubscriptionVendor
  size?: 16 | 24
}) {
  return (
    <Image
      src={`/provider-icons/${subscriptionVendors[vendor].icon}`}
      alt=""
      width={size}
      height={size}
      className={cn('shrink-0', subscriptionVendors[vendor].monochrome && 'dark:invert')}
    />
  )
}

export function ContentModelLabel({
  vendor,
  label,
}: {
  vendor?: SubscriptionVendor
  label: string
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {vendor ? <SubscriptionVendorLogo vendor={vendor} size={16} /> : null}
      <span className="truncate">{label}</span>
    </span>
  )
}

export function contentModelOptionLabel(model: {
  providerDisplayName: string
  modelDisplayName: string
  subscriptionVendor?: SubscriptionVendor
}): string {
  const vendor = model.subscriptionVendor && subscriptionVendors[model.subscriptionVendor].name
  const prefix = vendor && !model.providerDisplayName.startsWith(vendor) ? `${vendor} · ` : ''
  return `${prefix}${model.providerDisplayName} · ${model.modelDisplayName}`
}
