import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/modules/content/tts/providers'

const mocks = vi.hoisted(() => ({
  asset: vi.fn(),
  getObject: vi.fn(),
  getMetadata: vi.fn(),
  presignGet: vi.fn(),
  session: vi.fn(),
  adapterKey: 'fake',
}))

vi.mock('@/modules/auth/service', () => ({ getOptionalAdminSession: mocks.session }))
vi.mock('@/modules/content/tts/admin-query', () => ({ getAdminAudioAsset: mocks.asset }))
vi.mock('@/modules/object-storage', () => ({
  getObjectStorageProvider: () => ({
    adapterKey: mocks.adapterKey,
    getObject: mocks.getObject,
    getMetadata: mocks.getMetadata,
    presignGet: mocks.presignGet,
  }),
}))

import { GET } from '@/app/dashboard/(protected)/audio-assets/[audioAssetId]/playback/route'

const seed = 'a'.repeat(64)
const bytes = createDeterministicFakeWav(seed)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.adapterKey = 'fake'
  mocks.session.mockResolvedValue({ user: { id: 'admin-id', role: 'editor' } })
  mocks.getObject.mockResolvedValue({ bytes, mimeType: 'audio/wav' })
  mocks.asset.mockResolvedValue({
    storageBackend: 'fake',
    objectKey: `tts/fake/${seed}.wav`,
    mimeType: 'audio/wav',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byteSize: bytes.byteLength,
  })
})

describe('admin Audio Asset playback', () => {
  it('returns verified Fake audio without a persistent public URL', async () => {
    const response = await GET(new Request('http://contexta.test/dashboard/audio'), {
      params: Promise.resolve({ audioAssetId: '11111111-1111-4111-8111-111111111111' }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('audio/wav')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(
      Buffer.from(await response.arrayBuffer())
        .subarray(0, 4)
        .toString('ascii'),
    ).toBe('RIFF')
  })

  it('does not expose audio without an administrator session', async () => {
    mocks.session.mockResolvedValue(null)
    const response = await GET(new Request('http://contexta.test/dashboard/audio'), {
      params: Promise.resolve({ audioAssetId: '11111111-1111-4111-8111-111111111111' }),
    })
    expect(response.status).toBe(401)
    expect(mocks.asset).not.toHaveBeenCalled()
  })

  it('redirects local audio within the current page origin', async () => {
    mocks.adapterKey = 'local'
    mocks.asset.mockResolvedValue({
      storageBackend: 'local',
      objectKey: 'tts/local/sample.mp3',
      mimeType: 'audio/mpeg',
      sha256: seed,
      byteSize: 4,
    })
    mocks.getMetadata.mockResolvedValue({ sha256: seed, mimeType: 'audio/mpeg', byteSize: 4 })
    mocks.presignGet.mockResolvedValue({
      url: 'https://tunnel.example.com/local-object-storage/media/tts/local/sample.mp3?expires=1&signature=abc',
    })

    const response = await GET(new Request('http://127.0.0.1:3100/dashboard/audio'), {
      params: Promise.resolve({ audioAssetId: '11111111-1111-4111-8111-111111111111' }),
    })

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      '/local-object-storage/media/tts/local/sample.mp3?expires=1&signature=abc',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('keeps external storage redirects absolute', async () => {
    mocks.adapterKey = 's3'
    mocks.asset.mockResolvedValue({
      storageBackend: 's3',
      objectKey: 'tts/s3/sample.mp3',
      mimeType: 'audio/mpeg',
      sha256: seed,
      byteSize: 4,
    })
    mocks.getMetadata.mockResolvedValue({ sha256: seed, mimeType: 'audio/mpeg', byteSize: 4 })
    mocks.presignGet.mockResolvedValue({
      url: 'https://objects.example.com/media/tts/s3/sample.mp3?signature=abc',
    })

    const response = await GET(new Request('https://admin.example.com/dashboard/audio'), {
      params: Promise.resolve({ audioAssetId: '11111111-1111-4111-8111-111111111111' }),
    })

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'https://objects.example.com/media/tts/s3/sample.mp3?signature=abc',
    )
  })
})
