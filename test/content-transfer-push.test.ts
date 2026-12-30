import { generateKeyPairSync } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { requestContentPush } from '@/modules/content-transfer/push-client'
import { pushOrigin, signedPartUrl } from '@/modules/content-transfer/push-signature'

vi.mock('@/config/env', () => ({ getServerEnvironment: () => ({ APP_ENV: 'test' }) }))

it('allows HTTPS origins only and limits the HTTP exception to loopback in test', () => {
  expect(pushOrigin('https://admin.example.com/')).toBe('https://admin.example.com')
  expect(pushOrigin('http://127.0.0.1:3101', true)).toBe('http://127.0.0.1:3101')
  for (const input of [
    'https://user@admin.example.com',
    'https://admin.example.com/path',
    'https://admin.example.com\\',
    'https://admin.example.com/?',
    'https://admin.example.com/?k=v',
    'https://admin.example.com/#',
    'http://127.0.0.1:3101',
  ])
    expect(() => pushOrigin(input)).toThrow()
  expect(() => pushOrigin('http://localhost:3101', true)).toThrow()
  expect(() => signedPartUrl('http://admin.example.com/part?signature=value', true)).toThrow()
  expect(() => signedPartUrl('https://user@admin.example.com/part', false)).toThrow()
  expect(signedPartUrl('https://objects.example.com/part?signature=value', false)).toBe(
    'https://objects.example.com/part?signature=value',
  )
})

it('sends a signed protocol request with redirects and ambient credentials disabled', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('untrusted details'))
  vi.stubGlobal('fetch', fetch)
  try {
    await expect(
      requestContentPush(
        'https://admin.example.com',
        {
          key: generateKeyPairSync('ed25519').privateKey,
          fingerprint: 'a'.repeat(64),
        },
        'GET',
        '/ping',
      ),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith(
      new URL('https://admin.example.com/api/content-transfer/ping'),
      {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ 'x-ctxa-signature': expect.any(String) }),
      },
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
