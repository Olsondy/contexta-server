import { ZodError } from 'zod'
import { redactSensitiveData } from '@/lib/redaction'

const responseErrors = new WeakMap<Response, unknown>()

export function rememberClientApiError(response: Response, error: unknown) {
  responseErrors.set(response, error)
}

export function getClientApiError(response: Response): unknown {
  return responseErrors.get(response)
}

export function diagnosticText(value: string): string {
  const withoutCredentials = value
    .replace(/\b(?:https?|postgres(?:ql)?):\/\/[^\s)]+/giu, '[REDACTED_URL]')
    .replace(
      /\b(?:password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie|session[_-]?key|code|state)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '[REDACTED_CREDENTIAL]',
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, '[REDACTED_EMAIL]')
  return String(redactSensitiveData(withoutCredentials).value).slice(0, 2_000)
}

/** Only diagnostic fields are selected; never serialize database queries, params or details. */
export function describeClientApiError(
  error: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: 'NonErrorThrown', valueType: typeof error }
  if (seen.has(error) || depth >= 4) return { name: 'CauseChainTruncated' }
  seen.add(error)
  const databaseCode =
    'code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
      ? error.code
      : undefined
  const queryWrapper = 'query' in error || error.message.startsWith('Failed query:')
  const result: Record<string, unknown> = {
    name: diagnosticText(error.name),
    message:
      error instanceof ZodError
        ? 'Schema validation failed'
        : queryWrapper
          ? 'Database query failed (SQL and parameters omitted)'
          : diagnosticText(
              databaseCode
                ? error.message.replace(/"[^"]*"|'[^']*'/gu, '[REDACTED]')
                : error.message,
            ),
  }
  if ('code' in error && typeof error.code === 'string')
    result.errorCode = diagnosticText(error.code)
  if (error instanceof ZodError) {
    result.issues = error.issues.slice(0, 30).map((issue) => ({
      path: issue.path.map(String).map(diagnosticText).join('.'),
      code: issue.code,
      ...('expected' in issue ? { expected: issue.expected } : {}),
    }))
  }
  if (
    'details' in error &&
    error.details &&
    typeof error.details === 'object' &&
    'fields' in error.details &&
    Array.isArray(error.details.fields)
  ) {
    result.fields = error.details.fields
      .filter((field): field is string => typeof field === 'string')
      .slice(0, 30)
      .map(diagnosticText)
  }
  if (databaseCode) {
    for (const key of ['schema', 'table', 'column', 'constraint', 'routine'] as const) {
      const value: unknown = Reflect.get(error, key)
      if (typeof value === 'string') result[key] = diagnosticText(value)
    }
  }
  // Exclude the stack's message preamble, which can contain SQL and raw validation input.
  result.frames = error.stack
    ?.split('\n')
    .filter((line) => /^\s+at /u.test(line))
    .slice(0, 12)
    .map(diagnosticText)
  if (error.cause !== undefined) result.cause = describeClientApiError(error.cause, depth + 1, seen)
  return result
}
