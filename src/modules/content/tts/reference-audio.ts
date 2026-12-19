import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '@/db/client'
import { ttsReferenceAssets } from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  getObjectStorageProvider,
  getResourceStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'
import { validateReferenceAudio } from './audio-validation'

export async function uploadTtsReference(
  input: { bytes: Uint8Array; mimeType: string; fileName: string },
  actor: ContentActor,
) {
  if (actor.role !== 'admin' || !hasAdminPermission(actor.role, { generationConfig: ['write'] }))
    throw new ContentServiceError('没有上传参考音频的权限', 'INSUFFICIENT_PERMISSION')
  const media = validateReferenceAudio(input.bytes, input.mimeType)
  const storage = await getResourceStorageProvider('tts_reference')
  const id = randomUUID()
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey: `tts-references/${id}.${media.mimeType === 'audio/wav' ? 'wav' : 'mp3'}`,
    bytes: input.bytes,
    mimeType: media.mimeType,
  })
  try {
    const asset = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(ttsReferenceAssets)
        .values({
          id,
          storageBackend: stored.storageBackend,
          objectKey: stored.objectKey,
          sha256: stored.sha256,
          byteSize: stored.byteSize,
          mimeType: media.mimeType,
          durationMs: media.durationMs,
          fileName:
            input.fileName.replaceAll('\\', '/').split('/').at(-1)?.slice(0, 240) ||
            'reference-audio',
          createdByAdminUserId: actor.adminUserId,
        })
        .returning()
      await appendAuditLog(
        actor,
        {
          action: 'tts.reference.uploaded',
          targetType: 'tts_reference_asset',
          targetId: id,
          metadata: { sha256: stored.sha256, byteSize: stored.byteSize },
        },
        tx,
      )
      return row
    })
    if (!asset) throw new Error('Reference insert failed')
    return {
      id: asset.id,
      fileName: asset.fileName,
      durationMs: asset.durationMs,
      sha256: asset.sha256,
    }
  } catch (error) {
    await storage
      .deleteIfMatch({
        bucketRole: 'media',
        objectKey: stored.objectKey,
        expectedSha256: stored.sha256,
      })
      .catch(() => {})
    throw error
  }
}

export async function loadTtsReference(id: string, expectedSha256?: string) {
  const [asset] = await db.select().from(ttsReferenceAssets).where(eq(ttsReferenceAssets.id, id))
  if (!asset || (expectedSha256 && asset.sha256 !== expectedSha256))
    throw new ContentServiceError('参考音频身份不一致或文件不存在', 'INVALID_STATE')
  const storage = getObjectStorageProvider(asset.storageBackend)
  const object = await storage.getObject({
    bucketRole: 'media',
    objectKey: asset.objectKey,
    expectedSha256: asset.sha256,
  })
  if (sha256Bytes(object.bytes) !== asset.sha256 || object.bytes.length !== asset.byteSize)
    throw new ContentServiceError('参考音频校验失败', 'INVALID_STATE')
  validateReferenceAudio(object.bytes, asset.mimeType)
  return {
    asset,
    bytes: object.bytes,
    dataUri: `data:${asset.mimeType};base64,${Buffer.from(object.bytes).toString('base64')}`,
  }
}
