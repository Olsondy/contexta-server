import sharp from 'sharp'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import {
  learnerAvatarMaxUploadBytes,
  learnerAvatarSizePixels,
} from '@/modules/learner-identity/profile'

const acceptedFormats = new Set(['jpeg', 'png', 'webp'])
const maxInputPixels = 6000 * 6000

function invalidImage(): LearnerIdentityError {
  return new LearnerIdentityError('图片无法处理', 'AVATAR_IMAGE_INVALID')
}

/**
 * Re-encodes an uploaded avatar to a square WebP (ADR 0076). sharp drops EXIF, GPS and every
 * other metadata block unless asked to keep them, so the original file's metadata never reaches
 * object storage.
 */
export async function processLearnerAvatarImage(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength === 0 || bytes.byteLength > learnerAvatarMaxUploadBytes) {
    throw invalidImage()
  }
  const input = Buffer.from(bytes)
  try {
    const metadata = await sharp(input, {
      limitInputPixels: maxInputPixels,
      animated: true,
    }).metadata()
    if (!metadata.format || !acceptedFormats.has(metadata.format) || (metadata.pages ?? 1) > 1) {
      throw invalidImage()
    }
    const output = await sharp(input, { limitInputPixels: maxInputPixels, failOn: 'error' })
      .rotate()
      .resize(learnerAvatarSizePixels, learnerAvatarSizePixels, {
        fit: 'cover',
        position: 'centre',
      })
      .webp({ quality: 82 })
      .toBuffer()
    return new Uint8Array(output)
  } catch (error) {
    if (error instanceof LearnerIdentityError) throw error
    throw invalidImage()
  }
}
