import { Readable } from 'node:stream'
import { createInflateRaw, inflateRawSync } from 'node:zlib'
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

const maxDirectoryEntries = TTS_IMPORT_MAX_ITEMS * 6 + 3
const maxPathBytes = 1_024
const decoder = new TextDecoder('utf-8', { fatal: true })

export class TtsImportPackageError extends Error {
  constructor(
    message: string,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'TtsImportPackageError'
  }
}

function fail(message: string, code: string): never {
  throw new TtsImportPackageError(message, code)
}

type ZipSource = {
  size: number
  read: (offset: number, length: number, into?: Buffer) => Promise<Buffer>
}
type ZipEntry = {
  path: string
  offset: number
  method: number
  flags: number
  compressed: number
  expanded: number
}

function rejectZip64(extra: Buffer) {
  let offset = 0
  while (offset < extra.length) {
    if (offset + 4 > extra.length) fail('ZIP 扩展字段损坏', 'ZIP_STRUCTURE_INVALID')
    if (extra.readUInt16LE(offset) === 1) fail('配音包不支持 ZIP64', 'ZIP64_UNSUPPORTED')
    offset += 4 + extra.readUInt16LE(offset + 2)
  }
  if (offset !== extra.length) fail('ZIP 扩展字段损坏', 'ZIP_STRUCTURE_INVALID')
}

async function inspectDirectory(source: ZipSource) {
  if (source.size > TTS_IMPORT_MAX_ARCHIVE_BYTES || source.size < 22)
    fail('ZIP 压缩包大小超出限制或文件不完整', 'ZIP_SIZE_INVALID')
  const tailStart = Math.max(0, source.size - 65_557)
  const tail = await source.read(tailStart, source.size - tailStart)
  let end = tail.length - 22
  while (
    end >= 0 &&
    (tail.readUInt32LE(end) !== 0x06054b50 ||
      end + 22 + tail.readUInt16LE(end + 20) !== tail.length)
  )
    end--
  if (end < 0) fail('ZIP 缺少中央目录', 'ZIP_STRUCTURE_INVALID')
  const count = tail.readUInt16LE(end + 10)
  const directorySize = tail.readUInt32LE(end + 12)
  const directoryStart = tail.readUInt32LE(end + 16)
  if (
    count === 0xffff ||
    directoryStart === 0xffffffff ||
    directorySize === 0xffffffff ||
    (end >= 20 && tail.readUInt32LE(end - 20) === 0x07064b50)
  )
    fail('配音包不支持 ZIP64', 'ZIP64_UNSUPPORTED')
  if (
    count < 1 ||
    count > maxDirectoryEntries ||
    tail.readUInt16LE(end + 4) !== 0 ||
    tail.readUInt16LE(end + 6) !== 0 ||
    tail.readUInt16LE(end + 8) !== count ||
    directoryStart + directorySize !== tailStart + end
  )
    fail('ZIP 文件数量或目录范围不合法', 'ZIP_STRUCTURE_INVALID')

  let offset = directoryStart
  const directoryEnd = directoryStart + directorySize
  let buffer: Buffer = Buffer.alloc(0)
  let bufferStart = offset
  async function directoryBytes(at: number, length: number) {
    if (at + length > directoryEnd) fail('ZIP 中央目录损坏', 'ZIP_STRUCTURE_INVALID')
    if (at + length > bufferStart + buffer.length) {
      bufferStart = at
      buffer = await source.read(at, Math.min(directoryEnd - at, Math.max(256 * 1024, length)))
    }
    return buffer.subarray(at - bufferStart, at - bufferStart + length)
  }

  const entries = new Map<string, ZipEntry>()
  let expandedBytes = 0
  let audioCount = 0
  for (let index = 0; index < count; index++) {
    const fixed = await directoryBytes(offset, 46)
    if (fixed.readUInt32LE(0) !== 0x02014b50 || fixed.readUInt16LE(34) !== 0)
      fail('ZIP 中央目录损坏', 'ZIP_STRUCTURE_INVALID')
    const nameLength = fixed.readUInt16LE(28)
    const extraLength = fixed.readUInt16LE(30)
    const commentLength = fixed.readUInt16LE(32)
    if (nameLength === 0 || nameLength > maxPathBytes)
      fail('ZIP 路径无效或过长', 'ZIP_PATH_INVALID')
    const nameAndExtra = await directoryBytes(offset + 46, nameLength + extraLength)
    rejectZip64(nameAndExtra.subarray(nameLength))
    if (((fixed.readUInt32LE(38) >>> 16) & 0xf000) === 0xa000)
      fail('ZIP 不允许符号链接', 'ZIP_SYMLINK_FORBIDDEN')
    let path: string
    try {
      path = decoder.decode(nameAndExtra.subarray(0, nameLength))
    } catch {
      return fail('ZIP 路径编码无效', 'ZIP_PATH_INVALID')
    }
    if (
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => part === '.' || part === '..')
    )
      fail('ZIP 包含不安全路径', 'ZIP_PATH_INVALID')
    const audio = ttsExportAudioFilePattern.test(path)
    const manifest = path === 'manifest.json'
    const signature = path === 'manifest.sig'
    if (!audio && !manifest && !signature && !/^audio\/(?:[a-z0-9-]+\/){0,3}$/u.test(path))
      fail('ZIP 包含未知文件', 'ZIP_UNKNOWN_FILE')
    if (entries.has(path)) fail('ZIP 包含重复路径', 'ZIP_DUPLICATE_PATH')
    const expanded = fixed.readUInt32LE(24)
    const compressed = fixed.readUInt32LE(20)
    const method = fixed.readUInt16LE(10)
    const flags = fixed.readUInt16LE(8)
    const localOffset = fixed.readUInt32LE(42)
    expandedBytes += expanded
    if (expandedBytes > TTS_IMPORT_MAX_EXPANDED_BYTES)
      fail('ZIP 展开大小超出限制', 'ZIP_BOMB_REJECTED')
    if (
      (method !== 0 && method !== 8) ||
      (flags & ~0x080e) !== 0 ||
      (method === 0 && compressed !== expanded) ||
      localOffset + 30 + nameLength + compressed > directoryStart
    )
      fail('ZIP 文件属性或范围无效', 'ZIP_STRUCTURE_INVALID')
    if (
      audio &&
      (++audioCount > TTS_IMPORT_MAX_ITEMS || expanded < 1 || expanded > TTS_IMPORT_MAX_AUDIO_BYTES)
    )
      fail('单个 MP3 大小或音频数量超出限制', 'AUDIO_SIZE_INVALID')
    if (manifest && (expanded < 1 || expanded > TTS_EXPORT_MANIFEST_MAX_BYTES))
      fail('manifest.json 缺失或过大', 'MANIFEST_INVALID')
    if (signature && (expanded < 1 || expanded > 256))
      fail('manifest.sig 缺失或无效', 'MANIFEST_SIGNATURE_INVALID')
    if (!audio && !manifest && !signature && expanded !== 0)
      fail('ZIP 目录条目包含文件内容', 'ZIP_STRUCTURE_INVALID')
    // Deflate adds a small framing overhead to incompressible files.
    if (compressed > expanded + Math.ceil(expanded / 100) + 64)
      fail('ZIP 压缩条目大小无效', 'ZIP_STRUCTURE_INVALID')
    entries.set(path, { path, offset: localOffset, method, flags, compressed, expanded })
    offset += 46 + nameLength + extraLength + commentLength
  }
  if (offset !== directoryEnd || !entries.has('manifest.json'))
    fail('ZIP 中央目录或 manifest.json 不完整', 'ZIP_STRUCTURE_INVALID')
  return { entries, directoryStart }
}

/** The Worker only holds the current file; its buffers can be reused after binding it. */
class AudioEntryBuffers {
  private compressed: Buffer = Buffer.alloc(0)
  private expanded: Buffer = Buffer.alloc(0)

  input(size: number): Buffer {
    if (this.compressed.length < size) this.compressed = Buffer.allocUnsafe(roundMiB(size))
    return this.compressed
  }

  async inflate(compressed: Buffer, size: number): Promise<Buffer> {
    if (this.expanded.length < size) this.expanded = Buffer.allocUnsafe(roundMiB(size))
    const input = Readable.from([compressed])
    const inflation = input.pipe(createInflateRaw())
    let length = 0
    try {
      for await (const chunk of inflation) {
        if (length + chunk.length > size)
          fail('ZIP 解压大小与中央目录不一致', 'ZIP_DECOMPRESSION_FAILED')
        this.expanded.set(chunk, length)
        length += chunk.length
      }
      return this.expanded.subarray(0, length)
    } finally {
      input.destroy()
      inflation.destroy()
    }
  }
}

function roundMiB(size: number) {
  const mib = 1024 * 1024
  return Math.ceil(size / mib) * mib
}

async function readEntry(
  source: ZipSource,
  entry: ZipEntry,
  end: number,
  audioBuffers?: AudioEntryBuffers,
): Promise<Buffer> {
  const header = await source.read(entry.offset, 30)
  if (
    header.readUInt32LE(0) !== 0x04034b50 ||
    header.readUInt16LE(6) !== entry.flags ||
    header.readUInt16LE(8) !== entry.method
  )
    fail('ZIP 本地文件头与中央目录不一致', 'ZIP_STRUCTURE_INVALID')
  const nameLength = header.readUInt16LE(26)
  const extraLength = header.readUInt16LE(28)
  if (
    nameLength !== Buffer.byteLength(entry.path) ||
    entry.offset + 30 + nameLength + extraLength + entry.compressed > end
  )
    fail('ZIP 文件范围无效', 'ZIP_STRUCTURE_INVALID')
  const length = nameLength + extraLength + entry.compressed
  const data = await source.read(entry.offset + 30, length, audioBuffers?.input(length))
  if (data.toString('utf8', 0, nameLength) !== entry.path)
    fail('ZIP 本地路径与中央目录不一致', 'ZIP_PATH_INVALID')
  rejectZip64(data.subarray(nameLength, nameLength + extraLength))
  const compressed = data.subarray(nameLength + extraLength)
  try {
    const bytes =
      entry.method === 0
        ? compressed
        : audioBuffers
          ? await audioBuffers.inflate(compressed, entry.expanded)
          : inflateRawSync(compressed, { maxOutputLength: Math.max(entry.expanded, 1) })
    if (bytes.length === entry.expanded) return bytes
  } catch (error) {
    throw new TtsImportPackageError('ZIP 无法安全解压', 'ZIP_DECOMPRESSION_FAILED', {
      cause: error,
    })
  }
  return fail('ZIP 解压大小与中央目录不一致', 'ZIP_DECOMPRESSION_FAILED')
}

export async function parseTtsImportPackage(
  source: ZipSource,
  signingSecret: string,
  metadataSource = source,
) {
  const { entries, directoryStart } = await inspectDirectory(metadataSource)
  const manifest = entries.get('manifest.json')
  const signature = entries.get('manifest.sig')
  if (!manifest || !signature) fail('配音包缺少清单或签名', 'MANIFEST_SIGNATURE_INVALID')
  const bytes = await readEntry(metadataSource, manifest, directoryStart)
  const signatureBytes = await readEntry(metadataSource, signature, directoryStart)
  if (!verifyTtsExportManifestSignature(bytes, signatureBytes.toString().trim(), signingSecret))
    fail('导出清单签名无效', 'MANIFEST_SIGNATURE_INVALID')
  let rows: TtsExportManifestRow[]
  try {
    rows = parseTtsExportManifestJson(bytes.toString())
  } catch (error) {
    throw new TtsImportPackageError('manifest.json 格式不正确', 'MANIFEST_INVALID', {
      cause: error,
    })
  }
  const rowsByAudio = new Map(rows.map((row) => [row.audioFile, row]))
  if (rows.length !== rowsByAudio.size || rows.length > TTS_EXPORT_MANIFEST_MAX_ITEMS)
    fail('manifest.json 包含重复音频路径或项目数量超出限制', 'MANIFEST_INVALID')
  const files = new Map<string, ZipEntry>()
  const audioRows: TtsExportManifestRow[] = []
  const itemIds = new Set<string>()
  for (const entry of entries.values()) {
    if (!entry.path.endsWith('.mp3')) continue
    const row = rowsByAudio.get(entry.path)
    if (!row) fail('音频文件不属于 manifest.json', 'AUDIO_NOT_DECLARED')
    if (itemIds.has(row.itemId)) fail('manifest.json 包含重复项目', 'MANIFEST_INVALID')
    itemIds.add(row.itemId)
    files.set(entry.path, entry)
    audioRows.push(row)
  }
  if (audioRows.length === 0) fail('配音包没有可处理的 MP3', 'AUDIO_MISSING')
  const audioBuffers = new AudioEntryBuffers()
  return {
    audioRows,
    readAudio(path: string, reuseBuffer = false) {
      const entry = files.get(path)
      if (!entry) return fail('MP3 文件缺失', 'AUDIO_MISSING')
      return readEntry(source, entry, directoryStart, reuseBuffer ? audioBuffers : undefined)
    },
  }
}
