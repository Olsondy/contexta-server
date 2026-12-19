import { describe, expect, it } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { validateAudioMedia } from '@/modules/content/tts/audio-validation'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'

function riffChunk(id: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(8 + data.length + (data.length % 2))
  chunk.write(id, 0, 'ascii')
  chunk.writeUInt32LE(data.length, 4)
  chunk.set(data, 8)
  return chunk
}

function wavWithChunks(chunks: Uint8Array[]): Buffer {
  const wav = Buffer.concat([Buffer.from('RIFF0000WAVE', 'ascii'), ...chunks])
  wav.writeUInt32LE(wav.length - 8, 4)
  return wav
}

describe('WAV to MP3 encoder', () => {
  it.each([16_000, 22_050, 24_000, 32_000, 44_100, 48_000])(
    'encodes mono CBR 48 kbps and preserves %i Hz in every frame',
    (sampleRate) => {
      const wav = createDeterministicFakeWav('mp3-encoder', sampleRate)
      const mp3 = encodeWavToMp3(wav)
      const media = validateAudioMedia({ bytes: mp3, mimeType: 'audio/mpeg' })
      expect(media.durationMs).toBeGreaterThanOrEqual(240)
      expect(media.durationMs).toBeLessThan(400)
      expect(mp3.length).toBeLessThan(wav.length)
      let offset = 0
      let frames = 0
      while (offset < mp3.length) {
        const header = Buffer.from(mp3.subarray(offset, offset + 4)).readUInt32BE()
        expect(header >>> 21).toBe(0x7ff)
        expect((header >>> 17) & 3).toBe(1) // Layer III
        const mpeg1 = ((header >>> 19) & 3) === 3
        expect((header >>> 19) & 3).toBe(sampleRate >= 32_000 ? 3 : 2)
        const sampleRateIndex = (header >>> 10) & 3
        const frameSampleRate = ([44_100, 48_000, 32_000][sampleRateIndex] ?? 0) / (mpeg1 ? 1 : 2)
        expect(frameSampleRate).toBe(sampleRate)
        expect((header >>> 12) & 15).toBe(mpeg1 ? 3 : 6) // 48 kbps in MPEG-1 / MPEG-2
        expect((header >>> 6) & 3).toBe(3) // mono
        offset += Math.floor(((mpeg1 ? 144 : 72) * 48_000) / sampleRate) + ((header >>> 9) & 1)
        frames += 1
      }
      expect(offset).toBe(mp3.length)
      expect(frames).toBeGreaterThan(1)
    },
  )

  it('is deterministic for the same source', () => {
    const wav = createDeterministicFakeWav('deterministic-mp3', 24_000)
    expect(encodeWavToMp3(wav)).toEqual(encodeWavToMp3(wav))
  })

  it.each([8_000, 11_025, 12_000, 20_000, 96_000])(
    'rejects %i Hz as a media validation error instead of resampling',
    (sampleRate) => {
      expect(() =>
        encodeWavToMp3(createDeterministicFakeWav('unsupported-rate', sampleRate)),
      ).toThrowError(
        expect.objectContaining({
          name: 'AudioMediaValidationError',
          code: 'WAV_SAMPLE_RATE_UNSUPPORTED',
        }),
      )
    },
  )

  it.each([
    [2, 16],
    [1, 8],
    [1, 24],
    [1, 32],
  ])('rejects %i channels with %i-bit PCM', (channels, bitsPerSample) => {
    const wav = Buffer.from(createDeterministicFakeWav('unsupported-pcm', 24_000))
    const blockAlign = (channels * bitsPerSample) / 8
    wav.writeUInt16LE(channels, 22)
    wav.writeUInt32LE(24_000 * blockAlign, 28)
    wav.writeUInt16LE(blockAlign, 32)
    wav.writeUInt16LE(bitsPerSample, 34)
    expect(() => encodeWavToMp3(wav)).toThrowError(
      expect.objectContaining({ name: 'AudioMediaValidationError', code: 'WAV_PCM_UNSUPPORTED' }),
    )
  })

  it('reads padded metadata chunks and all PCM chunks from a non-aligned byte view', () => {
    const wav = createDeterministicFakeWav('chunk-layout', 24_000)
    const extended = wavWithChunks([
      riffChunk('JUNK', new Uint8Array([42])),
      riffChunk('fmt ', wav.subarray(20, 36)),
      riffChunk('data', wav.subarray(44, 2_044)),
      riffChunk('LIST', new Uint8Array([1, 2, 3])),
      riffChunk('data', wav.subarray(2_044)),
    ])
    const bytes = Buffer.concat([Buffer.from([0]), extended, Buffer.from([0])]).subarray(1, -1)
    expect(encodeWavToMp3(bytes)).toEqual(encodeWavToMp3(wav))
  })

  it('rejects ambiguous format chunks and partial PCM chunks', () => {
    const wav = createDeterministicFakeWav('invalid-chunks', 24_000)
    const format = riffChunk('fmt ', wav.subarray(20, 36))
    for (const bytes of [
      wavWithChunks([format, format, riffChunk('data', wav.subarray(44))]),
      wavWithChunks([
        format,
        riffChunk('data', wav.subarray(44, 45)),
        riffChunk('data', wav.subarray(45)),
      ]),
      wavWithChunks([format, riffChunk('data', wav.subarray(44)), new Uint8Array([0])]),
    ]) {
      expect(() => encodeWavToMp3(bytes)).toThrowError(
        expect.objectContaining({ name: 'AudioMediaValidationError', code: 'WAV_INVALID' }),
      )
    }
  })

  it('rejects malformed and oversized input before encoding', () => {
    expect(() => encodeWavToMp3(new Uint8Array([1, 2, 3]))).toThrowError(
      expect.objectContaining({ code: 'WAV_INVALID' }),
    )
    expect(() => encodeWavToMp3(new Uint8Array(10 * 1_024 * 1_024 + 1))).toThrowError(
      expect.objectContaining({ code: 'AUDIO_SIZE_INVALID' }),
    )
  })
})
