import { strFromU8, unzipSync } from 'fflate'
import {
  parseTtsExportManifestJson,
  TTS_EXPORT_MANIFEST_MAX_BYTES,
  TTS_EXPORT_MANIFEST_MAX_ITEMS,
  type TtsExportManifestRow,
  ttsExportAudioFilePattern,
  verifyTtsExportManifestSignature,
} from './export-contracts'
import {
  TTS_IMPORT_MAX_ARCHIVE_BYTES,
  TTS_IMPORT_MAX_AUDIO_BYTES,
  TTS_IMPORT_MAX_EXPANDED_BYTES,
  TTS_IMPORT_MAX_ITEMS,
} from './import-policy'

const limits = {
  compressedBytes: TTS_IMPORT_MAX_ARCHIVE_BYTES,
  expandedBytes: TTS_IMPORT_MAX_EXPANDED_BYTES,
  // Each audio file can bring its word, version and slot-type folders as separate entries.
  entries: TTS_IMPORT_MAX_ITEMS * 6 + 3,
  audioFiles: TTS_IMPORT_MAX_ITEMS,
  manifestBytes: TTS_EXPORT_MANIFEST_MAX_BYTES,
  audioBytes: TTS_IMPORT_MAX_AUDIO_BYTES,
  rows: TTS_EXPORT_MANIFEST_MAX_ITEMS,
} as const

export class TtsImportPackageError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'TtsImportPackageError'
  }
}

function fail(message: string, code: string): never {
  throw new TtsImportPackageError(message, code)
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minimum = Math.max(0, bytes.byteLength - 65_557)
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset
  }
  return fail('ZIP 缺少中央目录', 'ZIP_STRUCTURE_INVALID')
}

function inspectCentralDirectory(bytes: Uint8Array): string[] {
  if (bytes.byteLength === 0 || bytes.byteLength > limits.compressedBytes) {
    fail('ZIP 压缩包大小超出限制', 'ZIP_SIZE_INVALID')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = findEndOfCentralDirectory(bytes)
  const count = view.getUint16(end + 10, true)
  const centralSize = view.getUint32(end + 12, true)
  let offset = view.getUint32(end + 16, true)
  if (count < 1 || count > limits.entries || offset + centralSize > end) {
    fail('ZIP 文件数量或目录范围不合法', 'ZIP_STRUCTURE_INVALID')
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const paths: string[] = []
  const uniquePaths = new Set<string>()
  let expandedBytes = 0
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      fail('ZIP 中央目录损坏', 'ZIP_STRUCTURE_INVALID')
    }
    const compressedSize = view.getUint32(offset + 20, true)
    const expandedSize = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const externalAttributes = view.getUint32(offset + 38, true)
    const mode = externalAttributes >>> 16
    if ((mode & 0xf000) === 0xa000) fail('ZIP 不允许符号链接', 'ZIP_SYMLINK_FORBIDDEN')
    let path: string
    try {
      path = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    } catch {
      return fail('ZIP 路径编码无效', 'ZIP_PATH_INVALID')
    }
    if (
      !path ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => part === '.' || part === '..')
    ) {
      fail('ZIP 包含不安全路径', 'ZIP_PATH_INVALID')
    }
    if (
      path !== 'manifest.json' &&
      path !== 'manifest.sig' &&
      !/^audio\/(?:[a-z0-9-]+\/){0,3}$/u.test(path) &&
      !ttsExportAudioFilePattern.test(path)
    ) {
      fail('ZIP 包含未知文件', 'ZIP_UNKNOWN_FILE')
    }
    if (uniquePaths.has(path)) fail('ZIP 包含重复路径', 'ZIP_DUPLICATE_PATH')
    uniquePaths.add(path)
    paths.push(path)
    expandedBytes += expandedSize
    if (compressedSize > limits.compressedBytes || expandedBytes > limits.expandedBytes) {
      fail('ZIP 展开大小超出限制', 'ZIP_BOMB_REJECTED')
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  if (offset > end || !uniquePaths.has('manifest.json')) {
    fail('ZIP 中央目录或 manifest.json 不完整', 'ZIP_STRUCTURE_INVALID')
  }
  if (paths.filter((path) => path.endsWith('.mp3')).length > limits.audioFiles) {
    fail('ZIP 中的音频数量超出限制', 'ZIP_STRUCTURE_INVALID')
  }
  return paths
}

export type ParsedTtsImportPackage = {
  manifestRows: TtsExportManifestRow[]
  audioFiles: Map<string, Uint8Array>
}

export function parseTtsImportPackage(
  bytes: Uint8Array,
  signingSecret: string,
): ParsedTtsImportPackage {
  const paths = inspectCentralDirectory(bytes)
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    return fail('ZIP 无法安全解压', 'ZIP_DECOMPRESSION_FAILED')
  }
  if (Object.keys(files).some((path) => !paths.includes(path))) {
    fail('ZIP 解压结果与中央目录不一致', 'ZIP_STRUCTURE_INVALID')
  }
  const manifestBytes = files['manifest.json']
  if (!manifestBytes || manifestBytes.byteLength > limits.manifestBytes) {
    fail('manifest.json 缺失或过大', 'MANIFEST_INVALID')
  }
  const signatureBytes = files['manifest.sig']
  if (!signatureBytes || signatureBytes.byteLength > 256) {
    fail('manifest.sig 缺失或无效', 'MANIFEST_SIGNATURE_INVALID')
  }
  const signature = strFromU8(signatureBytes).trim()
  if (!verifyTtsExportManifestSignature(manifestBytes, signature, signingSecret)) {
    fail('导出清单签名无效', 'MANIFEST_SIGNATURE_INVALID')
  }
  let manifestRows: TtsExportManifestRow[]
  try {
    manifestRows = parseTtsExportManifestJson(strFromU8(manifestBytes))
  } catch {
    return fail('manifest.json 格式不正确', 'MANIFEST_INVALID')
  }
  if (manifestRows.length > limits.rows) {
    fail('manifest.json 项目数量不合法', 'MANIFEST_INVALID')
  }
  const audioFiles = new Map<string, Uint8Array>()
  const allowedAudio = new Set(manifestRows.map((row) => row.audioFile))
  if (allowedAudio.size !== manifestRows.length)
    fail('manifest.json 包含重复音频路径', 'MANIFEST_INVALID')
  for (const [path, file] of Object.entries(files)) {
    if (!path.endsWith('.mp3')) continue
    if (!allowedAudio.has(path)) fail('音频文件不属于 manifest.json', 'AUDIO_NOT_DECLARED')
    if (file.byteLength < 1 || file.byteLength > limits.audioBytes) {
      fail('单个 MP3 大小超出限制', 'AUDIO_SIZE_INVALID')
    }
    audioFiles.set(path, file)
  }
  if (audioFiles.size === 0) fail('导入包没有可处理的 MP3', 'AUDIO_MISSING')
  return { manifestRows, audioFiles }
}
