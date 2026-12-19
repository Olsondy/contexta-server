import { describe, expect, it } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { validateAudioMedia } from '@/modules/content/tts/audio-validation'

function mp3Fixture(frameCount = 2): Uint8Array {
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0x00], 0)
  return Buffer.concat(Array.from({ length: frameCount }, () => frame))
}

describe('audio delivery validation', () => {
  it('decodes supported WAV and MP3 media', () => {
    expect(
      validateAudioMedia({
        bytes: createDeterministicFakeWav('delivery-validation'),
        mimeType: 'audio/wav',
        reportedDurationMs: 240,
      }),
    ).toEqual({ durationMs: 240 })
    expect(validateAudioMedia({ bytes: mp3Fixture(), mimeType: 'audio/mpeg' })).toMatchObject({
      durationMs: expect.any(Number),
    })
  })

  it('rejects malformed bytes and inconsistent duration metadata', () => {
    expect(() =>
      validateAudioMedia({ bytes: new TextEncoder().encode('not audio'), mimeType: 'audio/mpeg' }),
    ).toThrowError(expect.objectContaining({ code: 'MP3_INVALID' }))
    expect(() =>
      validateAudioMedia({
        bytes: createDeterministicFakeWav('duration-mismatch'),
        mimeType: 'audio/wav',
        reportedDurationMs: 2_000,
      }),
    ).toThrowError(expect.objectContaining({ code: 'AUDIO_DURATION_MISMATCH' }))
  })
})
