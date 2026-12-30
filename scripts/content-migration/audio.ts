import {
  AudioMediaValidationError,
  validateAudioMedia,
} from '@/modules/content/tts/audio-validation'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { sha256Bytes } from '@/modules/object-storage/provider'
import { ContentMigrationError } from './failure'

/** Package conversion changes only the exported/inserted facts, never the source asset. */
export function prepareMigrationAudio<
  T extends {
    objectKey: string
    sha256: string
    byteSize: number
    mimeType: string
  },
>(asset: T, bytes: Uint8Array): { asset: T; bytes: Uint8Array; transcoded: boolean } {
  if (asset.mimeType !== 'audio/wav' && asset.mimeType !== 'audio/mpeg') {
    throw new ContentMigrationError(`不支持的音频格式：${asset.objectKey}`)
  }
  if (sha256Bytes(bytes) !== asset.sha256 || bytes.byteLength !== asset.byteSize) {
    throw new ContentMigrationError(`迁移包音频与清单不一致：${asset.objectKey}`)
  }
  if (asset.mimeType === 'audio/mpeg') return { asset, bytes, transcoded: false }
  try {
    validateAudioMedia({ bytes, mimeType: 'audio/wav' })
    const encoded = encodeWavToMp3(bytes)
    return migratedMp3(asset, encoded)
  } catch (error) {
    const code = error instanceof AudioMediaValidationError ? error.code : 'AUDIO_ENCODING_FAILED'
    throw new ContentMigrationError(`音频转码失败：${asset.objectKey} (${code})`)
  }
}

export function migratedMp3<
  T extends { objectKey: string; sha256: string; mimeType: string; byteSize: number },
>(asset: T, bytes: Uint8Array) {
  const media = validateAudioMedia({ bytes, mimeType: 'audio/mpeg' })
  const sha256 = sha256Bytes(bytes)
  return {
    asset: {
      ...asset,
      objectKey: `tts/import/${sha256}.mp3`,
      sha256,
      mimeType: 'audio/mpeg' as const,
      byteSize: bytes.byteLength,
      durationMs: media.durationMs,
    },
    bytes,
    transcoded: true,
  }
}
