import 'server-only'
import { z } from 'zod'
import { logger } from '@/lib/logger'
import {
  finishContentUpload,
  getPushedUpload,
  signContentUploadPart,
  startPushedUpload,
} from './import-service'
import { ContentUploadError } from './multipart'
import { ContentPushError, maxPushRequestBytes } from './push-contracts'
import { authenticateContentPush } from './push-receiver'

type Operation = 'ping' | 'create' | { id: string; action: 'status' | 'part' | 'complete' }

class BodyTooLarge extends Error {}

async function boundedBody(request: Request) {
  if (Number(request.headers.get('content-length')) > maxPushRequestBytes) throw new BodyTooLarge()
  if (!request.body) return Buffer.alloc(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.length
      if (size > maxPushRequestBytes) {
        await reader.cancel()
        throw new BodyTooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

const noStore = { 'Cache-Control': 'no-store' }

export async function handlePushRequest(request: Request, operation: Operation) {
  try {
    const bytes = await boundedBody(request)
    const { actor, owner } = await authenticateContentPush(request, bytes)
    let result: unknown
    if (operation === 'ping') result = { ok: true }
    else if (operation === 'create')
      result = await startPushedUpload(JSON.parse(bytes.toString('utf8')), actor, owner)
    else if (operation.action === 'part') {
      const body = z
        .strictObject({ part: z.number().int().min(1).max(10000) })
        .parse(JSON.parse(bytes.toString('utf8')))
      const part = await signContentUploadPart(operation.id, body.part, actor, owner)
      result = { url: part.url }
    } else if (operation.action === 'complete')
      result = await finishContentUpload(operation.id, actor, owner)
    else result = await getPushedUpload(operation.id, actor, owner)
    return Response.json(result, { headers: noStore })
  } catch (error) {
    const code =
      error instanceof ContentPushError
        ? error.code
        : error instanceof z.ZodError ||
            error instanceof SyntaxError ||
            error instanceof ContentUploadError
          ? 'invalid'
          : 'unavailable'
    const status =
      error instanceof BodyTooLarge
        ? 413
        : code === 'authentication' || code === 'expired_signature'
          ? 401
          : code === 'replay'
            ? 409
            : code === 'not_found'
              ? 404
              : code === 'unavailable'
                ? 503
                : 400
    if (status === 503) {
      logger.warn(
        {
          operation: typeof operation === 'string' ? operation : operation.action,
          name: error instanceof Error ? error.name : 'UnknownError',
        },
        'Content push receiver unavailable',
      )
    }
    return Response.json({ code: status === 413 ? 'invalid' : code }, { status, headers: noStore })
  }
}
