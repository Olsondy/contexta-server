import { Readable } from 'node:stream'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import {
  assertObjectKey,
  assertSha256,
  isObjectStorageMimeType,
  type MultipartTransferStorage,
  normalizeExpirySeconds,
  type ObjectStorageBucketRole,
  ObjectStorageError,
  type ObjectStorageMetadata,
  type ObjectStorageMimeType,
  type ObjectStorageProvider,
  type PresignedObjectAccess,
  type StoredObject,
  sha256Bytes,
  type TransferPart,
  transferByteStream,
} from './provider'

type RoleConfiguration = {
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

export type S3CompatibleObjectStorageConfiguration = {
  /** Public origin; presigned URLs reach Client devices and browsers. */
  endpoint: string
  /** Optional backend-network origin for server-side calls; presigned URLs never use it. */
  internalEndpoint?: string
  region: string
  media: RoleConfiguration
  transfer: RoleConfiguration
  getUrlTtlSeconds: number
  putUrlTtlSeconds: number
}

type RoleClient = { bucket: string; client: S3Client }

function metadataMimeType(value: string | undefined): ObjectStorageMimeType {
  if (isObjectStorageMimeType(value)) return value
  throw new ObjectStorageError({
    message: 'Stored object has an unsupported content type',
    category: 'integrity',
    retryable: false,
  })
}

function mapS3Error(error: unknown): ObjectStorageError {
  if (error instanceof ObjectStorageError) return error
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  const status = candidate.$metadata?.httpStatusCode
  if (candidate.name === 'NotFound' || candidate.name === 'NoSuchKey' || status === 404) {
    return new ObjectStorageError({
      message: 'Object does not exist',
      category: 'not_found',
      retryable: false,
      cause: error,
    })
  }
  if (candidate.name === 'PreconditionFailed' || status === 409 || status === 412) {
    return new ObjectStorageError({
      message: 'Immutable object already exists',
      category: 'conflict',
      retryable: false,
      cause: error,
    })
  }
  return new ObjectStorageError({
    message: 'Object storage is temporarily unavailable',
    category: 'unavailable',
    retryable: true,
    cause: error,
  })
}

export class S3CompatibleObjectStorageProvider implements ObjectStorageProvider {
  readonly adapterKey = 's3'
  /** Server-side reads, writes and deletes. */
  private readonly roles: Record<ObjectStorageBucketRole, RoleClient>
  /** Presigned URLs, always signed for the public endpoint. */
  private readonly presignRoles: Record<ObjectStorageBucketRole, RoleClient>

  constructor(private readonly configuration: S3CompatibleObjectStorageConfiguration) {
    this.presignRoles = this.createRoles(configuration.endpoint)
    this.roles = configuration.internalEndpoint
      ? this.createRoles(configuration.internalEndpoint)
      : this.presignRoles
  }

  private createRoles(endpoint: string): Record<ObjectStorageBucketRole, RoleClient> {
    const { configuration } = this
    const shared: S3ClientConfig = {
      endpoint,
      region: configuration.region,
      forcePathStyle: true,
      maxAttempts: 2,
      // Presigned uploads do not have a body yet; an automatic empty-body CRC is invalid.
      requestChecksumCalculation: 'WHEN_REQUIRED',
    }
    const role = (credentials: RoleConfiguration): RoleClient => ({
      bucket: credentials.bucket,
      client: new S3Client({
        ...shared,
        credentials: {
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
        },
      }),
    })
    return { media: role(configuration.media), transfer: role(configuration.transfer) }
  }

  async putImmutable(
    input: Parameters<ObjectStorageProvider['putImmutable']>[0],
  ): Promise<StoredObject> {
    assertObjectKey(input.objectKey)
    const sha256 = sha256Bytes(input.bytes)
    const role = this.roles[input.bucketRole]
    const matches = (object: ObjectStorageMetadata) =>
      object.sha256 === sha256 &&
      object.byteSize === input.bytes.byteLength &&
      object.mimeType === input.mimeType
    const reuse = (object: ObjectStorageMetadata) => {
      if (matches(object)) return object
      throw new ObjectStorageError({
        message: 'Immutable object already exists with different metadata',
        category: 'conflict',
        retryable: false,
      })
    }
    // Garage may ignore the PUT precondition. Check before ever sending bytes.
    try {
      return reuse(await this.getMetadata(input))
    } catch (error) {
      if (mapS3Error(error).category !== 'not_found') throw error
    }
    try {
      await role.client.send(
        new PutObjectCommand({
          Bucket: role.bucket,
          Key: input.objectKey,
          Body: input.bytes,
          ContentType: input.mimeType,
          ContentLength: input.bytes.byteLength,
          IfNoneMatch: '*',
          Metadata: { sha256 },
        }),
      )
    } catch (error) {
      const mapped = mapS3Error(error)
      if (mapped.category !== 'conflict') throw mapped
      return reuse(await this.getMetadata(input))
    }
    const stored = await this.getMetadata(input)
    if (!matches(stored)) {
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
    assertObjectKey(input.objectKey)
    const role = this.roles[input.bucketRole]
    try {
      const response = await role.client.send(
        new GetObjectCommand({ Bucket: role.bucket, Key: input.objectKey }),
      )
      if (!response.Body) {
        throw new ObjectStorageError({
          message: 'Stored object response has no body',
          category: 'integrity',
          retryable: false,
        })
      }
      const bytes = await response.Body.transformToByteArray()
      const actualSha256 = sha256Bytes(bytes)
      const recordedSha256 = response.Metadata?.sha256
      if (
        !recordedSha256 ||
        actualSha256 !== recordedSha256 ||
        (input.expectedSha256 && input.expectedSha256 !== actualSha256)
      ) {
        throw new ObjectStorageError({
          message: 'Stored object failed integrity verification',
          category: 'integrity',
          retryable: false,
        })
      }
      return { bytes, mimeType: metadataMimeType(response.ContentType) }
    } catch (error) {
      throw mapS3Error(error)
    }
  }

  async getMetadata(
    input: Parameters<ObjectStorageProvider['getMetadata']>[0],
  ): Promise<ObjectStorageMetadata> {
    assertObjectKey(input.objectKey)
    const role = this.roles[input.bucketRole]
    try {
      const response = await role.client.send(
        new HeadObjectCommand({ Bucket: role.bucket, Key: input.objectKey }),
      )
      const sha256 = response.Metadata?.sha256
      if (!sha256 || response.ContentLength === undefined) {
        throw new ObjectStorageError({
          message: 'Stored object metadata is incomplete',
          category: 'integrity',
          retryable: false,
        })
      }
      assertSha256(sha256)
      return {
        storageBackend: this.adapterKey,
        bucketRole: input.bucketRole,
        objectKey: input.objectKey,
        sha256,
        byteSize: response.ContentLength,
        mimeType: metadataMimeType(response.ContentType),
      }
    } catch (error) {
      throw mapS3Error(error)
    }
  }

  async presignGet(
    input: Parameters<ObjectStorageProvider['presignGet']>[0],
  ): Promise<PresignedObjectAccess> {
    assertObjectKey(input.objectKey)
    const expiresInSeconds = normalizeExpirySeconds(
      input.expiresInSeconds,
      this.configuration.getUrlTtlSeconds,
    )
    const role = this.presignRoles[input.bucketRole]
    try {
      const url = await getSignedUrl(
        role.client,
        new GetObjectCommand({ Bucket: role.bucket, Key: input.objectKey }),
        { expiresIn: expiresInSeconds },
      )
      return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1_000) }
    } catch (error) {
      throw mapS3Error(error)
    }
  }

  async presignPut(
    input: Parameters<ObjectStorageProvider['presignPut']>[0],
  ): Promise<PresignedObjectAccess> {
    assertObjectKey(input.objectKey)
    assertSha256(input.sha256)
    const expiresInSeconds = normalizeExpirySeconds(
      input.expiresInSeconds,
      this.configuration.putUrlTtlSeconds,
    )
    const role = this.presignRoles[input.bucketRole]
    try {
      const url = await getSignedUrl(
        role.client,
        new PutObjectCommand({
          Bucket: role.bucket,
          Key: input.objectKey,
          ContentType: input.mimeType,
          IfNoneMatch: '*',
          Metadata: { sha256: input.sha256 },
        }),
        {
          expiresIn: expiresInSeconds,
          unhoistableHeaders: new Set(['x-amz-meta-sha256']),
        },
      )
      return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1_000) }
    } catch (error) {
      throw mapS3Error(error)
    }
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
    const role = this.roles[input.bucketRole]
    try {
      await role.client.send(new DeleteObjectCommand({ Bucket: role.bucket, Key: input.objectKey }))
    } catch (error) {
      throw mapS3Error(error)
    }
    try {
      await this.getMetadata(input)
    } catch (error) {
      if (error instanceof ObjectStorageError && error.category === 'not_found') return
      throw error
    }
    throw new ObjectStorageError({
      message: 'Object still exists after controlled deletion',
      category: 'unavailable',
      retryable: true,
    })
  }

  // Keep raw SDK errors out of this path. They can include the signed query or upload ID.
  private async transferRequest<T>(objectKey: string, send: (role: RoleClient) => Promise<T>) {
    assertObjectKey(objectKey)
    try {
      return await send(this.roles.transfer)
    } catch (error) {
      const mapped = mapS3Error(error)
      throw new ObjectStorageError({ category: mapped.category, message: mapped.message })
    }
  }

  readonly multipartTransfer: MultipartTransferStorage = {
    create: (key) =>
      this.transferRequest(key, async ({ bucket, client }) => {
        const result = await client.send(
          new CreateMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            ContentType: 'application/octet-stream',
          }),
        )
        if (!result.UploadId) throw new Error('Multipart creation returned no ID')
        return result.UploadId
      }),
    list: (upload) =>
      this.transferRequest(upload.objectKey, async ({ bucket, client }) => {
        const parts: TransferPart[] = []
        let marker: string | undefined
        do {
          const page = await client.send(
            new ListPartsCommand({
              Bucket: bucket,
              Key: upload.objectKey,
              UploadId: upload.uploadId,
              PartNumberMarker: marker,
            }),
          )
          for (const part of page.Parts ?? []) {
            if (!part.PartNumber || part.Size === undefined || !part.ETag)
              throw new Error('Multipart listing returned incomplete metadata')
            parts.push({ number: part.PartNumber, size: part.Size, etag: part.ETag })
          }
          const next = page.NextPartNumberMarker
          if (page.IsTruncated && (!next || next === marker))
            throw new Error('Multipart pagination returned an invalid marker')
          marker = page.IsTruncated ? next : undefined
        } while (marker)
        return parts
      }),
    sign: (upload, part, size) =>
      this.transferRequest(upload.objectKey, async () => {
        const { client, bucket } = this.presignRoles.transfer
        const expiresIn = Math.min(this.configuration.putUrlTtlSeconds, 300)
        const url = await getSignedUrl(
          client,
          new UploadPartCommand({
            Bucket: bucket,
            Key: upload.objectKey,
            UploadId: upload.uploadId,
            PartNumber: part,
            ContentLength: size,
          }),
          { expiresIn },
        )
        return { url, expiresAt: new Date(Date.now() + expiresIn * 1000) }
      }),
    complete: (upload, parts) =>
      this.transferRequest(upload.objectKey, async ({ bucket, client }) => {
        await client.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: upload.objectKey,
            UploadId: upload.uploadId,
            MultipartUpload: {
              Parts: parts.map(({ number, etag }) => ({ PartNumber: number, ETag: etag })),
            },
          }),
        )
      }),
    abort: (upload) =>
      this.transferRequest(upload.objectKey, async ({ bucket, client }) => {
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: upload.objectKey,
            UploadId: upload.uploadId,
          }),
        )
      }),
    size: async (key) => {
      try {
        return await this.transferRequest(key, async ({ bucket, client }) => {
          const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
          if (result.ContentLength === undefined) throw new Error('Transfer size is unavailable')
          return result.ContentLength
        })
      } catch (error) {
        if (error instanceof ObjectStorageError && error.category === 'not_found') return null
        throw error
      }
    },
    read: (key, range, signal) =>
      this.transferRequest(key, async ({ bucket, client }) => {
        const response = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
            Range: range && `bytes=${range.start}-${range.end}`,
          }),
          { abortSignal: signal },
        )
        if (!response.Body || response.ContentLength === undefined)
          throw new Error('Transfer response has no body or length')
        return {
          stream:
            response.Body instanceof Readable
              ? transferByteStream(response.Body)
              : response.Body.transformToWebStream(),
          size: response.ContentLength,
          contentType: response.ContentType,
          metadataSha256: response.Metadata?.sha256,
        }
      }),
    delete: (key) =>
      this.transferRequest(key, async ({ bucket, client }) => {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
      }),
  }

  async healthCheck(): Promise<void> {
    try {
      await Promise.all(
        Object.values(this.roles).map((role) =>
          role.client.send(new HeadBucketCommand({ Bucket: role.bucket })),
        ),
      )
    } catch (error) {
      throw mapS3Error(error)
    }
  }
}
