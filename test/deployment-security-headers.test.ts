import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerEnvironment } from '@/config/env'

type PolicyEnvironment = Pick<ServerEnvironment, 'APP_ENV' | 'OBJECT_STORAGE_ENDPOINT'>

const mocks = vi.hoisted(() => ({ environment: {} as PolicyEnvironment }))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => mocks.environment }))

import { proxy } from '@/proxy'
import nextConfig from '../next.config'

function loadContentSecurityPolicy(environment: PolicyEnvironment, nodeEnvironment = 'production') {
  mocks.environment = environment
  vi.stubEnv('NODE_ENV', nodeEnvironment)
  const response = proxy()
  expect(response.headers.get('x-middleware-next')).toBe('1')
  const policy = response.headers.get('Content-Security-Policy')
  expect(policy).not.toBeNull()
  return policy as string
}

describe('deployment security headers', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('keeps local development WebSocket support without forcing HTTPS upgrades', () => {
    const policy = loadContentSecurityPolicy({ APP_ENV: 'local' }, 'development')

    expect(policy).toContain("connect-src 'self' ws:")
    expect(policy).toContain("media-src 'self' blob:;")
    expect(policy).toContain("img-src 'self' data:;")
    expect(policy).toContain("'unsafe-eval'")
    expect(policy).not.toContain('upgrade-insecure-requests')
  })

  it.each(['staging', 'production'] as const)(
    'allows local preview blobs and the configured S3 media origin in %s',
    (APP_ENV) => {
      const policy = loadContentSecurityPolicy({
        APP_ENV,
        OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
      })

      expect(policy).toContain("media-src 'self' blob: https://objects.example.com;")
      expect(policy).toContain("font-src 'self' https://assets.mycontexta.com;")
      expect(policy).toContain("connect-src 'self'")
      expect(policy).not.toContain("connect-src 'self' ws:")
      expect(policy).not.toContain("'unsafe-eval'")
      expect(policy).not.toContain('*')
      expect(policy).toContain('upgrade-insecure-requests')
    },
  )

  it('reads different runtime origins from the same compiled proxy', () => {
    const staging = loadContentSecurityPolicy({
      APP_ENV: 'staging',
      OBJECT_STORAGE_ENDPOINT: 'https://staging-objects.example.com',
    })
    const production = loadContentSecurityPolicy({
      APP_ENV: 'production',
      OBJECT_STORAGE_ENDPOINT: 'https://production-objects.example.com',
    })

    expect(staging).toContain("media-src 'self' blob: https://staging-objects.example.com;")
    expect(production).toContain("media-src 'self' blob: https://production-objects.example.com;")
    expect(production).not.toContain('https://staging-objects.example.com')
  })

  it('allows the configured S3 endpoint alongside local content', () => {
    const policy = loadContentSecurityPolicy({
      APP_ENV: 'local',
      OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
    })
    expect(policy).toContain("media-src 'self' blob: https://objects.example.com;")
    expect(policy).toContain("connect-src 'self' ws: https://objects.example.com")
  })

  it('permits preview blob URLs only for media playback', () => {
    const policy = loadContentSecurityPolicy({
      APP_ENV: 'production',
      OBJECT_STORAGE_ENDPOINT: 'https://objects.example.com',
    })
    const directives = policy.split(';').map((directive) => directive.trim().split(/\s+/u))
    expect(directives.filter((directive) => directive.includes('blob:'))).toEqual([
      ['media-src', "'self'", 'blob:', 'https://objects.example.com'],
    ])
  })

  it('does not emit a second static CSP that would block the runtime media origin', async () => {
    const routeHeaders = await nextConfig.headers?.()
    const globalHeaders = routeHeaders?.find((route) => route.source === '/:path*')?.headers

    expect(
      globalHeaders?.find((header) => header.key === 'Content-Security-Policy'),
    ).toBeUndefined()
    expect(globalHeaders).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' })
    expect(globalHeaders).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' })
  })
})
