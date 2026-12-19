import { beforeEach, describe, expect, it, vi } from 'vitest'

const lookupAdminObject = vi.fn()

vi.mock('@/modules/auth/service', () => ({
  requireAdminSession: vi.fn(async () => ({ user: { id: 'admin-1', role: 'publisher' } })),
}))
vi.mock('@/modules/lookup/service', () => ({
  lookupAdminObject: (...args: unknown[]) => lookupAdminObject(...args),
}))

import { lookupAdminObjectAction } from '@/app/dashboard/(protected)/lookup/actions'

describe('command panel ID lookup action', () => {
  beforeEach(() => lookupAdminObject.mockReset())

  it('resolves the trimmed ID with the session role and returns the lookup unchanged', async () => {
    const result = {
      status: 'found',
      matches: [{ kind: 'batch', label: '生成批次', href: '/dashboard/tasks?batch=b-1' }],
    }
    lookupAdminObject.mockResolvedValue(result)

    await expect(lookupAdminObjectAction('  b-1 ')).resolves.toBe(result)
    expect(lookupAdminObject).toHaveBeenCalledWith('b-1', { role: 'publisher' })
  })

  it('passes non-string input through for the service to reject', async () => {
    lookupAdminObject.mockResolvedValue({ status: 'invalid' })

    await expect(lookupAdminObjectAction(42)).resolves.toEqual({ status: 'invalid' })
    expect(lookupAdminObject).toHaveBeenCalledWith(42, { role: 'publisher' })
  })
})
