/**
 * Recursive redaction shared by persisted traces and audit metadata views. Credentials,
 * hidden reasoning, vendor metadata and full mainland phone numbers never leave the server.
 */
const bearerPattern = /\bBearer\s+[A-Za-z0-9._~+/=-]+/giu
const phonePattern = /(?<!\d)1[3-9]\d{9}(?!\d)/gu

function isSensitiveKey(key: string) {
  const normalized = key.replaceAll(/[_-]/gu, '').toLowerCase()
  return (
    [
      'authorization',
      'cookie',
      'setcookie',
      'apikey',
      'accesstoken',
      'refreshtoken',
      'idtoken',
      'sessiontoken',
      'authtoken',
      'password',
      'secret',
      'secretkey',
      'clientsecret',
      'privatekey',
      'credential',
      'credentials',
      'reasoning',
      'reasoningtext',
      'thinking',
      'chainofthought',
      'providermetadata',
      'headers',
      'stack',
    ].includes(normalized) ||
    normalized.startsWith('encrypted') ||
    normalized.endsWith('apikey') ||
    normalized.endsWith('credential') ||
    normalized.endsWith('credentials') ||
    normalized.endsWith('clientsecret') ||
    normalized.endsWith('privatekey')
  )
}

function sanitizeValue(
  value: unknown,
  path: string,
  redactions: string[],
  seen: WeakSet<object>,
): unknown {
  if (value === undefined) return null
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') {
    let sanitized = value.replace(bearerPattern, 'Bearer [REDACTED]')
    sanitized = sanitized.replace(
      phonePattern,
      (phone) => `${phone.slice(0, 3)}****${phone.slice(-4)}`,
    )
    if (sanitized !== value) redactions.push(path)
    return sanitized
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    redactions.push(path)
    return '[OMITTED_NON_DATA]'
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeValue(value.message, `${path}.message`, redactions, seen),
    }
  }
  if (typeof value !== 'object') return String(value)
  if (seen.has(value)) {
    redactions.push(path)
    return '[OMITTED_CIRCULAR_REFERENCE]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    const result = value.map((item, index) =>
      sanitizeValue(item, `${path}[${index}]`, redactions, seen),
    )
    seen.delete(value)
    return result
  }
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key
    if (isSensitiveKey(key)) {
      result[key] = '[REDACTED]'
      redactions.push(childPath)
      continue
    }
    result[key] = sanitizeValue(item, childPath, redactions, seen)
  }
  seen.delete(value)
  return result
}

export function redactSensitiveData(value: unknown): { value: unknown; redactions: string[] } {
  const redactions: string[] = []
  const redacted = sanitizeValue(value, '$', redactions, new WeakSet())
  return { value: redacted, redactions: [...new Set(redactions)] }
}
