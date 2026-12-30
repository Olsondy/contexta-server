import { createHash } from 'node:crypto'

export type ObjectStorageBucketRole = 'media' | 'transfer'
export const objectStorageMimeTypes = [
  'audio/wav',
  'audio/mpeg',
  'application/zip',
  'image/webp',
  'image/png',
] as const
export type ObjectStorageMimeType = (typeof objectStorageMimeTypes)[number]

export function isObjectStorageMimeType(value: unknown): value is ObjectStorageMimeType {
  return objectStorageMimeTypes.some((mimeType) => mimeType === value)
}

export type StoredObject = {
  storageBackend: string
  bucketRole: ObjectStorageBucketRole
  objectKey: string
  sha256: string
  byteSize: number
  mimeType: ObjectStorageMimeType
}

export type ObjectStorageMetadata = StoredObject

export type PresignedObjectAccess = {
  url: string
  expiresAt: Date
}

export type ObjectStorageErrorCategory =
  | 'invalid_request'
  | 'not_found'
  | 'conflict'
  | 'integrity'
  | 'unavailable'

export class ObjectStorageError extends Error {
  readonly category: ObjectStorageErrorCategory
  readonly retryable: boolean

  constructor(input: {
    message: string
    category: ObjectStorageErrorCategory
    retryable?: boolean
    cause?: unknown
  }) {
    super(input.message, { cause: input.cause })
    this.name = 'ObjectStorageError'
    this.category = input.category
    this.retryable = input.retryable ?? input.category === 'unavailable'
  }
}

export type TransferPart = { number: number; size: number; etag: string }
export type TransferUpload = { objectKey: string; uploadId: string }

/** Multipart access is limited to the private transfer bucket. */
export interface MultipartTransferStorage {
  create(objectKey: string): Promise<string>
  list(upload: TransferUpload): Promise<TransferPart[]>
  sign(upload: TransferUpload, part: number, size: number): Promise<PresignedObjectAccess>
  complete(upload: TransferUpload, parts: TransferPart[]): Promise<void>
  abort(upload: TransferUpload): Promise<void>
  size(objectKey: string): Promise<number | null>
  read(
    objectKey: string,
    range?: { start: number; end: number },
  ): Promise<{
    stream: ReadableStream<Uint8Array>
    size: number
  }>
  delete(objectKey: string): Promise<void>
}

export interface ObjectStorageProvider {
  readonly multipartTransfer?: MultipartTransferStorage
  readonly adapterKey: string
  assertWritable?(): Promise<void>
  putImmutable(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
    bytes: Uint8Array
    mimeType: ObjectStorageMimeType
  }): Promise<StoredObject>
  getObject(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
    expectedSha256?: string
  }): Promise<{ bytes: Uint8Array; mimeType: ObjectStorageMimeType }>
  getMetadata(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
  }): Promise<ObjectStorageMetadata>
  presignGet(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
    expiresInSeconds?: number
  }): Promise<PresignedObjectAccess>
  presignPut(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
    mimeType: ObjectStorageMimeType
    sha256: string
    expiresInSeconds?: number
  }): Promise<PresignedObjectAccess>
  deleteIfMatch(input: {
    bucketRole: ObjectStorageBucketRole
    objectKey: string
    expectedSha256: string
  }): Promise<void>
  healthCheck(): Promise<void>
}

export async function assertObjectStorageWritable(storage: ObjectStorageProvider): Promise<void> {
  await storage.assertWritable?.()
}

const sha256Pattern = /^[a-f0-9]{64}$/

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function assertObjectKey(objectKey: string): void {
  if (
    objectKey.length === 0 ||
    objectKey.length > 1_024 ||
    objectKey.startsWith('/') ||
    objectKey.includes('\\') ||
    objectKey.split('/').some((part) => part.length === 0 || part === '.' || part === '..')
  ) {
    throw new ObjectStorageError({
      message: 'Object key is invalid',
      category: 'invalid_request',
      retryable: false,
    })
  }
}

export function assertSha256(sha256: string): void {
  if (!sha256Pattern.test(sha256)) {
    throw new ObjectStorageError({
      message: 'Object SHA-256 is invalid',
      category: 'invalid_request',
      retryable: false,
    })
  }
}

export function normalizeExpirySeconds(value: number | undefined, fallback: number): number {
  const expiresInSeconds = value ?? fallback
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 3_600) {
    throw new ObjectStorageError({
      message: 'Presigned URL expiry must be between 1 and 3600 seconds',
      category: 'invalid_request',
      retryable: false,
    })
  }
  return expiresInSeconds
}
