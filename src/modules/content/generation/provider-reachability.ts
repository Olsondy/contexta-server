import { APICallError } from 'ai'

// Connection-phase failures: the request was never sent, so the Provider spent nothing.
// A reset or closed socket is left out because it can happen after the request was sent.
const UNREACHABLE_CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
])

function connectionErrorCodes(error: unknown, depth = 0): string[] {
  if (!error || typeof error !== 'object' || depth > 4) return []
  const record = error as { code?: unknown; cause?: unknown; errors?: unknown }
  return [
    ...(typeof record.code === 'string' ? [record.code] : []),
    ...connectionErrorCodes(record.cause, depth + 1),
    ...(Array.isArray(record.errors)
      ? record.errors.flatMap((item) => connectionErrorCodes(item, depth + 1))
      : []),
  ]
}

/** Whether a failed call could not connect to the Provider at all. */
export function isProviderUnreachableError(error: unknown): boolean {
  // The AI SDK reports a failed fetch as an APICallError without a status; a direct fetch
  // throws the TypeError itself. Either way the connection-phase code sits in the cause chain.
  const fetchFailure =
    (APICallError.isInstance(error) && error.statusCode === undefined) || error instanceof TypeError
  return (
    fetchFailure &&
    connectionErrorCodes(error).some((code) => UNREACHABLE_CONNECTION_CODES.has(code))
  )
}
