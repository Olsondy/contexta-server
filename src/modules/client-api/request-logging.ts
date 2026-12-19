import { logger } from '@/lib/logger'
import { createRequestId } from '@/lib/request-id'
import {
  describeClientApiError,
  diagnosticText,
  getClientApiError,
} from '@/modules/client-api/error-diagnostics'
import { clientApiErrorResponse } from '@/modules/client-api/http'

const previewLimit = 8_192

async function boundedJson(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return undefined
  const reader = body.getReader()
  const timer = setTimeout(() => {
    void reader.cancel().catch(() => {})
  }, 200)
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > previewLimit) {
        void reader.cancel().catch(() => {})
        return { omitted: 'previewTooLarge' }
      }
      chunks.push(chunk.value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return { omitted: 'previewUnavailable' }
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function selectScalars(value: unknown, keys: readonly string[]) {
  const source = record(value)
  const result: Record<string, string | number | boolean> = {}
  for (const key of keys) {
    const item = source[key]
    if (typeof item === 'string') result[key] = diagnosticText(item).slice(0, 200)
    else if (typeof item === 'number' || typeof item === 'boolean') result[key] = item
  }
  return result
}

function eventPreview(value: unknown) {
  const source = record(value)
  return {
    ...selectScalars(source, [
      'type',
      'clientEventId',
      'expectedSessionVersion',
      'questionId',
      'omitted',
    ]),
    ...(source.answer
      ? { answer: selectScalars(source.answer, ['kind', 'selectedOptionId', 'value']) }
      : {}),
  }
}

function errorResponsePreview(value: unknown) {
  const source = record(value)
  const details = record(source.details)
  return {
    ...selectScalars(source, ['code', 'message', 'requestId', 'omitted']),
    ...(source.details
      ? {
          details: {
            ...selectScalars(details, [
              'status',
              'currentVersion',
              'currentReleaseId',
              'retryAfterSeconds',
            ]),
            ...(Array.isArray(details.fields)
              ? {
                  fields: details.fields
                    .filter((field): field is string => typeof field === 'string')
                    .slice(0, 30)
                    .map(diagnosticText),
                }
              : {}),
          },
        }
      : {}),
  }
}

/** Route boundary: includes runtime construction failures and preserves handler response semantics. */
export function withClientApiLogging<T extends unknown[]>(
  handler: (request: Request, ...args: T) => Response | Promise<Response>,
) {
  return async (request: Request, ...args: T): Promise<Response> => {
    const startedAt = performance.now()
    const url = new URL(request.url)
    // Only this allowlisted JSON payload is copied. Auth bodies and uploads are never read.
    const preview =
      request.method === 'POST' &&
      /^\/api\/v1\/training-sessions\/[^/]+\/events$/u.test(url.pathname) &&
      request.headers.get('content-type')?.includes('application/json')
        ? boundedJson(request.clone().body).then(eventPreview)
        : undefined
    let response: Response
    try {
      response = await handler(request, ...args)
    } catch (error) {
      response = clientApiErrorResponse(error)
    }
    const durationMs = Math.round((performance.now() - startedAt) * 100) / 100
    const requestId = response.headers.get('x-request-id') ?? createRequestId()
    response.headers.set('x-request-id', requestId)
    const error = getClientApiError(response)
    const failed = response.status >= 400 || error !== undefined
    const entry = {
      event: 'client_api_request',
      requestId,
      request: {
        method: request.method,
        path: diagnosticText(url.pathname),
        queryKeys: [...new Set(url.searchParams.keys())].slice(0, 30).map(diagnosticText),
        contentType: request.headers.get('content-type')?.split(';')[0],
        ...(failed && preview ? { body: await preview } : {}),
      },
      response: {
        status: response.status,
        contentType: response.headers.get('content-type')?.split(';')[0],
        ...(response.status >= 400 &&
        response.headers.get('content-type')?.includes('application/json')
          ? { body: errorResponsePreview(await boundedJson(response.clone().body)) }
          : {}),
      },
      durationMs,
      ...(error !== undefined ? { error: describeClientApiError(error) } : {}),
    }
    if (response.status >= 500) logger.error(entry, 'Client API request failed')
    else if (failed) logger.warn(entry, 'Client API request rejected')
    else logger.info(entry, 'Client API request completed')
    return response
  }
}
