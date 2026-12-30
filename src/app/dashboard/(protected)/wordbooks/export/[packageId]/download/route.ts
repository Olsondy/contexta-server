import { getOptionalAdminSession } from '@/modules/auth/service'
import { ExportAccessDenied, openContentExportDownload } from '@/modules/content-transfer/service'

export const runtime = 'nodejs'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ packageId: string }> },
) {
  const session = await getOptionalAdminSession()
  if (!session) return new Response(null, { status: 404 })
  try {
    const { packageId } = await params
    const download = await openContentExportDownload(packageId, {
      adminUserId: session.user.id,
      role: session.user.role,
    })
    if (!download) return new Response(null, { status: 404 })
    return new Response(download.stream, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${download.filename}"`,
        'Content-Length': String(download.byteSize),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    if (error instanceof ExportAccessDenied) return new Response(null, { status: 404 })
    throw error
  }
}

export function HEAD() {
  return new Response(null, { status: 405, headers: { Allow: 'GET' } })
}
