import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { publicAssetsOrigin } from '@/config/public-assets'
import {
  isLearnerAvatarPresetId,
  learnerAvatarPresetPath,
} from '@/modules/learner-identity/profile'
import { ObjectStorageError } from '@/modules/object-storage/provider'
import { getResourceStorageBackend } from '@/modules/object-storage/runtime'

export type PresetAvatarImage = {
  bytes: Uint8Array
  mimeType: 'image/webp'
}

export async function readLearnerPresetAvatar(avatarPresetId: string): Promise<PresetAvatarImage> {
  if (!isLearnerAvatarPresetId(avatarPresetId)) {
    throw new ObjectStorageError({
      message: 'Preset avatar does not exist',
      category: 'not_found',
      retryable: false,
    })
  }

  const backend = await getResourceStorageBackend('avatar_preset')
  if (backend === 'local') return readLocalPresetAvatar(avatarPresetId)
  if (backend === 's3') return readPublishedPresetAvatar(avatarPresetId)
  throw new ObjectStorageError({
    message: 'Preset avatar storage backend is unavailable',
    category: 'unavailable',
    retryable: true,
  })
}

async function readLocalPresetAvatar(avatarPresetId: string): Promise<PresetAvatarImage> {
  const path = join(process.cwd(), 'public', learnerAvatarPresetPath(avatarPresetId).slice(1))
  try {
    return { bytes: new Uint8Array(await readFile(path)), mimeType: 'image/webp' }
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    throw new ObjectStorageError({
      message: missing
        ? 'Preset avatar does not exist'
        : 'Preset avatar is temporarily unavailable',
      category: missing ? 'not_found' : 'unavailable',
      retryable: !missing,
      cause: error,
    })
  }
}

async function readPublishedPresetAvatar(avatarPresetId: string): Promise<PresetAvatarImage> {
  try {
    const response = await fetch(
      new URL(learnerAvatarPresetPath(avatarPresetId), publicAssetsOrigin),
      {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    )
    if (!response.ok) {
      const missing = response.status === 404
      throw new ObjectStorageError({
        message: missing
          ? 'Preset avatar does not exist'
          : 'Published preset avatar is temporarily unavailable',
        category: missing ? 'not_found' : 'unavailable',
        retryable: !missing,
      })
    }
    if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'image/webp') {
      throw new ObjectStorageError({
        message: 'Published preset avatar has an invalid content type',
        category: 'integrity',
      })
    }
    return { bytes: new Uint8Array(await response.arrayBuffer()), mimeType: 'image/webp' }
  } catch (error) {
    if (error instanceof ObjectStorageError) throw error
    throw new ObjectStorageError({
      message: 'Published preset avatar is temporarily unavailable',
      category: 'unavailable',
      retryable: true,
      cause: error,
    })
  }
}
