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
  return {
    async close() {
      await local?.close()
    },
    async hash() {
      const response = local ?? (await transfer.read(archive.objectKey))
      const stream = 'stream' in response && response.stream
      const metadataSha256 = 'metadataSha256' in response ? response.metadataSha256 : undefined
      if (
        response.size !== archive.byteSize ||
        (!archive.uploadId && response.contentType !== 'application/zip') ||
        (!archive.uploadId && metadataSha256 && metadataSha256 !== archive.sha256)
      ) {
        if (stream) await stream.cancel()
        throw packageMismatch()
      }
      const hash = createHash('sha256')
      const fingerprint = createHash('sha256')
      let partHash = createHash('sha256')
      let partBytes = 0
      let length = 0
      for await (const chunk of local ? fileChunks(local) : bytes(stream || exhausted())) {
        length += chunk.length
        if (length > archive.byteSize) throw packageMismatch()
        hash.update(chunk)
        if (!archive.uploadFingerprint) continue
        let offset = 0
        while (offset < chunk.length) {
          const take = Math.min(transferPartBytes - partBytes, chunk.length - offset)
          partHash.update(chunk.subarray(offset, offset + take))
          partBytes += take
          offset += take
          if (partBytes === transferPartBytes) {
            fingerprint.update(partHash.digest())
            partHash = createHash('sha256')
            partBytes = 0
          }
        }
      }
      const sha256 = hash.digest('hex')
      if (length !== archive.byteSize || (archive.sha256 && sha256 !== archive.sha256))
        throw packageMismatch()
      if (archive.uploadFingerprint) {
        if (partBytes) fingerprint.update(partHash.digest())
        if (fingerprint.digest('hex') !== archive.uploadFingerprint) throw packageMismatch()
      }
      return sha256
    },
    size: archive.byteSize,
    async read(offset: number, length: number, into?: Buffer) {
      const result = into?.subarray(0, length) ?? Buffer.allocUnsafe(length)
      if (length === 0) return result
      if (local) {
        await local.read(offset, result)
        return result
      }
      const response = await transfer.read(archive.objectKey, {
        start: offset,
        end: offset + length - 1,
      })
      if (response.size !== length) {
        await response.stream.cancel()
        throw packageMismatch()
      }
      let read = 0
      for await (const chunk of bytes(response.stream)) {
        if (read + chunk.length > length) throw packageMismatch()
        result.set(chunk, read)
        read += chunk.length
      }
      if (read !== length) throw packageMismatch()
      return result
    },
  }
}

async function* fileChunks(file: {
  size: number
  read(offset: number, target: Uint8Array): Promise<void>
}) {
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  for (let offset = 0; offset < file.size; offset += buffer.length) {
    const chunk = buffer.subarray(0, Math.min(buffer.length, file.size - offset))
    await file.read(offset, chunk)
    yield chunk
  }
}

function exhausted(): never {
  throw new Error('Missing transfer stream')
}

async function* bytes(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  let ended = false
  try {
    while (true) {
      const result = await reader.read().catch((cause: unknown) => {
        throw new ObjectStorageError({
          category: 'unavailable',
          message: 'Transfer stream ended unexpectedly',
          cause,
        })
      })
      if (result.done) {
        ended = true
        return
      }
      yield result.value
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function packageMismatch() {
  return new TtsImportPackageError('上传包的类型、大小或哈希与登记事实不匹配', 'PACKAGE_MISMATCH')
}
