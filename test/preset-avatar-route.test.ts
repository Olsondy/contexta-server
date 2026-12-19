import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, OPTIONS } from '@/app/preset-avatar-files/[...assetPath]/route'
import { learnerAvatarPresetPath } from '@/modules/learner-identity/profile'
import nextConfig from '../next.config'

const state = vi.hoisted(() => ({
  environment: { APP_ENV: 'local', OBJECT_STORAGE_BACKEND: 'local' },
  overrides: vi.fn(),
  defaultBackend: vi.fn(),
}))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => state.environment }))
vi.mock('@/modules/system-parameters/service', () => ({
  getStorageRoutingConfiguration: async () => ({
    defaultBackend: await state.defaultBackend(),
    overrides: await state.overrides(),
  }),
}))

const path = learnerAvatarPresetPath('anonymous-avatar-01')
function get(assetPath = ['v1', 'anonymous-avatar-01.webp']) {
  return GET(new Request(`http://127.0.0.1:3100${path}`), {
    params: Promise.resolve({ assetPath }),
  })
}

beforeEach(() => {
  state.environment = { APP_ENV: 'local', OBJECT_STORAGE_BACKEND: 'local' }
  state.overrides.mockReset().mockResolvedValue({})
  state.defaultBackend.mockReset().mockResolvedValue('local')
})
afterEach(() => vi.unstubAllGlobals())

describe('preset avatar delivery', () => {
  it('routes before public files and does not cache errors through static headers', async () => {
    const rewrites = await nextConfig.rewrites?.()
    expect(rewrites).toMatchObject({
      beforeFiles: expect.arrayContaining([
        { source: '/avatars/:assetPath*', destination: '/preset-avatar-files/:assetPath*' },
      ]),
    })
    expect(
      (await nextConfig.headers?.())?.find(({ source }) => source === '/avatars/:path*'),
    ).toBeUndefined()
  })

  it('serves the versioned local source when no override is configured', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(`public${path}`))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads the public bucket for the S3 override and observes later parameter changes', async () => {
    const bytes = new Uint8Array([82, 73, 70, 70])
    const fetch = vi.fn().mockResolvedValue(
      new Response(bytes, {
        headers: { 'content-type': 'image/webp' },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    state.overrides.mockResolvedValue({ avatar_preset: 's3' })
    const response = await get()
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
    expect(fetch).toHaveBeenCalledWith(new URL(`https://assets.mycontexta.com${path}`), {
      cache: 'no-store',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    })
    state.overrides.mockResolvedValue({})
    const local = await get()
    expect(Buffer.from(await local.arrayBuffer())).toEqual(await readFile(`public${path}`))
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('uses the global S3 backend without an override in deployed environments', async () => {
    state.environment = { APP_ENV: 'staging', OBJECT_STORAGE_BACKEND: 's3' }
    state.defaultBackend.mockResolvedValue('s3')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1]), {
          headers: { 'content-type': 'image/webp' },
        }),
      ),
    )
    expect((await get()).status).toBe(200)
  })

  it.each([
    ['v1', 'anonymous-avatar-21.webp'],
    ['v2', 'anonymous-avatar-01.webp'],
    ['v1', 'anonymous-avatar-01.png'],
    ['v1', '..', 'anonymous-avatar-01.webp'],
  ])('rejects unregistered paths %j without accessing storage', async (...assetPath) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const response = await get(assetPath)
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(state.overrides).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([404, 403, 500])(
    'does not fall back to an existing local file on S3 HTTP %s',
    async (status) => {
      state.overrides.mockResolvedValue({ avatar_preset: 's3' })
      state.defaultBackend.mockResolvedValue('s3')
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })))
      const response = await get()
      expect(response.status).toBe(status === 404 ? 404 : 503)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.text()).toBe('')
    },
  )

  it('does not fall back on network or parameter read failures', async () => {
    state.overrides.mockResolvedValue({ avatar_preset: 's3' })
    state.defaultBackend.mockResolvedValue('s3')
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    expect((await get()).status).toBe(503)
    state.overrides.mockRejectedValue(new Error('database unavailable'))
    expect((await get()).status).toBe(503)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects a non-image upstream response', async () => {
    state.overrides.mockResolvedValue({ avatar_preset: 's3' })
    state.defaultBackend.mockResolvedValue('s3')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html>error</html>', {
          headers: { 'content-type': 'text/html' },
        }),
      ),
    )
    expect((await get()).status).toBe(503)
  })

  it('supports cross-origin image preflight', () => {
    const response = OPTIONS()
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS')
  })
})
