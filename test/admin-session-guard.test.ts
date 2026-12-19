import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requireAdminPermission, requireAdminSession } from '@/modules/auth/service'

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }))

vi.mock('@/modules/auth/auth', () => ({
  auth: { api: { getSession: mocks.getSession } },
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))

function sessionWithRole(role: string) {
  return {
    user: { id: 'admin-1', name: 'Operator', email: 'operator@example.com', role },
    session: { id: 'session-1', expiresAt: new Date('2026-12-01T00:00:00Z') },
  }
}

describe('admin session guards', () => {
  beforeEach(() => {
    mocks.getSession.mockReset()
  })

  it('redirects an unauthenticated request before checking permissions', async () => {
    mocks.getSession.mockResolvedValue(null)

    await expect(requireAdminPermission({ content: ['read'] })).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/login;307;',
    })
  })

  it('redirects a session without an admin role to login', async () => {
    mocks.getSession.mockResolvedValue(sessionWithRole('learner'))

    await expect(requireAdminSession()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/login;307;',
    })
  })

  it('redirects to login when the session lookup fails', async () => {
    mocks.getSession.mockRejectedValue(new Error('Session lookup failed'))

    await expect(requireAdminPermission({ content: ['read'] })).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/login;307;',
    })
  })

  it('returns an authenticated operator with the requested permission', async () => {
    const session = sessionWithRole('editor')
    mocks.getSession.mockResolvedValue(session)

    await expect(requireAdminPermission({ content: ['read'] })).resolves.toEqual(session)
  })

  it('redirects an authenticated operator without permission to forbidden', async () => {
    mocks.getSession.mockResolvedValue(sessionWithRole('editor'))

    await expect(requireAdminPermission({ content: ['publish'] })).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;/dashboard/forbidden;307;',
    })
  })
})
