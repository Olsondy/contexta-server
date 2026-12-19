/** Login location resolved from the requester's IP when a Client Session is issued (ADR 0072). */
export type NetworkRegion = {
  country: string | null
  province: string | null
  city: string | null
}

const unknownRegionParts = new Set(['', '0', 'Reserved'])

function regionPart(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return unknownRegionParts.has(trimmed) ? null : trimmed
}

/**
 * Parses an ip2region result (`country|province|city|isp|iso`). The ISP and ISO code are
 * dropped; unknown or reserved ranges resolve to null.
 */
export function parseIpRegion(raw: string): NetworkRegion | null {
  const [country, province, city] = raw.split('|')
  const region = {
    country: regionPart(country),
    province: regionPart(province),
    city: regionPart(city),
  }
  return region.country || region.province || region.city ? region : null
}

/** 「广东省 深圳市」 in mainland China, the country elsewhere, null when nothing is known. */
export function formatNetworkRegion(region: NetworkRegion | null): string | null {
  if (!region) return null
  if (region.country && region.country !== '中国') return region.country
  const parts = [region.province, region.city].filter(
    (part, index, all): part is string => Boolean(part) && all.indexOf(part) === index,
  )
  if (parts.length > 0) return parts.join(' ')
  return region.country
}
