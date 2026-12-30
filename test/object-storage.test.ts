import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { describe, expect, it, vi } from 'vitest'
import {
  FakeObjectStorageProvider,
  ObjectStorageError,
  resetFakeObjectStorage,
  S3CompatibleObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'

describe('Object Storage Provider contract', () => {
  it('shares immutable metadata, integrity, signing, expiry, and controlled-delete behavior', async () => {
    resetFakeObjectStorage()
    const storage = new FakeObjectStorageProvider()
    const bytes = new TextEncoder().encode('fixed transfer package')
    const stored = await storage.putImmutable({
      bucketRole: 'transfer',
      objectKey: 'tts/exports/11111111-1111-4111-8111-111111111111.zip',
      bytes,
      mimeType: 'application/zip',
    })

    expect(await storage.getMetadata(stored)).toEqual(stored)
    await expect(
      storage.getObject({ ...stored, expectedSha256: 'f'.repeat(64) }),
    ).rejects.toMatchObject({
      category: 'integrity',
      retryable: false,
    })
    const getAccess = await storage.presignGet({ ...stored, expiresInSeconds: 30 })
    const putAccess = await storage.presignPut({ ...stored, expiresInSeconds: 45 })
    expect(getAccess.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29_000)
    expect(putAccess.expiresAt.getTime()).toBeGreaterThan(Date.now() + 44_000)

    await expect(
      storage.deleteIfMatch({ ...stored, expectedSha256: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ category: 'conflict' })
    await storage.deleteIfMatch({ ...stored, expectedSha256: stored.sha256 })
    await expect(storage.getMetadata(stored)).rejects.toMatchObject({ category: 'not_found' })
  })

  it('rejects unsafe object keys and invalid signing expiry with stable errors', async () => {
    const storage = new FakeObjectStorageProvider()
    await expect(
      storage.putImmutable({
        bucketRole: 'media',
        objectKey: '../escape.mp3',
        bytes: new Uint8Array([1]),
        mimeType: 'audio/mpeg',
      }),
    ).rejects.toBeInstanceOf(ObjectStorageError)
    await expect(
      storage.presignPut({
        bucketRole: 'media',
        objectKey: 'tts/import/item.mp3',
        mimeType: 'audio/mpeg',
        sha256: sha256Bytes(new Uint8Array([1])),
        expiresInSeconds: 3_601,
      }),
    ).rejects.toMatchObject({ category: 'invalid_request', retryable: false })
  })

  it('never sends a conflicting PUT to storage that ignores If-None-Match', async () => {
    const storage = new S3CompatibleObjectStorageProvider({
      endpoint: 'https://objects.example.test',
      region: 'garage',
      media: { bucket: 'test-media', accessKeyId: 'media-key', secretAccessKey: 'media-secret' },
      transfer: {
        bucket: 'test-transfer',
        accessKeyId: 'transfer-key',
        secretAccessKey: 'transfer-secret',
      },
      getUrlTtlSeconds: 120,
      putUrlTtlSeconds: 90,
    })
    let storedBytes: Uint8Array | undefined
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command) => {
      if (command instanceof PutObjectCommand) {
        // This double unconditionally overwrites its object, like the deployed Garage version.
        if (!(command.input.Body instanceof Uint8Array)) throw new Error('Expected object bytes')
        storedBytes = command.input.Body.slice()
        return {}
      }
      if (command instanceof HeadObjectCommand && storedBytes)
        return {
          ContentLength: storedBytes.length,
          ContentType: 'audio/mpeg',
          Metadata: { sha256: sha256Bytes(storedBytes) },
        }
      throw Object.assign(new Error('missing'), { name: 'NotFound' })
    })
    const bytes = new Uint8Array([1, 2, 3])
    const input = {
      bucketRole: 'media' as const,
      objectKey: 'tts/import/audio.mp3',
      mimeType: 'audio/mpeg' as const,
      bytes,
    }
    try {
      expect(await storage.putImmutable(input)).toMatchObject({ sha256: sha256Bytes(bytes) })
      expect(await storage.putImmutable(input)).toMatchObject({ sha256: sha256Bytes(bytes) })
      await expect(
        storage.putImmutable({ ...input, bytes: new Uint8Array([4, 5, 6]) }),
      ).rejects.toMatchObject({ category: 'conflict' })
      expect(send.mock.calls.map(([command]) => command.constructor.name)).toEqual([
        'HeadObjectCommand',
        'PutObjectCommand',
        'HeadObjectCommand',
        'HeadObjectCommand',
        'HeadObjectCommand',
      ])
      expect(storedBytes).toEqual(bytes)
    } finally {
      send.mockRestore()
    }
  })

  it('signs path-style S3 URLs against the configured endpoint without bucket subdomains', async () => {
    const storage = new S3CompatibleObjectStorageProvider({
      endpoint: 'https://objects.example.test',
      region: 'garage',
      media: { bucket: 'staging-media', accessKeyId: 'media-key', secretAccessKey: 'media-secret' },
      transfer: {
        bucket: 'staging-transfer',
        accessKeyId: 'transfer-key',
        secretAccessKey: 'transfer-secret',
      },
      getUrlTtlSeconds: 120,
      putUrlTtlSeconds: 90,
    })
    const objectKey = 'tts/exports/22222222-2222-4222-8222-222222222222.zip'
    const access = await storage.presignGet({ bucketRole: 'transfer', objectKey })
    const url = new URL(access.url)

    expect(url.hostname).toBe('objects.example.test')
    expect(url.pathname).toBe(`/staging-transfer/${objectKey}`)
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(url.searchParams.get('X-Amz-Expires')).toBe('120')

    const upload = new URL(
      (
        await storage.presignPut({
          bucketRole: 'transfer',
          objectKey,
          mimeType: 'application/zip',
          sha256: 'a'.repeat(64),
        })
      ).url,
    )
    expect(upload.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain(
      'x-amz-meta-sha256',
    )
    expect(upload.searchParams.has('x-amz-meta-sha256')).toBe(false)
    expect(upload.searchParams.has('x-amz-checksum-crc32')).toBe(false)
  })

  it('keeps presigned URLs on the public endpoint while server-side calls use the internal one', async () => {
    const storage = new S3CompatibleObjectStorageProvider({
      endpoint: 'https://objects.example.test',
      internalEndpoint: 'http://contexta-garage:3900',
      region: 'garage',
      media: { bucket: 'staging-media', accessKeyId: 'media-key', secretAccessKey: 'media-secret' },
      transfer: {
        bucket: 'staging-transfer',
        accessKeyId: 'transfer-key',
        secretAccessKey: 'transfer-secret',
      },
      getUrlTtlSeconds: 120,
      putUrlTtlSeconds: 90,
    })
    const objectKey = 'tts/exports/33333333-3333-4333-8333-333333333333.zip'
    const access = await storage.presignGet({ bucketRole: 'media', objectKey })
    expect(new URL(access.url).origin).toBe('https://objects.example.test')

    const hosts: string[] = []
    const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async function (
      this: S3Client,
    ) {
      const endpoint = await this.config.endpoint?.()
      hosts.push(`${endpoint?.protocol}//${endpoint?.hostname}:${endpoint?.port}`)
      throw Object.assign(new Error('missing'), { name: 'NotFound' })
    })
    try {
      await expect(storage.getMetadata({ bucketRole: 'media', objectKey })).rejects.toMatchObject({
        category: 'not_found',
      })
    } finally {
      send.mockRestore()
    }
    expect(hosts).toEqual(['http://contexta-garage:3900'])
  })
})
