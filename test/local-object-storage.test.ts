import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LocalObjectStorageProvider,
  sha256Bytes,
  verifyLocalObjectStorageAccess,
} from '@/modules/object-storage'

const roots: string[] = []

async function createProvider() {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'contexta-local-storage-'))
  roots.push(rootDirectory)
  return {
    rootDirectory,
    provider: new LocalObjectStorageProvider({
      rootDirectory,
      origin: 'http://127.0.0.1:3100',
      signingSecret: 'local-object-storage-test-secret-at-least-32-characters',
      getUrlTtlSeconds: 300,
      putUrlTtlSeconds: 300,
    }),
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('local object storage', () => {
  it('persists immutable objects for another provider instance using the same directory', async () => {
    const { provider, rootDirectory } = await createProvider()
    const bytes = new Uint8Array([73, 68, 51, 4, 0, 0, 0, 0])
    const stored = await provider.putImmutable({
      bucketRole: 'media',
      objectKey: 'tts/local/sample.mp3',
      bytes,
      mimeType: 'audio/mpeg',
    })

    const secondProcess = new LocalObjectStorageProvider({
      rootDirectory,
      origin: 'http://127.0.0.1:3100',
      signingSecret: 'local-object-storage-test-secret-at-least-32-characters',
      getUrlTtlSeconds: 300,
      putUrlTtlSeconds: 300,
    })
    await expect(
      secondProcess.getObject({
        bucketRole: 'media',
        objectKey: stored.objectKey,
        expectedSha256: stored.sha256,
      }),
    ).resolves.toEqual({ bytes, mimeType: 'audio/mpeg' })
    await expect(secondProcess.getMetadata(stored)).resolves.toMatchObject({
      storageBackend: 'local',
      sha256: sha256Bytes(bytes),
      byteSize: bytes.byteLength,
    })

    await expect(
      provider.putImmutable({
        bucketRole: 'media',
        objectKey: stored.objectKey,
        bytes: new Uint8Array([1, 2, 3]),
        mimeType: 'audio/mpeg',
      }),
    ).rejects.toMatchObject({ category: 'conflict' })
  })

  it('creates scoped short-lived GET and PUT credentials', async () => {
    const { provider } = await createProvider()
    const bytes = new Uint8Array([80, 75, 3, 4])
    await provider.putImmutable({
      bucketRole: 'transfer',
      objectKey: 'tts/exports/package.zip',
      bytes,
      mimeType: 'application/zip',
    })

    const getAccess = await provider.presignGet({
      bucketRole: 'transfer',
      objectKey: 'tts/exports/package.zip',
      expiresInSeconds: 60,
    })
    const getUrl = new URL(getAccess.url)
    const getExpires = Number(getUrl.searchParams.get('expires'))
    expect(getUrl.origin).toBe('http://127.0.0.1:3100')
    expect(
      verifyLocalObjectStorageAccess({
        access: {
          operation: 'GET',
          bucketRole: 'transfer',
          objectKey: 'tts/exports/package.zip',
          expiresAtSeconds: getExpires,
        },
        signature: getUrl.searchParams.get('signature') ?? '',
        signingSecret: 'local-object-storage-test-secret-at-least-32-characters',
      }),
    ).toBe(true)

    const putAccess = await provider.presignPut({
      bucketRole: 'transfer',
      objectKey: 'tts/imports/package.zip',
      mimeType: 'application/zip',
      sha256: sha256Bytes(bytes),
      expiresInSeconds: 60,
    })
    const putUrl = new URL(putAccess.url)
    expect(
      verifyLocalObjectStorageAccess({
        access: {
          operation: 'PUT',
          bucketRole: 'transfer',
          objectKey: 'tts/imports/package.zip',
          expiresAtSeconds: Number(putUrl.searchParams.get('expires')),
          mimeType: 'application/zip',
          sha256: sha256Bytes(bytes),
        },
        signature: putUrl.searchParams.get('signature') ?? '',
        signingSecret: 'local-object-storage-test-secret-at-least-32-characters',
      }),
    ).toBe(true)
  })

  it('rejects traversal and deletes only the expected immutable content', async () => {
    const { provider } = await createProvider()
    const bytes = new Uint8Array([82, 73, 70, 70])
    const stored = await provider.putImmutable({
      bucketRole: 'media',
      objectKey: 'tts/local/sample.wav',
      bytes,
      mimeType: 'audio/wav',
    })

    await expect(
      provider.getObject({ bucketRole: 'media', objectKey: '../outside.wav' }),
    ).rejects.toMatchObject({ category: 'invalid_request' })
    await expect(
      provider.deleteIfMatch({ ...stored, expectedSha256: '0'.repeat(64) }),
    ).rejects.toMatchObject({ category: 'conflict' })
    await provider.deleteIfMatch({ ...stored, expectedSha256: stored.sha256 })
    await expect(provider.getMetadata(stored)).rejects.toMatchObject({
      category: 'not_found',
    })
  })
})
