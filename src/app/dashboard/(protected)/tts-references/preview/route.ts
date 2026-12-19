import { unstable_rethrow } from 'next/navigation'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { readBoundedBody } from '@/modules/content/tts/cloud-speech-provider'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import { previewTtsReference } from '@/modules/content/tts/reference-preview'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const environment = getServerEnvironment()
  const origins = new Set([new URL(environment.BETTER_AUTH_URL).origin])
  if (environment.APP_ENV === 'local') {
    origins.add('http://127.0.0.1:3100')
    origins.add('http://localhost:3100')
  }
  if (!origins.has(request.headers.get('origin') ?? ''))
    return Response.json({ error: '测试请求来源不正确' }, { status: 403 })
  const session = await requireAdminPermission({ generationConfig: ['write'] })
  try {
    const body = await readBoundedBody(
      new Response(request.body, { headers: request.headers }),
      16 * 1024,
    )
    const result = await previewTtsReference(
      JSON.parse(Buffer.from(body).toString('utf8')),
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
      request.signal,
    )
    return new Response(Buffer.from(result.bytes), {
      headers: {
        'Content-Type': result.mimeType,
        'Content-Length': String(result.bytes.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    unstable_rethrow(error)
    return Response.json(
      {
        error:
          error instanceof ContentServiceError
            ? error.message
            : error instanceof TtsProviderError
              ? `试听生成失败（${error.code}），请检查凭证或参考音频；重试会再次发起请求，可能产生费用。`
              : '试听生成失败，请稍后重试；重试会再次发起请求，可能产生费用。',
      },
      {
        status: error instanceof ContentServiceError ? 400 : 502,
        headers: { 'Cache-Control': 'no-store' },
      },
    )
  }
}
