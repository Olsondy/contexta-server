import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveResourceStorageBackend } from '@/modules/object-storage/routing-policy'

const state = vi.hoisted(() => ({
  overrides: vi.fn(),
  environment: {} as Record<string, unknown>,
}))

vi.mock('@/config/env', () => ({ getServerEnvironment: () => state.environment }))
vi.mock('@/modules/system-parameters/service', () => ({
  getStorageRoutingConfiguration: async () => ({
    defaultBackend: state.environment.OBJECT_STORAGE_BACKEND,
    overrides: await state.overrides(),
  }),
}))

describe('resource storage routing', () => {
  let root: string

  beforeEach(async () => {
    vi.resetModules()
    state.overrides.mockReset().mockResolvedValue({})
    root = await mkdtemp(join(tmpdir(), 'contexta-routing-'))
    state.environment = {
      APP_ENV: 'local',
      OBJECT_STORAGE_BACKEND: 'local',
      OBJECT_STORAGE_LOCAL_ROOT: root,
      BETTER_AUTH_URL: 'http://127.0.0.1:3100',
      BETTER_AUTH_SECRET: 'storage-routing-test-secret-32-characters',
      OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
      OBJECT_STORAGE_REGION: 'garage',
      OBJECT_STORAGE_MEDIA_BUCKET: 'local-media',
      OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: 'media-key',
      OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY: 'media-secret',
      OBJECT_STORAGE_TRANSFER_BUCKET: 'local-transfer',
      OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: 'transfer-key',
      OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY: 'transfer-secret',
      OBJECT_STORAGE_GET_URL_TTL_SECONDS: 300,
      OBJECT_STORAGE_PUT_URL_TTL_SECONDS: 300,
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it.each(['local', 's3'])(
    'uses the global %s backend for purposes without an override',
    async (backend) => {
      state.environment.OBJECT_STORAGE_BACKEND = backend
      const { getResourceStorageProvider } = await import('@/modules/object-storage/runtime')
      expect((await getResourceStorageProvider('content')).adapterKey).toBe(backend)
      expect((await getResourceStorageProvider('tts_reference')).adapterKey).toBe(backend)
      expect((await getResourceStorageProvider('learner_avatar')).adapterKey).toBe(backend)
    },
  )

  it('overrides only the chosen purpose and preserves a local object after policy changes', async () => {
    const { getResourceStorageProvider, getObjectStorageProvider } = await import(
      '@/modules/object-storage/runtime'
    )
    state.overrides.mockResolvedValue({ tts_reference: 's3', learner_avatar: 's3' })
    const content = await getResourceStorageProvider('content')
    const stored = await content.putImmutable({
      bucketRole: 'media',
      objectKey: 'tts/example.wav',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/wav',
    })
    expect(stored.storageBackend).toBe('local')
    expect((await getResourceStorageProvider('tts_reference')).adapterKey).toBe('s3')
    expect((await getResourceStorageProvider('learner_avatar')).adapterKey).toBe('s3')

    state.overrides.mockResolvedValue({})
    state.environment.OBJECT_STORAGE_BACKEND = 's3'
    expect((await getResourceStorageProvider('content')).adapterKey).toBe('s3')
    const recorded = getObjectStorageProvider(stored.storageBackend)
    expect((await recorded.getObject(stored)).bytes).toEqual(new Uint8Array([1, 2, 3]))
    await recorded.deleteIfMatch({ ...stored, expectedSha256: stored.sha256 })
    await expect(recorded.getObject(stored)).rejects.toMatchObject({ category: 'not_found' })
  })

  it('does not fall back when the database or S3 configuration is unavailable', async () => {
    const { getResourceStorageProvider } = await import('@/modules/object-storage/runtime')
    state.overrides.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(getResourceStorageProvider('content')).rejects.toThrow('database unavailable')
    state.overrides.mockResolvedValue({ tts_reference: 's3' })
    delete state.environment.OBJECT_STORAGE_ENDPOINT
    await expect(getResourceStorageProvider('tts_reference')).rejects.toThrow(
      'OBJECT_STORAGE_ENDPOINT is required',
    )
  })

  it('rejects unknown purposes and invalid backends while allowing every environment to use local', () => {
    expect(
      resolveResourceStorageBackend('avatar_preset', { avatar_preset: 's3' }, 'local', 'local'),
    ).toBe('s3')
    expect(resolveResourceStorageBackend('avatar_preset', {}, 'local', 'local')).toBe('local')
    expect(
      resolveResourceStorageBackend(
        'avatar_preset',
        { avatar_preset: 'local' },
        'production',
        's3',
      ),
    ).toBe('local')
    expect(() =>
      resolveResourceStorageBackend('content', { typo: 'local' }, 'local', 'local'),
    ).toThrow()
    expect(() =>
      resolveResourceStorageBackend('content', { content: 'fake' }, 'local', 'local'),
    ).toThrow()
    expect(resolveResourceStorageBackend('content', { content: 'local' }, 'production', 's3')).toBe(
      'local',
    )
    expect(resolveResourceStorageBackend('content', {}, 'staging', 's3')).toBe('s3')
    expect(resolveResourceStorageBackend('content', {}, 'staging', 'local')).toBe('local')
  })

  it('uses fake storage only in tests and still honors purpose overrides', async () => {
    state.environment.APP_ENV = 'test'
    state.environment.OBJECT_STORAGE_BACKEND = 'fake'
    const { getResourceStorageProvider } = await import('@/modules/object-storage/runtime')
    expect((await getResourceStorageProvider('content')).adapterKey).toBe('fake')
    state.overrides.mockResolvedValue({ content: 'local' })
    expect((await getResourceStorageProvider('content')).adapterKey).toBe('local')
    expect((await getResourceStorageProvider('tts_reference')).adapterKey).toBe('fake')
    expect(() => resolveResourceStorageBackend('content', {}, 'local', 'fake')).toThrow()
  })

  it('allows local recorded objects in deployed environments but keeps fake storage test-only', async () => {
    state.environment.APP_ENV = 'staging'
    const { getObjectStorageProvider } = await import('@/modules/object-storage/runtime')
    expect(getObjectStorageProvider('local').adapterKey).toBe('local')
    expect(() => getObjectStorageProvider('unknown')).toThrow('Unsupported')
    expect(() => getObjectStorageProvider('fake')).toThrow('not allowed')
  })
})
