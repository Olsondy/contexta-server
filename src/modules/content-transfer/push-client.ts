import 'server-only'
import type { KeyObject } from 'node:crypto'
import { getServerEnvironment } from '@/config/env'
import { ContentPushError, pushApiPath, pushErrorMessages } from './push-contracts'
import { pushOrigin, pushRequestPath, signPushRequest } from './push-signature'

export type PushSigner = { key: KeyObject; fingerprint: string }

export async function requestContentPush(
  target: string,
  signer: PushSigner,
  method: 'GET' | 'POST',
  endpoint: string,
  document?: unknown,
) {
  const origin = pushOrigin(target, getServerEnvironment().APP_ENV === 'test')
  const url = new URL(pushApiPath + endpoint, origin)
  const body = document === undefined ? '' : JSON.stringify(document)
  try {
    const response = await fetch(url, {
      method,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        ...signPushRequest(signer.key, {
          method,
          path: pushRequestPath(url),
          target: origin,
          fingerprint: signer.fingerprint,
          body,
        }),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 404) {
      await response.body?.cancel()
      throw new ContentPushError(endpoint === '/ping' ? 'unavailable' : 'not_found')
    }
    const chunks: Uint8Array[] = []
    let size = 0
    if (response.body) {
      const stream = response.body.getReader()
      try {
        for (;;) {
          const { value, done } = await stream.read()
          if (done) break
          size += value.length
          if (size > 128 * 1024) {
            await stream.cancel()
            throw new ContentPushError('unavailable')
          }
          chunks.push(value)
        }
      } finally {
        stream.releaseLock()
      }
    }
    const result: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (response.ok) return result
    const code = result && typeof result === 'object' && 'code' in result ? result.code : null
    if (typeof code === 'string' && Object.hasOwn(pushErrorMessages, code))
      throw new ContentPushError(code as keyof typeof pushErrorMessages)
    throw new ContentPushError('unavailable')
  } catch (error) {
    if (error instanceof ContentPushError) throw error
    throw new ContentPushError('unavailable')
  }
}
