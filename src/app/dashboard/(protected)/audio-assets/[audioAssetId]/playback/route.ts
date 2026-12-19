import { apiError } from '@/lib/api-response'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { getAdminAudioAsset } from '@/modules/content/tts/admin-query'
import { getObjectStorageProvider } from '@/modules/object-storage'

export const runtime = 'nodejs'

export async function GET(
  _request: Request,
  context: { params: Promise<{ audioAssetId: string }> },
) {
  const session = await getOptionalAdminSession()
  if (!session) return apiError('UNAUTHORIZED', '管理员会话已失效，请重新登录。', 401)
  if (!hasAdminPermission(session.user.role, { content: ['read'] })) {
    return apiError('INSUFFICIENT_PERMISSION', '当前角色无权读取内容音频。', 403)
  }
  try {
    const { audioAssetId } = await context.params
    const asset = await getAdminAudioAsset(audioAssetId, {
      adminUserId: session.user.id,
      role: session.user.role,
      requestId: createRequestId(),
    })
    const storage = getObjectStorageProvider(asset.storageBackend)
    if (asset.storageBackend !== storage.adapterKey) {
      return apiError('MEDIA_TEMPORARILY_UNAVAILABLE', '音频暂时不可用。', 503)
    }
    if (storage.adapterKey !== 'fake') {
      const metadata = await storage.getMetadata({
        bucketRole: 'media',
        objectKey: asset.objectKey,
      })
      if (
        metadata.sha256 !== asset.sha256 ||
        metadata.mimeType !== asset.mimeType ||
        metadata.byteSize !== asset.byteSize
      ) {
        return apiError('MEDIA_TEMPORARILY_UNAVAILABLE', '音频完整性校验失败。', 503)
      }
      const access = await storage.presignGet({
        bucketRole: 'media',
        objectKey: asset.objectKey,
      })
      // Local storage is served by this app; keep playback on the page's origin
      // even when a temporary tunnel and localhost are both used to access it.
      const signedUrl = storage.adapterKey === 'local' ? new URL(access.url) : null
      const location = signedUrl ? `${signedUrl.pathname}${signedUrl.search}` : access.url
      return new Response(null, {
        status: 303,
        headers: { Location: location, 'Cache-Control': 'private, no-store' },
      })
    }
    const object = await storage.getObject({
      bucketRole: 'media',
      objectKey: asset.objectKey,
      expectedSha256: asset.sha256,
    })
    return new Response(Buffer.from(object.bytes), {
      headers: {
        'Content-Type': asset.mimeType,
        'Cache-Control': 'private, no-store',
        'Content-Length': String(object.bytes.byteLength),
      },
    })
  } catch {
    return apiError('NOT_FOUND', '音频不可用。', 404)
  }
}
