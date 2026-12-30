import { parentPort } from 'node:worker_threads'
import { MPEGDecoder } from 'mpg123-decoder'
import { AudioMediaValidationError } from '@/modules/content/tts/audio-validation'
import { encodeDecodedMp3, encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'

if (!parentPort) throw new Error('Audio conversion requires a Worker port')
const port = parentPort

port.on(
  'message',
  async ({ bytes, mimeType }: { bytes: Uint8Array; mimeType: 'audio/wav' | 'audio/mpeg' }) => {
    try {
      const encoded = mimeType === 'audio/wav' ? encodeWavToMp3(bytes) : await reencodeMp3(bytes)
      port.postMessage({ bytes: encoded })
    } catch (error) {
      port.postMessage({
        errorCode:
          error instanceof AudioMediaValidationError ? error.code : 'AUDIO_ENCODING_FAILED',
      })
    }
  },
)

async function reencodeMp3(bytes: Uint8Array) {
  const decoder = new MPEGDecoder()
  await decoder.ready
  try {
    const decoded = decoder.decode(bytes)
    if (decoded.errors.length || !decoded.samplesDecoded) {
      throw new AudioMediaValidationError('MP3 无法解码', 'MP3_INVALID')
    }
    return encodeDecodedMp3(decoded.channelData, decoded.sampleRate)
  } finally {
    decoder.free()
  }
}
