import { afterEach, describe, expect, it, vi } from 'vitest'
import { adminFetch } from '@/modules/auth/admin-fetch'

afterEach(() => vi.unstubAllGlobals())

describe('admin fetch session expiry', () => {
  it('replaces the page on 401 without passing the response to error or download handlers', async () => {
    const replace = vi.fn()
    const consume = vi.fn()
    vi.stubGlobal('window', { location: { replace } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))

    void adminFetch('/dashboard/tts-packages/download').then(consume, consume)
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/login'))
    expect(consume).not.toHaveBeenCalled()
  })

  it.each([200, 403, 500])('preserves status %s and the response body', async (status) => {
    const replace = vi.fn()
    const response = new Response('response', { status })
    const fetchMock = vi.fn().mockResolvedValue(response)
    vi.stubGlobal('window', { location: { replace } })
    vi.stubGlobal('fetch', fetchMock)
    const init = { method: 'POST', body: 'request' }

    expect(await adminFetch('/dashboard/content-plans/stream', init)).toBe(response)
    expect(fetchMock).toHaveBeenCalledWith('/dashboard/content-plans/stream', init)
    expect(await response.text()).toBe('response')
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not mistake network failures for session expiry', async () => {
    const replace = vi.fn()
    const error = new TypeError('Network unavailable')
    vi.stubGlobal('window', { location: { replace } })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error))
    await expect(adminFetch('/dashboard/content-plans/stream')).rejects.toBe(error)
    expect(replace).not.toHaveBeenCalled()
  })
})
