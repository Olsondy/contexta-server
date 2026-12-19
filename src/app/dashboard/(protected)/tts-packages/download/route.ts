import { apiError } from '@/lib/api-response'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { buildSelectedTtsExportPackage } from '@/modules/content/tts/export-service'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const session = await getOptionalAdminSession()
  if (!session) return apiError('UNAUTHORIZED', '管理员会话已失效，请重新登录。', 401)
  if (!hasAdminPermission(session.user.role, { content: ['update'] })) {
    return apiError('INSUFFICIENT_PERMISSION', '当前角色无权导出内容音频。', 403)
  }

  try {
    const input: unknown = await request.json()
    const result = await buildSelectedTtsExportPackage(input, {
      adminUserId: session.user.id,
      role: session.user.role,
      requestId: createRequestId(),
    })
    return new Response(Buffer.from(result.bytes), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${result.fileName}"`,
        'Content-Length': String(result.bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Contexta-TTS-Revision-Count': String(result.revisionCount),
        'X-Contexta-TTS-Item-Count': String(result.itemCount),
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
    return apiError('TTS_EXPORT_UNAVAILABLE', 'TTS 导出包暂时不可用。', 503)
  }
}
