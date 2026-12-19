import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareWordbookGenerationAction } from '@/app/dashboard/actions/wordbook-generation'
import { ContentServiceError } from '@/modules/content/service-contracts'

const mocks = vi.hoisted(() => ({
  requireAdminPermission: vi.fn(),
  createHandoff: vi.fn(),
}))
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }))
vi.mock('@/modules/auth/service', () => ({
  requireAdminPermission: mocks.requireAdminPermission,
}))
vi.mock('@/modules/content/generation/wordbook-generation-service', () => ({
  createWordbookGenerationHandoff: mocks.createHandoff,
}))

describe('wordbook generation Server Action', () => {
  const input = { wordbookId: 'book', wordIds: ['word'] }
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdminPermission.mockResolvedValue({ user: { id: 'operator', role: 'editor' } })
  })

  it('checks content update permission and returns only the validated server handoff', async () => {
    const result = {
      conversationId: 'conversation',
      prefill: 'server scope and words',
      ownerId: 'operator',
    }
    mocks.createHandoff.mockResolvedValueOnce(result)
    expect(await prepareWordbookGenerationAction(input)).toEqual(result)
    expect(mocks.requireAdminPermission).toHaveBeenCalledWith({ content: ['update'] })
    expect(mocks.createHandoff).toHaveBeenCalledWith(
      input,
      expect.objectContaining({
        adminUserId: 'operator',
        role: 'editor',
        requestId: expect.stringMatching(/^req_/),
      }),
    )
  })

  it('does not call the service when authorization fails', async () => {
    mocks.requireAdminPermission.mockRejectedValueOnce(new Error('forbidden'))
    await expect(prepareWordbookGenerationAction(input)).rejects.toThrow('forbidden')
    expect(mocks.createHandoff).not.toHaveBeenCalled()
  })

  it('surfaces actionable validation errors and hides unexpected database details', async () => {
    mocks.createHandoff.mockRejectedValueOnce(
      new ContentServiceError('请刷新词本后重新选择', 'INVALID_STATE'),
    )
    expect(await prepareWordbookGenerationAction(input)).toEqual({ error: '请刷新词本后重新选择' })
    mocks.createHandoff.mockRejectedValueOnce(new Error('database password and SQL details'))
    expect(await prepareWordbookGenerationAction(input)).toEqual({
      error: '未能带入内容助手，请稍后重试。',
    })
  })
})
