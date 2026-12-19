import { afterEach, describe, expect, it, vi } from 'vitest'

const baseEnvironment = {
  OBJECT_STORAGE_BACKEND: undefined,
  DATABASE_URL: 'postgresql://contexta_app:test@127.0.0.1:5432/contexta_test',
  BETTER_AUTH_URL: 'https://admin.example.com',
  BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-thirty-two-characters',
  PROVIDER_SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'),
  LEARNER_IDENTITY_SECRET_KEY: Buffer.alloc(32, 6).toString('base64'),
  CLIENT_API_ORIGIN: 'https://api.example.com',
  CLIENT_H5_ORIGIN: 'https://h5.example.com',
  CLIENT_H5_QQ_CALLBACK_URL: 'https://h5.example.com/auth/qq/callback',
  WECHAT_MINI_APP_ID: 'wx-app',
  WECHAT_MINI_APP_SECRET: 'wx-secret',
  QQ_CONNECT_APP_ID: 'qq-app',
  QQ_CONNECT_APP_KEY: 'qq-key',
  QQ_OAUTH_CALLBACK_URL: 'https://api.example.com/api/v1/auth/qq/callback',
  OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
  OBJECT_STORAGE_REGION: 'garage',
  OBJECT_STORAGE_MEDIA_BUCKET: 'contexta-test-media',
  OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: 'media-key',
  OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY: 'media-secret',
  OBJECT_STORAGE_TRANSFER_BUCKET: 'contexta-test-transfer',
  OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: 'transfer-key',
  OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY: 'transfer-secret',
  OBJECT_STORAGE_WRITE_STATE_FILE: '/run/contexta/storage-state/status.json',
  OBJECT_STORAGE_LOCAL_ROOT: '/var/lib/contexta/object-storage',
  BADGE_ASSETS_LOCAL_ROOT: '/var/lib/contexta/badge-assets',
} as const

async function loadEnvironment(overrides: Record<string, string | undefined>) {
  vi.resetModules()
  for (const [name, value] of Object.entries({ ...baseEnvironment, ...overrides })) {
    vi.stubEnv(name, value)
  }
  const { getServerEnvironment } = await import('@/config/env')
  return getServerEnvironment()
}

describe('server environment generation governance', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('does not expose a process-wide scheme model mode', async () => {
    const environment = await loadEnvironment({
      APP_ENV: 'local',
      OBJECT_STORAGE_LOCAL_ROOT: undefined,
    })

    expect(environment).not.toHaveProperty('SCHEME_AGENT_MODE')
  })

  it('uses a global backend with environment-appropriate defaults', async () => {
    const environment = await loadEnvironment({
      APP_ENV: 'local',
      OBJECT_STORAGE_LOCAL_ROOT: '.local/object-storage',
    })
    expect(environment.OBJECT_STORAGE_BACKEND).toBe('local')
    expect(environment.OBJECT_STORAGE_LOCAL_ROOT).toBe('.local/object-storage')
    expect((await loadEnvironment({ APP_ENV: 'test' })).OBJECT_STORAGE_BACKEND).toBe('fake')
    expect(
      (await loadEnvironment({ APP_ENV: 'local', OBJECT_STORAGE_BACKEND: 's3' }))
        .OBJECT_STORAGE_BACKEND,
    ).toBe('s3')
    await expect(
      loadEnvironment({ APP_ENV: 'local', OBJECT_STORAGE_BACKEND: 'fake' }),
    ).rejects.toThrow('restricted to test')
  })

  it('requires an explicit persistent badge mount in deployed environments', async () => {
    for (const root of [undefined, '.local/badge-assets']) {
      await expect(
        loadEnvironment({
          APP_ENV: 'staging',
          CONTENT_GENERATION_MOCK: 'false',
          BADGE_ASSETS_LOCAL_ROOT: root,
        }),
      ).rejects.toThrow(/BADGE_ASSETS_LOCAL_ROOT must be an explicit absolute persistent mount/)
    }
  })

  it('supports both S3 and persistent local storage in deployed environments', async () => {
    await expect(
      loadEnvironment({
        APP_ENV: 'staging',
        CONTENT_GENERATION_MOCK: 'false',
        OBJECT_STORAGE_LOCAL_ROOT: undefined,
      }),
    ).rejects.toThrow('OBJECT_STORAGE_LOCAL_ROOT must be an explicit absolute persistent mount')
    await expect(
      loadEnvironment({
        APP_ENV: 'staging',
        CONTENT_GENERATION_MOCK: 'false',
        OBJECT_STORAGE_BACKEND: 'local',
      }),
    ).resolves.toMatchObject({ OBJECT_STORAGE_BACKEND: 'local' })
    await expect(
      loadEnvironment({
        APP_ENV: 'staging',
        CONTENT_GENERATION_MOCK: 'false',
        OBJECT_STORAGE_MEDIA_BUCKET: undefined,
      }),
    ).rejects.toThrowError(/Missing required object storage configuration/)
    await expect(
      loadEnvironment({
        APP_ENV: 'production',
        CONTENT_GENERATION_MOCK: 'false',
        OBJECT_STORAGE_ENDPOINT: 'http://objects.example.com',
      }),
    ).rejects.toThrowError(/OBJECT_STORAGE_ENDPOINT must use HTTPS in production/)
  })

  it('allows production to resolve model readiness from PostgreSQL governance', async () => {
    const environment = await loadEnvironment({
      APP_ENV: 'production',
      CONTENT_GENERATION_MOCK: 'false',
      OBJECT_STORAGE_ENDPOINT: baseEnvironment.OBJECT_STORAGE_ENDPOINT,
      OBJECT_STORAGE_LOCAL_ROOT: baseEnvironment.OBJECT_STORAGE_LOCAL_ROOT,
      OBJECT_STORAGE_REGION: baseEnvironment.OBJECT_STORAGE_REGION,
      OBJECT_STORAGE_MEDIA_BUCKET: baseEnvironment.OBJECT_STORAGE_MEDIA_BUCKET,
      OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: baseEnvironment.OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID,
      OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY:
        baseEnvironment.OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY,
      OBJECT_STORAGE_TRANSFER_BUCKET: baseEnvironment.OBJECT_STORAGE_TRANSFER_BUCKET,
      OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: baseEnvironment.OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID,
      OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY:
        baseEnvironment.OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY,
      OBJECT_STORAGE_WRITE_STATE_FILE: baseEnvironment.OBJECT_STORAGE_WRITE_STATE_FILE,
      BADGE_ASSETS_LOCAL_ROOT: baseEnvironment.BADGE_ASSETS_LOCAL_ROOT,
    })

    expect(environment).toMatchObject({ APP_ENV: 'production', CONTENT_GENERATION_MOCK: false })
  })

  it('applies the production-like authentication and Provider boundary to staging', async () => {
    const environment = await loadEnvironment({
      APP_ENV: 'staging',
      CONTENT_GENERATION_MOCK: 'false',
    })

    expect(environment).toMatchObject({ APP_ENV: 'staging', CONTENT_GENERATION_MOCK: false })

    await expect(
      loadEnvironment({ APP_ENV: 'staging', CONTENT_GENERATION_MOCK: 'true' }),
    ).rejects.toThrowError(/CONTENT_GENERATION_MOCK must be false in staging/)
    await expect(
      loadEnvironment({
        APP_ENV: 'staging',
        CONTENT_GENERATION_MOCK: 'false',
        CLIENT_API_ORIGIN: undefined,
      }),
    ).rejects.toThrowError(/Missing required staging configuration: CLIENT_API_ORIGIN/)
    await expect(
      loadEnvironment({
        APP_ENV: 'staging',
        CONTENT_GENERATION_MOCK: 'false',
        CLIENT_API_ORIGIN: 'http://api.example.com',
      }),
    ).rejects.toThrowError(/CLIENT_API_ORIGIN must use HTTPS in staging/)
  })

  it('allows WeChat-only production without deferred H5 and QQ configuration', async () => {
    vi.resetModules()
    for (const [name, value] of Object.entries({
      DATABASE_URL: baseEnvironment.DATABASE_URL,
      BETTER_AUTH_URL: 'https://admin.example.com',
      BETTER_AUTH_SECRET: baseEnvironment.BETTER_AUTH_SECRET,
      PROVIDER_SECRET_ENCRYPTION_KEY: baseEnvironment.PROVIDER_SECRET_ENCRYPTION_KEY,
      LEARNER_IDENTITY_SECRET_KEY: baseEnvironment.LEARNER_IDENTITY_SECRET_KEY,
      CLIENT_API_ORIGIN: baseEnvironment.CLIENT_API_ORIGIN,
      WECHAT_MINI_APP_ID: baseEnvironment.WECHAT_MINI_APP_ID,
      WECHAT_MINI_APP_SECRET: baseEnvironment.WECHAT_MINI_APP_SECRET,
      APP_ENV: 'production',
      CONTENT_GENERATION_MOCK: 'false',
      OBJECT_STORAGE_ENDPOINT: baseEnvironment.OBJECT_STORAGE_ENDPOINT,
      OBJECT_STORAGE_LOCAL_ROOT: baseEnvironment.OBJECT_STORAGE_LOCAL_ROOT,
      OBJECT_STORAGE_REGION: baseEnvironment.OBJECT_STORAGE_REGION,
      OBJECT_STORAGE_MEDIA_BUCKET: baseEnvironment.OBJECT_STORAGE_MEDIA_BUCKET,
      OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: baseEnvironment.OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID,
      OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY:
        baseEnvironment.OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY,
      OBJECT_STORAGE_TRANSFER_BUCKET: baseEnvironment.OBJECT_STORAGE_TRANSFER_BUCKET,
      OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: baseEnvironment.OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID,
      OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY:
        baseEnvironment.OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY,
      OBJECT_STORAGE_WRITE_STATE_FILE: baseEnvironment.OBJECT_STORAGE_WRITE_STATE_FILE,
      BADGE_ASSETS_LOCAL_ROOT: baseEnvironment.BADGE_ASSETS_LOCAL_ROOT,
    })) {
      vi.stubEnv(name, value)
    }
    for (const name of [
      'CLIENT_H5_ORIGIN',
      'CLIENT_H5_QQ_CALLBACK_URL',
      'QQ_CONNECT_APP_ID',
      'QQ_CONNECT_APP_KEY',
      'QQ_OAUTH_CALLBACK_URL',
    ]) {
      vi.stubEnv(name, undefined)
    }

    const { getServerEnvironment } = await import('@/config/env')

    const environment = getServerEnvironment()

    expect(environment).toMatchObject({ APP_ENV: 'production', WECHAT_MINI_APP_ID: 'wx-app' })
    expect(environment).not.toHaveProperty('CLIENT_H5_ORIGIN')
    expect(environment).not.toHaveProperty('QQ_CONNECT_APP_ID')
  })

  it('rejects a partially configured production H5 and QQ provider', async () => {
    await expect(
      loadEnvironment({
        APP_ENV: 'production',
        CONTENT_GENERATION_MOCK: 'false',
        QQ_CONNECT_APP_KEY: undefined,
      }),
    ).rejects.toThrowError(/Incomplete production H5\/QQ authentication configuration/)
  })

  it('requires fixed HTTPS Client authentication endpoints in production', async () => {
    vi.resetModules()
    vi.stubEnv('DATABASE_URL', baseEnvironment.DATABASE_URL)
    vi.stubEnv('BETTER_AUTH_SECRET', baseEnvironment.BETTER_AUTH_SECRET)
    vi.stubEnv('APP_ENV', 'production')
    vi.stubEnv('CONTENT_GENERATION_MOCK', 'false')
    vi.stubEnv('OBJECT_STORAGE_ENDPOINT', baseEnvironment.OBJECT_STORAGE_ENDPOINT)
    vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', baseEnvironment.OBJECT_STORAGE_LOCAL_ROOT)
    vi.stubEnv('OBJECT_STORAGE_REGION', baseEnvironment.OBJECT_STORAGE_REGION)
    vi.stubEnv('OBJECT_STORAGE_MEDIA_BUCKET', baseEnvironment.OBJECT_STORAGE_MEDIA_BUCKET)
    vi.stubEnv(
      'OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID',
      baseEnvironment.OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID,
    )
    vi.stubEnv(
      'OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY',
      baseEnvironment.OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY,
    )
    vi.stubEnv('OBJECT_STORAGE_TRANSFER_BUCKET', baseEnvironment.OBJECT_STORAGE_TRANSFER_BUCKET)
    vi.stubEnv(
      'OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID',
      baseEnvironment.OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID,
    )
    vi.stubEnv(
      'OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY',
      baseEnvironment.OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY,
    )
    vi.stubEnv('OBJECT_STORAGE_WRITE_STATE_FILE', baseEnvironment.OBJECT_STORAGE_WRITE_STATE_FILE)
    vi.stubEnv('BADGE_ASSETS_LOCAL_ROOT', baseEnvironment.BADGE_ASSETS_LOCAL_ROOT)
    const { getServerEnvironment } = await import('@/config/env')

    expect(() => getServerEnvironment()).toThrowError(/Missing required production configuration/)
  })

  it('rejects an H5 allowlist value that is not an exact origin', async () => {
    await expect(
      loadEnvironment({ APP_ENV: 'local', CLIENT_H5_ORIGIN: 'https://h5.example.com/app' }),
    ).rejects.toThrowError(/CLIENT_H5_ORIGIN must be an exact HTTP origin/)
  })

  it('requires configured callback URLs to stay on their fixed Client origins', async () => {
    await expect(
      loadEnvironment({
        APP_ENV: 'local',
        QQ_OAUTH_CALLBACK_URL: 'https://other.example.com/api/v1/auth/qq/callback',
      }),
    ).rejects.toThrowError(/QQ_OAUTH_CALLBACK_URL must use CLIENT_API_ORIGIN/)
    await expect(
      loadEnvironment({
        APP_ENV: 'local',
        CLIENT_H5_QQ_CALLBACK_URL: 'https://other.example.com/auth/qq/callback',
      }),
    ).rejects.toThrowError(/CLIENT_H5_QQ_CALLBACK_URL must use CLIENT_H5_ORIGIN/)
    await expect(
      loadEnvironment({
        APP_ENV: 'local',
        QQ_OAUTH_CALLBACK_URL: 'https://api.example.com/another/callback',
      }),
    ).rejects.toThrowError(/fixed Client API callback route/)
  })
})
