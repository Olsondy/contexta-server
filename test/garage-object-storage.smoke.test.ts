import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { S3CompatibleObjectStorageProvider, sha256Bytes } from '@/modules/object-storage'

const smokeEnabled = Boolean(
  process.env.GARAGE_SMOKE_ENDPOINT &&
    process.env.GARAGE_SMOKE_MEDIA_BUCKET &&
    process.env.GARAGE_SMOKE_MEDIA_ACCESS_KEY_ID &&
    process.env.GARAGE_SMOKE_MEDIA_SECRET_ACCESS_KEY &&
    process.env.GARAGE_SMOKE_TRANSFER_BUCKET &&
    process.env.GARAGE_SMOKE_TRANSFER_ACCESS_KEY_ID &&
    process.env.GARAGE_SMOKE_TRANSFER_SECRET_ACCESS_KEY,
)
const smokeConfiguration = {
  endpoint: process.env.GARAGE_SMOKE_ENDPOINT ?? 'http://127.0.0.1:3900',
  region: process.env.GARAGE_SMOKE_REGION ?? 'garage',
  media: {
    bucket: process.env.GARAGE_SMOKE_MEDIA_BUCKET ?? 'smoke-media',
    accessKeyId: process.env.GARAGE_SMOKE_MEDIA_ACCESS_KEY_ID ?? 'not-configured',
    secretAccessKey: process.env.GARAGE_SMOKE_MEDIA_SECRET_ACCESS_KEY ?? 'not-configured',
  },
  transfer: {
    bucket: process.env.GARAGE_SMOKE_TRANSFER_BUCKET ?? 'smoke-transfer',
    accessKeyId: process.env.GARAGE_SMOKE_TRANSFER_ACCESS_KEY_ID ?? 'not-configured',
    secretAccessKey: process.env.GARAGE_SMOKE_TRANSFER_SECRET_ACCESS_KEY ?? 'not-configured',
  },
  getUrlTtlSeconds: 30,
  putUrlTtlSeconds: 30,
}

describe.skipIf(!smokeEnabled)('real Garage object storage smoke', () => {
  const storage = new S3CompatibleObjectStorageProvider(smokeConfiguration)
  const objectKey = `smoke/${randomUUID()}.zip`
  const directObjectKey = `smoke/${randomUUID()}.zip`
  const expiredObjectKey = `smoke/${randomUUID()}.zip`
  const bytes = new TextEncoder().encode('contexta Garage smoke')
  // Leave time for a public HTTPS round trip and sub-second host clock skew.
  const expirySeconds = 5

  afterAll(async () => {
    try {
      await storage.deleteIfMatch({
        bucketRole: 'transfer',
        objectKey,
        expectedSha256: sha256Bytes(bytes),
      })
    } catch {}
    try {
      await storage.deleteIfMatch({
        bucketRole: 'transfer',
        objectKey: directObjectKey,
        expectedSha256: sha256Bytes(bytes),
      })
    } catch {}
  })

  it('keeps buckets private and supports verified writes, signed reads, expiry, and deletion', async () => {
    await storage.healthCheck()
    const anonymous = await fetch(
      `${smokeConfiguration.endpoint}/${smokeConfiguration.transfer.bucket}/${objectKey}`,
    )
    expect([401, 403, 404]).toContain(anonymous.status)
    const anonymousPut = await fetch(
      `${smokeConfiguration.endpoint}/${smokeConfiguration.transfer.bucket}/${directObjectKey}`,
      { method: 'PUT', body: bytes },
    )
    expect([401, 403]).toContain(anonymousPut.status)

    const stored = await storage.putImmutable({
      bucketRole: 'transfer',
      objectKey,
      bytes,
      mimeType: 'application/zip',
    })
    expect(await storage.getMetadata(stored)).toEqual(stored)
    expect((await storage.getObject({ ...stored, expectedSha256: stored.sha256 })).bytes).toEqual(
      bytes,
    )

    const signed = await storage.presignGet({
      bucketRole: 'transfer',
      objectKey,
      expiresInSeconds: expirySeconds,
    })
    expect((await fetch(signed.url)).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, (expirySeconds + 1) * 1_000))
    expect((await fetch(signed.url)).status).toBeGreaterThanOrEqual(400)

    const direct = await storage.presignPut({
      bucketRole: 'transfer',
      objectKey: directObjectKey,
      mimeType: 'application/zip',
      sha256: sha256Bytes(bytes),
      expiresInSeconds: 30,
    })
    expect(
      (
        await fetch(direct.url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/zip',
            'If-None-Match': '*',
            'x-amz-meta-sha256': sha256Bytes(bytes),
          },
          body: bytes,
        })
      ).ok,
    ).toBe(true)
    expect(
      await storage.getMetadata({ bucketRole: 'transfer', objectKey: directObjectKey }),
    ).toMatchObject({ sha256: sha256Bytes(bytes), mimeType: 'application/zip' })

    const expiredPut = await storage.presignPut({
      bucketRole: 'transfer',
      objectKey: expiredObjectKey,
      mimeType: 'application/zip',
      sha256: sha256Bytes(bytes),
      expiresInSeconds: expirySeconds,
    })
    await new Promise((resolve) => setTimeout(resolve, (expirySeconds + 1) * 1_000))
    expect(
      await fetch(expiredPut.url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/zip',
          'If-None-Match': '*',
          'x-amz-meta-sha256': sha256Bytes(bytes),
        },
        body: bytes,
      }),
    ).not.toMatchObject({ ok: true })

    await storage.deleteIfMatch({
      bucketRole: 'transfer',
      objectKey,
      expectedSha256: stored.sha256,
    })
    await expect(storage.getMetadata(stored)).rejects.toMatchObject({ category: 'not_found' })
  }, 30_000)
})
