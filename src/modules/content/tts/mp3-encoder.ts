import 'server-only'
import { Mp3Encoder } from '@_mehrad/lamejs'
import { AudioMediaValidationError, readWavPcm, validateAudioMedia } from './audio-validation'

const sampleRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000])
const bitrateKbps = 48
const samplesPerChunk = 1_152

/** ADR 0099: mono PCM16 to CBR MP3, with no resampling. */
export function encodeWavToMp3(bytes: Uint8Array): Uint8Array {
  validateAudioMedia({ bytes, mimeType: 'audio/wav' })
  const pcm = readWavPcm(bytes)
  if (pcm.channels !== 1 || pcm.bitsPerSample !== 16) {
    throw new AudioMediaValidationError(
      'MP3 编码只支持单声道 16-bit PCM WAV',
      'WAV_PCM_UNSUPPORTED',
    )
  }
  if (!sampleRates.has(pcm.sampleRate)) {
    throw new AudioMediaValidationError(
      'WAV 采样率不受 MP3 编码支持',
      'WAV_SAMPLE_RATE_UNSUPPORTED',
    )
  }

  try {
    const encoder = new Mp3Encoder(1, pcm.sampleRate, bitrateKbps)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const output: Uint8Array[] = []
    for (const chunk of pcm.dataChunks) {
      for (let offset = chunk.offset; offset < chunk.offset + chunk.byteLength; ) {
        const sampleCount = Math.min(
          samplesPerChunk,
          (chunk.offset + chunk.byteLength - offset) / 2,
        )
        const samples = new Int16Array(sampleCount)
        for (let index = 0; index < sampleCount; index += 1, offset += 2) {
          samples[index] = view.getInt16(offset, true)
        }
        const encoded = encoder.encodeBuffer(samples)
        output.push(new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength))
      }
    }
    const tail = encoder.flush()
    output.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.byteLength))
    return Buffer.concat(output)
  } catch {
    throw new AudioMediaValidationError('WAV 转 MP3 失败', 'AUDIO_ENCODING_FAILED')
  }
}
