import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/dashboard/(protected)/tts-references/preview/route'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { TtsProviderError } from '@/modules/content/tts/provider-error'

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  preview: vi.fn(),
}))
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }))
vi.mock('@/config/env', () => ({
  getServerEnvironment: () => ({ APP_ENV: 'local', BETTER_AUTH_URL: 'http://127.0.0.1:3100' }),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.permission }))
vi.mock('@/modules/content/tts/reference-preview', () => ({ previewTtsReference: mocks.preview }))

const input = { presetId: 'mimo', confirmed: true }
function request(body = JSON.stringify(input), origin = 'http://127.0.0.1:3100') {
  return new Request('http://127.0.0.1:3100/dashboard/tts-references/preview', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body,
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.permission.mockResolvedValue({ user: { id: 'admin', role: 'admin' } })
  mocks.preview.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/wav' })
})

describe('reference preview endpoint', () => {
  it('returns private audio bytes and passes the authenticated actor and cancellation signal', async () => {
    const req = request()
    const result = await POST(req)
    expect(result.status).toBe(200)
    expect(result.headers.get('Content-Type')).toBe('audio/wav')
    expect(result.headers.get('Cache-Control')).toBe('private, no-store')
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(mocks.permission).toHaveBeenCalledWith({ generationConfig: ['write'] })
    expect(mocks.preview).toHaveBeenCalledExactlyOnceWith(
      input,
      expect.objectContaining({ adminUserId: 'admin', role: 'admin' }),
      req.signal,
    )
  })

  it.each(['https://foreign.invalid', ''])(
    'rejects an untrusted or missing origin (%s)',
    async (origin) => {
      expect((await POST(request(undefined, origin))).status).toBe(403)
      expect(mocks.preview).not.toHaveBeenCalled()
      expect(mocks.permission).not.toHaveBeenCalled()
    },
  )

  it('rejects unauthorized requests before synthesis', async () => {
    mocks.permission.mockRejectedValue(new Error('access denied'))
    await expect(POST(request())).rejects.toThrow('access denied')
    expect(mocks.preview).not.toHaveBeenCalled()
  })

  it.each(['{', 'x'.repeat(16 * 1024 + 1)])(
    'rejects malformed or oversized input',
    async (body) => {
      expect((await POST(request(body))).ok).toBe(false)
      expect(mocks.preview).not.toHaveBeenCalled()
    },
  )

  it('returns a useful validation error without exposing secrets', async () => {
    mocks.preview.mockRejectedValue(new ContentServiceError('请上传参考音频', 'VALIDATION_FAILED'))
    const result = await POST(request())
    expect(result.status).toBe(400)
    expect(await result.json()).toEqual({ error: '请上传参考音频' })
  })

  it('explains that retrying after a provider error may incur another charge', async () => {
    mocks.preview.mockRejectedValue(
      new TtsProviderError({
        message: 'secret provider response',
        category: 'authentication',
        code: 'TTS_HTTP_401',
        retryable: false,
      }),
    )
    const result = await POST(request())
    expect(result.status).toBe(502)
    const body = await result.json()
    expect(body.error).toContain('TTS_HTTP_401')
    expect(body.error).toContain('可能产生费用')
    expect(body.error).not.toContain('secret provider response')
  })
})
