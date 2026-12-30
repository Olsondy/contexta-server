import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  bulkArchive: vi.fn(),
  selectedArchive: vi.fn(),
  session: vi.fn(),
}))

vi.mock('@/modules/auth/service', () => ({ getOptionalAdminSession: mocks.session }))
vi.mock('@/modules/content/tts/export-service', () => ({
  requestAudioPackageExport: mocks.selectedArchive,
  getTtsBulkExportPackageDownload: mocks.bulkArchive,
}))

import { GET } from '@/app/dashboard/(protected)/tts-bulk-exports/[jobId]/download/route'
import { POST } from '@/app/dashboard/(protected)/tts-packages/download/route'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue({ user: { id: 'admin-id', role: 'editor' } })
  mocks.bulkArchive.mockResolvedValue({
    kind: 'inline',
    bytes: new Uint8Array([80, 75, 3, 4]),
    fileName: 'contexta-tts-11111111-1111-4111-8111-111111111111.zip',
  })
  mocks.selectedArchive.mockResolvedValue({
    kind: 'download',
    bytes: new Uint8Array([80, 75, 3, 4]),
    fileName: 'contexta-tts-selected.zip',
    revisionCount: 1,
    itemCount: 4,
  })
})

describe('admin TTS export download', () => {
  it('returns the protected ZIP without persistent caching', async () => {
    const response = await GET(new Request('http://contexta.test/dashboard/tts-export'), {
      params: Promise.resolve({ jobId: '11111111-1111-4111-8111-111111111111' }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toContain('attachment; filename=')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]))
  })

  it('does not expose packages without an administrator session', async () => {
    mocks.session.mockResolvedValue(null)
    const response = await GET(new Request('http://contexta.test/dashboard/tts-export'), {
      params: Promise.resolve({ jobId: '11111111-1111-4111-8111-111111111111' }),
    })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/login')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.bulkArchive).not.toHaveBeenCalled()
  })

  it('redirects authenticated downloads to a short-lived object URL', async () => {
    mocks.bulkArchive.mockResolvedValue({
      kind: 'redirect',
      url: 'https://objects.example.com/transfer/package.zip?signature=test',
      expiresAt: new Date(Date.now() + 300_000),
    })
    const response = await GET(new Request('http://localhost/download'), {
      params: Promise.resolve({ jobId: '44444444-4444-4444-8444-444444444444' }),
    })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toContain('https://objects.example.com/')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('streams a selected export directly without creating a bulk job', async () => {
    const response = await POST(
      new Request('http://contexta.test/dashboard/tts-packages/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { kind: 'word_filter', archived: 'active' },
          kinds: ['card.reading'],
        }),
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('x-contexta-tts-revision-count')).toBe('1')
    expect(mocks.selectedArchive).toHaveBeenCalledOnce()
    expect(mocks.bulkArchive).not.toHaveBeenCalled()
  })

  it('returns an accepted job when the server chooses background export', async () => {
    mocks.selectedArchive.mockResolvedValue({
      kind: 'background',
      jobId: '22222222-2222-4222-8222-222222222222',
    })
    const response = await POST(
      new Request('http://contexta.test/dashboard/tts-packages/download', {
        method: 'POST',
        body: JSON.stringify({
          scope: { kind: 'word_filter', archived: 'active' },
          kinds: ['question.context'],
        }),
      }),
    )
    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toMatchObject({ kind: 'background' })
  })

  it('returns 401 to fetch-based exports when the session expires', async () => {
    mocks.session.mockResolvedValue(null)
    const response = await POST(
      new Request('http://contexta.test/dashboard/tts-packages/download', { method: 'POST' }),
    )
    expect(response.status).toBe(401)
    expect(mocks.selectedArchive).not.toHaveBeenCalled()
  })
})
