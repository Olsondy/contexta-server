import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalObjectStorageProvider, sha256Bytes } from '@/modules/object-storage'

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.resetModules()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('local object storage signed route', () => {
  it('accepts a signed browser upload and serves the same persisted bytes', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'contexta-local-route-'))
    roots.push(rootDirectory)
    const origin = 'http://127.0.0.1:3100'
    const signingSecret = 'local-route-test-secret-at-least-thirty-two-characters'
    vi.stubEnv('APP_ENV', 'local')
    vi.stubEnv('DATABASE_URL', 'postgresql://contexta_app:test@127.0.0.1:5432/contexta_test')
    vi.stubEnv('BETTER_AUTH_URL', origin)
    vi.stubEnv('BETTER_AUTH_SECRET', signingSecret)
    vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', rootDirectory)

    const provider = new LocalObjectStorageProvider({
      rootDirectory,
      origin,
      signingSecret,
      getUrlTtlSeconds: 300,
      putUrlTtlSeconds: 300,
    })
    const bytes = new Uint8Array([80, 75, 3, 4, 20, 0, 0, 0])
    const sha256 = sha256Bytes(bytes)
    const upload = await provider.presignPut({
      bucketRole: 'transfer',
      objectKey: 'tts/imports/signed.zip',
      mimeType: 'application/zip',
      sha256,
    })
    const route = await import('@/app/local-object-storage/[bucketRole]/[...objectKey]/route')
    const uploadResponse = await route.PUT(
      new Request(upload.url, {
        method: 'PUT',
        body: bytes,
        headers: {
          'Content-Type': 'application/zip',
          'If-None-Match': '*',
          'x-amz-meta-sha256': sha256,
        },
      }),
      {
        params: Promise.resolve({
          bucketRole: 'transfer',
          objectKey: ['tts', 'imports', 'signed.zip'],
        }),
      },
    )
    expect(uploadResponse.status).toBe(201)

    const download = await provider.presignGet({
      bucketRole: 'transfer',
      objectKey: 'tts/imports/signed.zip',
    })
    const downloadResponse = await route.GET(new Request(download.url), {
      params: Promise.resolve({
        bucketRole: 'transfer',
        objectKey: ['tts', 'imports', 'signed.zip'],
      }),
    })
    expect(downloadResponse.status).toBe(200)
    expect(downloadResponse.headers.get('content-type')).toBe('application/zip')
    expect(new Uint8Array(await downloadResponse.arrayBuffer())).toEqual(bytes)
    expect(downloadResponse.headers.get('accept-ranges')).toBe('bytes')

    const rangeParams = {
      params: Promise.resolve({
        bucketRole: 'transfer',
        objectKey: ['tts', 'imports', 'signed.zip'],
      }),
    }
    const ranged = async (range: string) =>
      route.GET(new Request(download.url, { headers: { Range: range } }), rangeParams)
    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1],
      ['bytes=6-', 6, 7],
      ['bytes=-3', 5, 7],
      ['bytes=4-99', 4, 7],
    ] as const) {
      const response = await ranged(range)
      expect(response.status).toBe(206)
      expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/8`)
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(start, end + 1))
    }
    const unsatisfiable = await ranged('bytes=8-')
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */8')
    expect((await ranged('bytes=0-1,4-5')).status).toBe(200)

    const tunnelDownloadUrl = new URL(download.url)
    tunnelDownloadUrl.host = 'demo.trycloudflare.com'
    tunnelDownloadUrl.protocol = 'https:'
    const tunnelResponse = await route.GET(new Request(tunnelDownloadUrl), {
      params: Promise.resolve({
        bucketRole: 'transfer',
        objectKey: ['tts', 'imports', 'signed.zip'],
      }),
    })
    expect(tunnelResponse.status).toBe(200)
    expect(new Uint8Array(await tunnelResponse.arrayBuffer())).toEqual(bytes)
  })

  it('accepts only the signed transfer part and signed byte count', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'contexta-local-route-'))
    roots.push(rootDirectory)
    const origin = 'http://127.0.0.1:3100'
    const signingSecret = 'local-route-test-secret-at-least-thirty-two-characters'
    vi.stubEnv('APP_ENV', 'test')
    vi.stubEnv('BETTER_AUTH_URL', origin)
    vi.stubEnv('BETTER_AUTH_SECRET', signingSecret)
    vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', rootDirectory)
    const provider = new LocalObjectStorageProvider({
      rootDirectory,
      origin,
      signingSecret,
      getUrlTtlSeconds: 300,
      putUrlTtlSeconds: 300,
    })
    const objectKey = 'tts/imports/chunks.zip'
    const uploadId = await provider.multipartTransfer.create(objectKey)
    const upload = { objectKey, uploadId }
    const { url } = await provider.multipartTransfer.sign(upload, 1, 3)
    const route = await import('@/app/local-object-storage/[bucketRole]/[...objectKey]/route')
    const send = (address: string | URL, body: string, bucketRole = 'transfer') =>
      route.PUT(new Request(address, { method: 'PUT', body }), {
        params: Promise.resolve({ bucketRole, objectKey: objectKey.split('/') }),
      })
    const tampered = new URL(url)
    tampered.searchParams.set('part', '2')
    expect((await send(tampered, 'abc')).status).toBe(403)
    expect((await send(url, 'abc', 'media')).status).toBe(403)
    expect((await send(url, 'abcd')).status).toBe(400)
    expect(await provider.multipartTransfer.list(upload)).toEqual([])
    expect((await send(url, 'abc')).status).toBe(204)
    const parts = await provider.multipartTransfer.list(upload)
    expect(parts).toEqual([{ number: 1, size: 3, etag: expect.any(String) }])
    await provider.multipartTransfer.complete(upload, parts)
    const read = await provider.multipartTransfer.read(objectKey, { start: 1, end: 2 })
    expect(await new Response(read.stream).text()).toBe('bc')
    expect((await send(url, 'abc')).status).toBe(404)
  })

  it.each([
    ['https://dev-api.example.test', 'https://dev-api.example.test'],
    [undefined, 'http://127.0.0.1:3100'],
  ])('signs local URLs on the Client origin %s', async (clientOrigin, expectedOrigin) => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'contexta-local-route-'))
    roots.push(rootDirectory)
    vi.stubEnv('APP_ENV', 'local')
    vi.stubEnv('DATABASE_URL', 'postgresql://contexta_app:test@127.0.0.1:5432/contexta_test')
    vi.stubEnv('BETTER_AUTH_URL', 'http://127.0.0.1:3100')
    vi.stubEnv('BETTER_AUTH_SECRET', 'local-route-test-secret-at-least-thirty-two-characters')
    vi.stubEnv('OBJECT_STORAGE_BACKEND', 'local')
    vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', rootDirectory)
    if (clientOrigin) vi.stubEnv('CLIENT_API_ORIGIN', clientOrigin)
    const { getObjectStorageProvider } = await import('@/modules/object-storage/runtime')

    const bytes = new Uint8Array([1, 2, 3])
    const access = await getObjectStorageProvider('local').presignPut({
      bucketRole: 'transfer',
      objectKey: 'avatars/uploads/signed.png',
      mimeType: 'image/png',
      sha256: sha256Bytes(bytes),
    })
    expect(new URL(access.url).origin).toBe(expectedOrigin)
  })

  it('rejects expired credentials without reading the object', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'contexta-local-route-'))
    roots.push(rootDirectory)
    vi.stubEnv('APP_ENV', 'local')
    vi.stubEnv('DATABASE_URL', 'postgresql://contexta_app:test@127.0.0.1:5432/contexta_test')
    vi.stubEnv('BETTER_AUTH_URL', 'http://127.0.0.1:3100')
    vi.stubEnv('BETTER_AUTH_SECRET', 'local-route-test-secret-at-least-thirty-two-characters')
    vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', rootDirectory)
    const route = await import('@/app/local-object-storage/[bucketRole]/[...objectKey]/route')

    const response = await route.GET(
      new Request(
        'http://127.0.0.1:3100/local-object-storage/media/tts/local/missing.mp3?expires=1&signature=invalid',
      ),
      {
        params: Promise.resolve({
          bucketRole: 'media',
          objectKey: ['tts', 'local', 'missing.mp3'],
        }),
      },
    )
    expect(response.status).toBe(403)
  })
})
