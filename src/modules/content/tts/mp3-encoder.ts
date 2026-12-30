import 'server-only'
import { Mp3Encoder } from '@_mehrad/lamejs'
import { AudioMediaValidationError, readWavPcm, validateAudioMedia } from './audio-validation'

const sampleRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000])
export const contentMp3BitrateKbps = 48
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

  function* chunks() {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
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
        yield samples
      }
    }
  }
  return encodeMonoMp3(pcm.sampleRate, chunks())
}

/** Encode decoded PCM, averaging stereo channels before quantizing to PCM16. */
export function encodeDecodedMp3(channelData: Float32Array[], sampleRate: number): Uint8Array {
  const [left, right] = channelData
  if (!left?.length || (right && right.length !== left.length)) {
    throw new AudioMediaValidationError('MP3 解码后没有有效的 PCM 数据', 'MP3_INVALID')
  }
  function* chunks(first: Float32Array) {
    for (let offset = 0; offset < first.length; offset += samplesPerChunk) {
      const samples = new Int16Array(Math.min(samplesPerChunk, first.length - offset))
      for (let index = 0; index < samples.length; index += 1) {
        const sample = first[offset + index] ?? 0
        const mono = right ? (sample + (right[offset + index] ?? 0)) / 2 : sample
        samples[index] = Math.max(-32768, Math.min(32767, Math.round(mono * 32768)))
      }
      yield samples
    }
  }
  return encodeMonoMp3(sampleRate, chunks(left))
}

function encodeMonoMp3(sampleRate: number, chunks: Iterable<Int16Array>): Uint8Array {
  try {
    const encoder = new Mp3Encoder(1, sampleRate, contentMp3BitrateKbps)
    const output: Uint8Array[] = []
    for (const samples of chunks) {
      const encoded = encoder.encodeBuffer(samples)
      output.push(new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength))
    }
    const tail = encoder.flush()
    output.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.byteLength))
    return Buffer.concat(output)
  } catch {
    throw new AudioMediaValidationError('音频转 MP3 失败', 'AUDIO_ENCODING_FAILED')
  }
}
