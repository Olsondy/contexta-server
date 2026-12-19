import { unstable_rethrow } from 'next/navigation'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import {
  AudioMediaValidationError,
  referenceAudioMaxBytes,
} from '@/modules/content/tts/audio-validation'
import { readBoundedBody } from '@/modules/content/tts/cloud-speech-provider'
import { loadTtsReference, uploadTtsReference } from '@/modules/content/tts/reference-audio'

export const runtime = 'nodejs'
export async function POST(request: Request) {
  // This cookie-authenticated upload must originate from our own application.
  const environment = getServerEnvironment()
  const configuredOrigin = new URL(environment.BETTER_AUTH_URL).origin
  const allowedOrigins = new Set([configuredOrigin])
  if (environment.APP_ENV === 'local') {
    allowedOrigins.add('http://127.0.0.1:3100')
    allowedOrigins.add('http://localhost:3100')
  }
  if (!allowedOrigins.has(request.headers.get('origin') ?? ''))
    return Response.json({ error: '上传来源不正确' }, { status: 403 })
  const session = await requireAdminPermission({ generationConfig: ['write'] })
  try {
    const bytes = await readBoundedBody(
      new Response(request.body, { headers: request.headers }),
      referenceAudioMaxBytes,
    )
    const result = await uploadTtsReference(
      {
        bytes,
        mimeType: request.headers.get('content-type') ?? '',
        fileName: decodeURIComponent(request.headers.get('x-file-name') ?? 'reference-audio'),
      },
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
    )
    return Response.json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    unstable_rethrow(error)
    return Response.json(
      {
        error:
          error instanceof ContentServiceError || error instanceof AudioMediaValidationError
            ? error.message
            : '音频上传失败，请检查文件格式和大小后重试',
      },
      { status: 400 },
    )
  }
}

export async function GET(request: Request) {
  await requireAdminPermission({ generationConfig: ['read'] })
  const id = z.uuid().safeParse(new URL(request.url).searchParams.get('id'))
  if (!id.success) return new Response(null, { status: 404 })
  try {
    const reference = await loadTtsReference(id.data)
    return new Response(Buffer.from(reference.bytes), {
      headers: {
        'Content-Type': reference.asset.mimeType,
        'Content-Length': String(reference.bytes.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    unstable_rethrow(error)
    return new Response(null, { status: 404 })
  }
}
