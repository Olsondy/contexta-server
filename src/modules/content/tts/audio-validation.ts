export const TTS_AUDIO_MAX_BYTES = 10 * 1_024 * 1_024
export const TTS_AUDIO_MAX_DURATION_MS = 30 * 60 * 1_000

export class AudioMediaValidationError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'AudioMediaValidationError'
  }
}

export class Mp3ValidationError extends Error {
  readonly code = 'MP3_INVALID'

  constructor(message = 'MP3 无法通过媒体校验') {
    super(message)
    this.name = 'Mp3ValidationError'
  }
}

export function readWavPcm(bytes: Uint8Array): {
  durationMs: number
  channels: number
  sampleRate: number
  bitsPerSample: number
  dataChunks: Array<{ offset: number; byteLength: number }>
} {
  if (bytes.byteLength < 44) {
    throw new AudioMediaValidationError('WAV 文件头不完整', 'WAV_INVALID')
  }
  const ascii = (start: number, end: number) =>
    Buffer.from(bytes.subarray(start, end)).toString('ascii')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    ascii(0, 4) !== 'RIFF' ||
    ascii(8, 12) !== 'WAVE' ||
    view.getUint32(4, true) + 8 !== bytes.byteLength
  ) {
    throw new AudioMediaValidationError('WAV 容器格式不正确', 'WAV_INVALID')
  }
  let offset = 12
  let byteRate = 0
  let blockAlign = 0
  let dataBytes = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  const dataChunks: Array<{ offset: number; byteLength: number }> = []
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = ascii(offset, offset + 4)
    const chunkSize = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    const dataEnd = dataStart + chunkSize
    if (dataEnd > bytes.byteLength) {
      throw new AudioMediaValidationError('WAV 数据块超出文件范围', 'WAV_INVALID')
    }
    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || byteRate > 0) {
        throw new AudioMediaValidationError('WAV 格式块重复或不完整', 'WAV_INVALID')
      }
      const audioFormat = view.getUint16(dataStart, true)
      channels = view.getUint16(dataStart + 2, true)
      sampleRate = view.getUint32(dataStart + 4, true)
      byteRate = view.getUint32(dataStart + 8, true)
      blockAlign = view.getUint16(dataStart + 12, true)
      bitsPerSample = view.getUint16(dataStart + 14, true)
      if (
        audioFormat !== 1 ||
        channels < 1 ||
        channels > 2 ||
        sampleRate < 8_000 ||
        sampleRate > 96_000 ||
        ![8, 16, 24, 32].includes(bitsPerSample) ||
        blockAlign !== (channels * bitsPerSample) / 8 ||
        byteRate !== sampleRate * blockAlign
      ) {
        throw new AudioMediaValidationError('WAV PCM 参数不受支持', 'WAV_INVALID')
      }
    } else if (chunkId === 'data') {
      dataBytes += chunkSize
      dataChunks.push({ offset: dataStart, byteLength: chunkSize })
    }
    offset = dataEnd + (chunkSize % 2)
  }
  if (
    offset !== bytes.byteLength ||
    byteRate <= 0 ||
    blockAlign <= 0 ||
    dataBytes <= 0 ||
    dataChunks.some((chunk) => chunk.byteLength % blockAlign !== 0)
  ) {
    throw new AudioMediaValidationError('WAV 没有可解码的音频数据', 'WAV_INVALID')
  }
  return {
    durationMs: Math.max(1, Math.round((dataBytes / byteRate) * 1_000)),
    channels,
    sampleRate,
    bitsPerSample,
    dataChunks,
  }
}

export function inspectWavMedia(bytes: Uint8Array): { durationMs: number } {
  const { durationMs } = readWavPcm(bytes)
  return { durationMs }
}

function skipId3v2(bytes: Uint8Array): number {
  if (bytes.length < 10 || Buffer.from(bytes.subarray(0, 3)).toString('ascii') !== 'ID3') return 0
  const sizeBytes = bytes.subarray(6, 10)
  if ([...sizeBytes].some((value) => value > 0x7f)) return 0
  const size = [...sizeBytes].reduce((total, value) => (total << 7) | value, 0)
  return 10 + size
}

export function inspectMp3Media(bytes: Uint8Array): {
  durationMs: number
  frameCount: number
  maxBitrateKbps: number
} {
  const bitrateV1Layer3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
  const bitrateV2Layer3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  const sampleRates = [44_100, 48_000, 32_000]
  let offset = skipId3v2(bytes)
  let frameCount = 0
  let durationSeconds = 0
  let maxBitrateKbps = 0
  while (offset + 4 <= bytes.length) {
    if (
      offset + 128 === bytes.length &&
      Buffer.from(bytes.subarray(offset, offset + 3)).toString('ascii') === 'TAG'
    )
      break
    const first = bytes[offset] ?? 0
    const second = bytes[offset + 1] ?? 0
    const third = bytes[offset + 2] ?? 0
    if (first !== 0xff || (second & 0xe0) !== 0xe0) break
    const versionBits = (second >> 3) & 0x03
    const layerBits = (second >> 1) & 0x03
    const bitrateIndex = (third >> 4) & 0x0f
    const sampleRateIndex = (third >> 2) & 0x03
    const padding = (third >> 1) & 0x01
    if (
      versionBits === 1 ||
      layerBits !== 1 ||
      bitrateIndex === 0 ||
      bitrateIndex === 15 ||
      sampleRateIndex === 3
    ) {
      break
    }
    const mpeg1 = versionBits === 3
    const sampleRateScale = versionBits === 0 ? 4 : mpeg1 ? 1 : 2
    const sampleRate = (sampleRates[sampleRateIndex] ?? 0) / sampleRateScale
    const bitrateKbps = (mpeg1 ? bitrateV1Layer3 : bitrateV2Layer3)[bitrateIndex] ?? 0
    const frameLength =
      Math.floor(((mpeg1 ? 144 : 72) * bitrateKbps * 1_000) / sampleRate) + padding
    if (sampleRate <= 0 || frameLength <= 4 || offset + frameLength > bytes.length) break
    maxBitrateKbps = Math.max(maxBitrateKbps, bitrateKbps)
    durationSeconds += (mpeg1 ? 1_152 : 576) / sampleRate
    frameCount += 1
    offset += frameLength
  }
  if (frameCount === 0 || durationSeconds <= 0) throw new Mp3ValidationError()
  return {
    durationMs: Math.max(1, Math.round(durationSeconds * 1_000)),
    frameCount,
    maxBitrateKbps,
  }
}

export function validateAudioMedia(input: {
  bytes: Uint8Array
  mimeType: 'audio/wav' | 'audio/mpeg'
  reportedDurationMs?: number
}): { durationMs: number } {
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > TTS_AUDIO_MAX_BYTES) {
    throw new AudioMediaValidationError('音频文件大小超出允许范围', 'AUDIO_SIZE_INVALID')
  }
  let inspected: { durationMs: number }
  try {
    inspected =
      input.mimeType === 'audio/mpeg' ? inspectMp3Media(input.bytes) : inspectWavMedia(input.bytes)
  } catch (error) {
    if (error instanceof AudioMediaValidationError) throw error
    if (error instanceof Mp3ValidationError) {
      throw new AudioMediaValidationError(error.message, error.code)
    }
    throw error
  }
  if (inspected.durationMs < 1 || inspected.durationMs > TTS_AUDIO_MAX_DURATION_MS) {
    throw new AudioMediaValidationError('音频时长超出允许范围', 'AUDIO_DURATION_INVALID')
  }
  if (input.reportedDurationMs !== undefined) {
    const tolerance = Math.max(250, inspected.durationMs * 0.05)
    if (
      !Number.isInteger(input.reportedDurationMs) ||
      input.reportedDurationMs < 1 ||
      Math.abs(input.reportedDurationMs - inspected.durationMs) > tolerance
    ) {
      throw new AudioMediaValidationError('音频时长元数据与文件不一致', 'AUDIO_DURATION_MISMATCH')
    }
  }
  return inspected
}

export const referenceAudioMaxBytes = 7 * 1024 * 1024
export function validateReferenceAudio(bytes: Uint8Array, mimeType: string) {
  if (
    bytes.length < 1 ||
    bytes.length > referenceAudioMaxBytes ||
    !['audio/wav', 'audio/mpeg'].includes(mimeType)
  )
    throw new AudioMediaValidationError(
      '请上传 7 MB 以内的 WAV 或 MP3 文件',
      'REFERENCE_AUDIO_INVALID',
    )
  const media = validateAudioMedia({ bytes, mimeType: mimeType as 'audio/wav' | 'audio/mpeg' })
  if (media.durationMs > 60_000)
    throw new AudioMediaValidationError(
      '参考音频不能超过 60 秒',
      'REFERENCE_AUDIO_DURATION_INVALID',
    )
  return { ...media, mimeType: mimeType as 'audio/wav' | 'audio/mpeg' }
}
