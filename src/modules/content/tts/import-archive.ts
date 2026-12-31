import { createHash } from 'node:crypto'
import {
  ObjectStorageError,
  type ObjectStorageProvider,
  type TransferUpload,
} from '@/modules/object-storage'
import { transferPartBytes } from '@/modules/object-storage/transfer-limits'
import { TtsImportPackageError } from './import-contracts'

export function importTransferStorage(storage: ObjectStorageProvider) {
  const transfer = storage.multipartTransfer
  if (!transfer)
    throw new ObjectStorageError({
      category: 'invalid_request',
      message: 'Recorded storage does not support private transfers',
    })
  return transfer
}

export async function abortImportTransfer(storage: ObjectStorageProvider, upload: TransferUpload) {
  try {
    await importTransferStorage(storage).abort(upload)
  } catch (error) {
    if (!(error instanceof ObjectStorageError) || error.category !== 'not_found') throw error
  }
}

export class TtsImportChecksum {
  offset = 0
  readonly hash = createHash('sha256')
  private readonly fingerprint = createHash('sha256')
  private partHash = createHash('sha256')
  private partBytes = 0

  update(chunk: Uint8Array, verifyFingerprint: boolean) {
    this.offset += chunk.length
    this.hash.update(chunk)
    if (!verifyFingerprint) return
    let offset = 0
    while (offset < chunk.length) {
      const take = Math.min(transferPartBytes - this.partBytes, chunk.length - offset)
      this.partHash.update(chunk.subarray(offset, offset + take))
      this.partBytes += take
      offset += take
      if (this.partBytes === transferPartBytes) {
        this.fingerprint.update(this.partHash.digest())
        this.partHash = createHash('sha256')
        this.partBytes = 0
      }
    }
  }

  fingerprintDigest() {
    if (this.partBytes) this.fingerprint.update(this.partHash.digest())
    return this.fingerprint.digest('hex')
  }
}

export async function ttsImportArchive(
  storage: ObjectStorageProvider,
  archive: {
    objectKey: string
    byteSize: number
    sha256: string | null
    uploadId: string | null
    uploadFingerprint: string | null
  },
) {
  const transfer = importTransferStorage(storage)
  const local = await transfer.open?.(archive.objectKey)
  if (local && local.size !== archive.byteSize) {
    await local.close()
    throw packageMismatch()
  }
  return {
    async close() {
      await local?.close()
    },
    async verify(checksum: TtsImportChecksum, shouldYield: () => boolean, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const start = checksum.offset
      const range = start ? { start, end: archive.byteSize - 1 } : undefined
      const response =
        local ??
        (await transfer.read(archive.objectKey, range, signal).catch((error: unknown) => {
          signal?.throwIfAborted()
          throw error
        }))
      const stream = 'stream' in response && response.stream
      const metadataSha256 = 'metadataSha256' in response ? response.metadataSha256 : undefined
      if (
        response.size !== (local ? archive.byteSize : archive.byteSize - start) ||
        (!archive.uploadId && response.contentType !== 'application/zip') ||
        (!archive.uploadId && metadataSha256 && metadataSha256 !== archive.sha256)
      ) {
        if (stream) await stream.cancel()
        throw packageMismatch()
      }

      if (!local && !stream) throw new Error('Missing transfer stream')
      const chunks = local
        ? fileChunks(local, start)
        : bytes(stream as ReadableStream<Uint8Array>, signal)
      for await (const chunk of chunks) {
        signal?.throwIfAborted()
        if (checksum.offset + chunk.length > archive.byteSize) throw packageMismatch()
        checksum.update(chunk, Boolean(archive.uploadFingerprint))
        if (checksum.offset < archive.byteSize && shouldYield()) return null
      }
      const sha256 = checksum.hash.digest('hex')
      if (
        checksum.offset !== archive.byteSize ||
        (archive.sha256 && sha256 !== archive.sha256) ||
        (archive.uploadFingerprint && checksum.fingerprintDigest() !== archive.uploadFingerprint)
      )
        throw packageMismatch()
      return sha256
    },
    size: archive.byteSize,
    async read(offset: number, length: number, into?: Buffer, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const result = into?.subarray(0, length) ?? Buffer.allocUnsafe(length)
      if (length === 0) return result
      if (local) {
        await local.read(offset, result)
        signal?.throwIfAborted()
        return result
      }
      const response = await transfer
        .read(archive.objectKey, { start: offset, end: offset + length - 1 }, signal)
        .catch((error: unknown) => {
          signal?.throwIfAborted()
          throw error
        })
      if (response.size !== length) {
        await response.stream.cancel()
        throw packageMismatch()
      }
      let read = 0
      for await (const chunk of bytes(response.stream, signal)) {
        if (read + chunk.length > length) throw packageMismatch()
        result.set(chunk, read)
        read += chunk.length
      }
      if (read !== length) throw packageMismatch()
      return result
    },
  }
}

async function* fileChunks(
  file: {
    size: number
    read(offset: number, target: Uint8Array): Promise<void>
  },
  start: number,
) {
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  for (let offset = start; offset < file.size; offset += buffer.length) {
    const chunk = buffer.subarray(0, Math.min(buffer.length, file.size - offset))
    await file.read(offset, chunk)
    yield chunk
  }
}

async function* bytes(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = stream.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  let ended = false
  try {
    while (true) {
      signal?.throwIfAborted()
      const result = await reader.read().catch((cause: unknown) => {
        signal?.throwIfAborted()
        throw new ObjectStorageError({
          category: 'unavailable',
          message: 'Transfer stream ended unexpectedly',
          cause,
        })
      })
      signal?.throwIfAborted()
      if (result.done) {
        ended = true
        return
      }
      yield result.value
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    if (!ended) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function packageMismatch() {
  return new TtsImportPackageError('上传包的类型、大小或哈希与登记事实不匹配', 'PACKAGE_MISMATCH')
}
