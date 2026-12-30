import { randomUUID } from 'node:crypto'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import {
  assertObjectKey,
  assertSha256,
  type MultipartTransferStorage,
  normalizeExpirySeconds,
  ObjectStorageError,
  type ObjectStorageMetadata,
  type ObjectStorageMimeType,
  type ObjectStorageProvider,
  type PresignedObjectAccess,
  type StoredObject,
  sha256Bytes,
  type TransferUpload,
} from './provider'

const objects = new Map<string, { bytes: Uint8Array; metadata: ObjectStorageMetadata }>()
const uploads = new Map<string, { objectKey: string; parts: Map<number, Uint8Array> }>()

function getUpload({ uploadId, objectKey }: TransferUpload) {
  const upload = uploads.get(uploadId)
  if (upload?.objectKey !== objectKey)
    throw new ObjectStorageError({ category: 'not_found', message: 'Transfer upload not found' })
  return upload.parts
}

function mapKey(bucketRole: string, objectKey: string): string {
  return `${bucketRole}:${objectKey}`
}

export class FakeObjectStorageProvider implements ObjectStorageProvider {
  readonly adapterKey = 'fake'

  readonly multipartTransfer: MultipartTransferStorage = {
    create: async (objectKey) => {
      assertObjectKey(objectKey)
      const uploadId = randomUUID()
      uploads.set(uploadId, { objectKey, parts: new Map() })
      return uploadId
    },
    list: async (upload) =>
      [...getUpload(upload)].map(([number, bytes]) => ({
        number,
        size: bytes.length,
        etag: sha256Bytes(bytes),
      })),
    sign: async (upload, part, size) => {
      getUpload(upload)
      return this.fakeAccess('transfer', `${upload.objectKey}?part=${part}&size=${size}`, 300)
    },
    putPart: async (upload, part, size, body) => {
      const parts = getUpload(upload)
      const bytes = new Uint8Array(await new Response(body).arrayBuffer())
      if (bytes.length !== size)
        throw new ObjectStorageError({ category: 'invalid_request', message: 'Part size mismatch' })
      parts.set(part, bytes)
    },
    complete: async (upload, parts) => {
      const received = getUpload(upload)
      const chunks = parts.map((part) => {
        const bytes = received.get(part.number)
        if (!bytes || bytes.length !== part.size || sha256Bytes(bytes) !== part.etag)
          throw new ObjectStorageError({ category: 'conflict', message: 'Part changed' })
        return bytes
      })
      await this.putImmutable({
        bucketRole: 'transfer',
        objectKey: upload.objectKey,
        bytes: Buffer.concat(chunks),
        mimeType: 'application/zip',
      })
      uploads.delete(upload.uploadId)
    },
    abort: async (upload) => {
      getUpload(upload)
      uploads.delete(upload.uploadId)
    },
    size: async (key) => objects.get(mapKey('transfer', key))?.bytes.length ?? null,
    read: async (key, range) => {
      const { bytes, metadata } = await this.load('transfer', key)
      const selected = range ? bytes.subarray(range.start, range.end + 1) : bytes
      let offset = 0
      return {
        stream: new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(selected.subarray(offset, offset + 64 * 1024))
            offset += 64 * 1024
            if (offset >= selected.length) controller.close()
          },
        }),
        size: selected.length,
        contentType: metadata.mimeType,
        metadataSha256: metadata.sha256,
      }
    },
    delete: async (key) => {
      objects.delete(mapKey('transfer', key))
    },
  }

  async putImmutable(
    input: Parameters<ObjectStorageProvider['putImmutable']>[0],
  ): Promise<StoredObject> {
    assertObjectKey(input.objectKey)
    const sha256 = sha256Bytes(input.bytes)
    const key = mapKey(input.bucketRole, input.objectKey)
    const existing = objects.get(key)
    if (existing) {
      if (
        existing.metadata.sha256 === sha256 &&
        existing.metadata.byteSize === input.bytes.byteLength &&
        existing.metadata.mimeType === input.mimeType
      ) {
        return existing.metadata
      }
      throw new ObjectStorageError({
        message: 'Immutable object already exists with different content',
        category: 'conflict',
        retryable: false,
      })
    }
    const metadata: ObjectStorageMetadata = {
      storageBackend: this.adapterKey,
      bucketRole: input.bucketRole,
      objectKey: input.objectKey,
      sha256,
      byteSize: input.bytes.byteLength,
      mimeType: input.mimeType,
    }
    objects.set(key, { bytes: Uint8Array.from(input.bytes), metadata })
    return metadata
  }

  async getObject(
    input: Parameters<ObjectStorageProvider['getObject']>[0],
  ): Promise<{ bytes: Uint8Array; mimeType: ObjectStorageMimeType }> {
    const stored = await this.load(input.bucketRole, input.objectKey)
    const actualSha256 = sha256Bytes(stored.bytes)
    if (
      actualSha256 !== stored.metadata.sha256 ||
      (input.expectedSha256 && input.expectedSha256 !== actualSha256)
    ) {
      throw new ObjectStorageError({
        message: 'Stored object failed integrity verification',
        category: 'integrity',
        retryable: false,
      })
    }
    return { bytes: Uint8Array.from(stored.bytes), mimeType: stored.metadata.mimeType }
  }

  async getMetadata(
    input: Parameters<ObjectStorageProvider['getMetadata']>[0],
  ): Promise<ObjectStorageMetadata> {
    return (await this.load(input.bucketRole, input.objectKey)).metadata
  }

  async presignGet(
    input: Parameters<ObjectStorageProvider['presignGet']>[0],
  ): Promise<PresignedObjectAccess> {
    await this.load(input.bucketRole, input.objectKey)
    return this.fakeAccess(input.bucketRole, input.objectKey, input.expiresInSeconds)
  }

  async presignPut(
    input: Parameters<ObjectStorageProvider['presignPut']>[0],
  ): Promise<PresignedObjectAccess> {
    assertObjectKey(input.objectKey)
    assertSha256(input.sha256)
    return this.fakeAccess(input.bucketRole, input.objectKey, input.expiresInSeconds)
  }

  async deleteIfMatch(input: Parameters<ObjectStorageProvider['deleteIfMatch']>[0]): Promise<void> {
    assertSha256(input.expectedSha256)
    const key = mapKey(input.bucketRole, input.objectKey)
    const stored = await this.load(input.bucketRole, input.objectKey)
    if (stored.metadata.sha256 !== input.expectedSha256) {
      throw new ObjectStorageError({
        message: 'Object changed before controlled deletion',
        category: 'conflict',
        retryable: false,
      })
    }
    objects.delete(key)
  }

  async healthCheck(): Promise<void> {}

  private async load(bucketRole: 'media' | 'transfer', objectKey: string) {
    assertObjectKey(objectKey)
    const key = mapKey(bucketRole, objectKey)
    let stored = objects.get(key)
    const fakeAudioMatch =
      bucketRole === 'media' ? /^tts\/fake\/([a-f0-9]{64})\.wav$/.exec(objectKey) : null
    if (!stored && fakeAudioMatch?.[1]) {
      const bytes = createDeterministicFakeWav(fakeAudioMatch[1])
      const metadata: ObjectStorageMetadata = {
        storageBackend: this.adapterKey,
        bucketRole,
        objectKey,
        sha256: sha256Bytes(bytes),
        byteSize: bytes.byteLength,
        mimeType: 'audio/wav',
      }
      stored = { bytes, metadata }
      objects.set(key, stored)
    }
    if (!stored) {
      throw new ObjectStorageError({
        message: 'Object does not exist',
        category: 'not_found',
        retryable: false,
      })
    }
    return stored
  }

  private fakeAccess(
    bucketRole: 'media' | 'transfer',
    objectKey: string,
    requestedExpiry: number | undefined,
  ): PresignedObjectAccess {
    const expiresInSeconds = normalizeExpirySeconds(requestedExpiry, 300)
    return {
      url: `https://object-storage.invalid/${bucketRole}/${encodeURIComponent(objectKey)}?expires=${expiresInSeconds}`,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1_000),
    }
  }
}

export function resetFakeObjectStorage(): void {
  objects.clear()
  uploads.clear()
}
