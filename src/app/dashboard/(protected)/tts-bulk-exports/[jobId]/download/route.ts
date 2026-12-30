import { apiError } from '@/lib/api-response'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { getTtsBulkExportPackageDownload } from '@/modules/content/tts/export-service'

export const runtime = 'nodejs'

export async function GET(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const session = await getOptionalAdminSession()
  if (!session) {
    return new Response(null, {
      status: 303,
      headers: { Location: '/login', 'Cache-Control': 'private, no-store' },
    })
  }
  if (!hasAdminPermission(session.user.role, { content: ['update'] })) {
    return apiError('INSUFFICIENT_PERMISSION', '当前角色无权下载内容音频导出。', 403)
  }

  try {
    const { jobId } = await context.params
    const number = new URL(request.url).searchParams.get('package') ?? undefined
    const download = await getTtsBulkExportPackageDownload(
      jobId,
      {
        adminUserId: session.user.id,
        role: session.user.role,
        requestId: createRequestId(),
      },
      undefined,
      number,
    )
    if (download.kind === 'redirect') {
      return new Response(null, {
        status: 303,
        headers: { Location: download.url, 'Cache-Control': 'private, no-store' },
      })
    }
    return new Response(Buffer.from(download.bytes), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${download.fileName}"`,
        'Content-Length': String(download.bytes.byteLength),
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    if (error instanceof ContentServiceError) {
      const status =
        error.code === 'NOT_FOUND'
          ? 404
          : error.code === 'INSUFFICIENT_PERMISSION'
            ? 403
            : error.code === 'VALIDATION_FAILED'
              ? 400
              : 409
      return apiError(error.code, error.message, status)
    }
    return apiError('TTS_EXPORT_UNAVAILABLE', '配音包暂时不可用。', 503)
  }
}
