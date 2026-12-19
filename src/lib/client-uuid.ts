/**
 * A v4 UUID in the browser. `crypto.randomUUID` only exists in secure contexts (HTTPS, localhost),
 * so the admin opened over plain HTTP on a LAN address falls back to `crypto.getRandomValues`,
 * which every context provides. Used for idempotency keys and local IDs.
 */
export function randomUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  // Version 4 in the 13th digit, the RFC 4122 variant (8, 9, a or b) in the 17th.
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`
}
