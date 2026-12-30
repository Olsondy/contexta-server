import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { access, link, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'
import { type LocalTransferPart, localMultipartTransfer } from './local-transfer'
import {
  assertObjectKey,
  assertSha256,
  normalizeExpirySeconds,
  type ObjectStorageBucketRole,
  ObjectStorageError,
  type ObjectStorageMetadata,
  type ObjectStorageMimeType,
  type ObjectStorageProvider,
  type PresignedObjectAccess,
  type StoredObject,
  sha256Bytes,
} from './provider'

export type LocalObjectStorageConfiguration = {
  rootDirectory: string
  origin: string
  signingSecret: string
  getUrlTtlSeconds: number
  putUrlTtlSeconds: number
}

export type LocalObjectStorageAccess = {
  operation: 'GET' | 'PUT'
  bucketRole: ObjectStorageBucketRole
  objectKey: string
  expiresAtSeconds: number
  mimeType?: ObjectStorageMimeType
  sha256?: string
  multipart?: LocalTransferPart
}

function accessPayload(input: LocalObjectStorageAccess): string {
  return JSON.stringify({
    version: 1,
    operation: input.operation,
    bucketRole: input.bucketRole,
    objectKey: input.objectKey,
    expiresAtSeconds: input.expiresAtSeconds,
    mimeType: input.mimeType ?? null,
    sha256: input.sha256 ?? null,
    ...(input.multipart ? { multipart: input.multipart } : {}),
  })
}

export function signLocalObjectStorageAccess(
  input: LocalObjectStorageAccess,
  signingSecret: string,
): string {
  return createHmac('sha256', signingSecret)
    .update('contexta:local-object-storage:v1')
    .update(accessPayload(input))
    .digest('hex')
}

export function verifyLocalObjectStorageAccess(input: {
  access: LocalObjectStorageAccess
  signature: string
  signingSecret: string
  now?: Date
}): boolean {
  if (input.access.expiresAtSeconds <= Math.floor((input.now ?? new Date()).getTime() / 1_000)) {
    return false
  }
  const expected = signLocalObjectStorageAccess(input.access, input.signingSecret)
  const supplied = Buffer.from(input.signature, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  return supplied.length === expectedBytes.length && timingSafeEqual(supplied, expectedBytes)
}

function mimeTypeForObjectKey(objectKey: string): ObjectStorageMimeType {
  switch (extname(objectKey).toLowerCase()) {
    case '.wav':
      return 'audio/wav'
    case '.mp3':
      return 'audio/mpeg'
    case '.zip':
      return 'application/zip'
    case '.webp':
      return 'image/webp'
    case '.png':
      return 'image/png'
    default:
      throw new ObjectStorageError({
        message: 'Local object has an unsupported file extension',
        category: 'integrity',
        retryable: false,
      })
  }
}

function mapLocalError(error: unknown): ObjectStorageError {
  if (error instanceof ObjectStorageError) return error
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOENT') {
    return new ObjectStorageError({
      message: 'Object does not exist',
      category: 'not_found',
      retryable: false,
      cause: error,
    })
  }
  return new ObjectStorageError({
    message: 'Local object storage is temporarily unavailable',
    category: 'unavailable',
    retryable: true,
    cause: error,
  })
}

export class LocalObjectStorageProvider implements ObjectStorageProvider {
  readonly adapterKey = 'local'
  private readonly rootDirectory: string
  private readonly origin: string
  readonly multipartTransfer

  constructor(private readonly configuration: LocalObjectStorageConfiguration) {
    this.rootDirectory = resolve(configuration.rootDirectory)
    this.origin = new URL(configuration.origin).origin
    this.multipartTransfer = localMultipartTransfer({
      uploadRoot: resolve(this.rootDirectory, 'transfer-uploads'),
      objectPath: (key) => this.objectPath('transfer', key),
      sign: (objectKey, multipart) =>
        this.signedAccess({
          operation: 'PUT',
          bucketRole: 'transfer',
          objectKey,
          multipart,
          expiresAtSeconds:
            Math.floor(Date.now() / 1_000) + Math.min(configuration.putUrlTtlSeconds, 300),
        }),
      mapError: mapLocalError,
    })
  }

  async putImmutable(
    input: Parameters<ObjectStorageProvider['putImmutable']>[0],
  ): Promise<StoredObject> {
    const target = this.objectPath(input.bucketRole, input.objectKey)
    const expectedSha256 = sha256Bytes(input.bytes)
    if (mimeTypeForObjectKey(input.objectKey) !== input.mimeType) {
      throw new ObjectStorageError({
        message: 'Object file extension does not match its content type',
        category: 'invalid_request',
        retryable: false,
      })
    }
    const temporaryPath = `${target}.${randomUUID()}.tmp`
    try {
      await mkdir(this.bucketDirectory(input.bucketRole), { recursive: true })
      await mkdir(dirname(target), { recursive: true })
      await writeFile(temporaryPath, input.bytes, { flag: 'wx' })
      try {
        await link(temporaryPath, target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const existing = await this.getMetadata(input)
        if (
          existing.sha256 !== expectedSha256 ||
          existing.byteSize !== input.bytes.byteLength ||
          existing.mimeType !== input.mimeType
        ) {
          throw new ObjectStorageError({
            message: 'Immutable object already exists with different content',
            category: 'conflict',
            retryable: false,
          })
        }
        return existing
      }
    } catch (error) {
      throw mapLocalError(error)
    } finally {
      await unlink(temporaryPath).catch(() => undefined)
    }
    const stored = await this.getMetadata(input)
    if (
      stored.sha256 !== expectedSha256 ||
      stored.byteSize !== input.bytes.byteLength ||
      stored.mimeType !== input.mimeType
    ) {
      throw new ObjectStorageError({
        message: 'Stored object failed post-write verification',
        category: 'integrity',
        retryable: false,
      })
    }
    return stored
  }

  async getObject(
    input: Parameters<ObjectStorageProvider['getObject']>[0],
  ): Promise<{ bytes: Uint8Array; mimeType: ObjectStorageMimeType }> {
    const target = this.objectPath(input.bucketRole, input.objectKey)
    try {
      const bytes = new Uint8Array(await readFile(target))
      const actualSha256 = sha256Bytes(bytes)
      if (input.expectedSha256 && input.expectedSha256 !== actualSha256) {
        throw new ObjectStorageError({
          message: 'Stored object failed integrity verification',
          category: 'integrity',
          retryable: false,
        })
      }
      return { bytes, mimeType: mimeTypeForObjectKey(input.objectKey) }
    } catch (error) {
      throw mapLocalError(error)
    }
  }

  async getMetadata(
    input: Parameters<ObjectStorageProvider['getMetadata']>[0],
  ): Promise<ObjectStorageMetadata> {
    const target = this.objectPath(input.bucketRole, input.objectKey)
    try {
      const file = await open(target, 'r')
      try {
        const metadata = await file.stat()
        if (!metadata.isFile()) {
          throw new ObjectStorageError({
            message: 'Stored object is not a regular file',
            category: 'integrity',
            retryable: false,
          })
        }
        const hash = createHash('sha256')
        const buffer = Buffer.allocUnsafe(Math.min(metadata.size, 64 * 1024))
        let offset = 0
        while (offset < metadata.size) {
          const { bytesRead } = await file.read(buffer)
          if (!bytesRead)
            throw new ObjectStorageError({
              category: 'integrity',
              message: 'Stored object ended unexpectedly',
            })
          hash.update(buffer.subarray(0, bytesRead))
          offset += bytesRead
        }
        return {
          storageBackend: this.adapterKey,
          bucketRole: input.bucketRole,
          objectKey: input.objectKey,
          sha256: hash.digest('hex'),
          byteSize: metadata.size,
          mimeType: mimeTypeForObjectKey(input.objectKey),
        }
      } finally {
        await file.close()
      }
    } catch (error) {
      throw mapLocalError(error)
    }
  }

  async presignGet(
    input: Parameters<ObjectStorageProvider['presignGet']>[0],
  ): Promise<PresignedObjectAccess> {
    await this.getMetadata(input)
    const expiresInSeconds = normalizeExpirySeconds(
      input.expiresInSeconds,
      this.configuration.getUrlTtlSeconds,
    )
    return this.signedAccess({
      operation: 'GET',
      bucketRole: input.bucketRole,
      objectKey: input.objectKey,
      expiresAtSeconds: Math.floor(Date.now() / 1_000) + expiresInSeconds,
    })
  }

  async presignPut(
    input: Parameters<ObjectStorageProvider['presignPut']>[0],
  ): Promise<PresignedObjectAccess> {
    assertObjectKey(input.objectKey)
    assertSha256(input.sha256)
    if (mimeTypeForObjectKey(input.objectKey) !== input.mimeType) {
      throw new ObjectStorageError({
        message: 'Object file extension does not match its content type',
        category: 'invalid_request',
        retryable: false,
      })
    }
    const expiresInSeconds = normalizeExpirySeconds(
      input.expiresInSeconds,
      this.configuration.putUrlTtlSeconds,
    )
    return this.signedAccess({
      operation: 'PUT',
      bucketRole: input.bucketRole,
      objectKey: input.objectKey,
      expiresAtSeconds: Math.floor(Date.now() / 1_000) + expiresInSeconds,
      mimeType: input.mimeType,
      sha256: input.sha256,
    })
  }

  async deleteIfMatch(input: Parameters<ObjectStorageProvider['deleteIfMatch']>[0]): Promise<void> {
    assertSha256(input.expectedSha256)
    const metadata = await this.getMetadata(input)
    if (metadata.sha256 !== input.expectedSha256) {
      throw new ObjectStorageError({
        message: 'Object changed before controlled deletion',
        category: 'conflict',
        retryable: false,
      })
    }
    try {
      await unlink(this.objectPath(input.bucketRole, input.objectKey))
    } catch (error) {
      throw mapLocalError(error)
    }
  }

  async healthCheck(): Promise<void> {
    try {
      await Promise.all(
        (['media', 'transfer'] as const).map(async (bucketRole) => {
          const directory = this.bucketDirectory(bucketRole)
          await mkdir(directory, { recursive: true })
          await access(directory, constants.R_OK | constants.W_OK)
        }),
      )
    } catch (error) {
      throw mapLocalError(error)
    }
  }

  private objectPath(bucketRole: ObjectStorageBucketRole, objectKey: string): string {
    assertObjectKey(objectKey)
    const bucketDirectory = this.bucketDirectory(bucketRole)
    const target = resolve(bucketDirectory, objectKey)
    if (!target.startsWith(`${bucketDirectory}${sep}`)) {
      throw new ObjectStorageError({
        message: 'Object key escapes the local storage root',
        category: 'invalid_request',
        retryable: false,
      })
    }
    return target
  }

  private bucketDirectory(bucketRole: ObjectStorageBucketRole): string {
    return resolve(this.rootDirectory, bucketRole)
  }

  private signedAccess(access: LocalObjectStorageAccess): PresignedObjectAccess {
    const encodedKey = access.objectKey.split('/').map(encodeURIComponent).join('/')
    const url = new URL(`/local-object-storage/${access.bucketRole}/${encodedKey}`, this.origin)
    url.searchParams.set('expires', String(access.expiresAtSeconds))
    if (access.mimeType) url.searchParams.set('mimeType', access.mimeType)
    if (access.sha256) url.searchParams.set('sha256', access.sha256)
    if (access.multipart) {
      url.searchParams.set('uploadId', access.multipart.uploadId)
      url.searchParams.set('part', String(access.multipart.part))
      url.searchParams.set('size', String(access.multipart.size))
    }
    url.searchParams.set(
      'signature',
      signLocalObjectStorageAccess(access, this.configuration.signingSecret),
    )
    return {
      url: url.toString(),
      expiresAt: new Date(access.expiresAtSeconds * 1_000),
    }
  }
}
