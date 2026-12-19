import { isIPv4 } from 'node:net'

export function isPrivateNetworkHost(hostname: string): boolean {
  if (hostname === 'localhost') return true
  if (!isIPv4(hostname)) return false
  const [first = 0, second = 0] = hostname.split('.').map(Number)
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}
