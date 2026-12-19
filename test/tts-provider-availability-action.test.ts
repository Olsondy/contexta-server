import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  check: vi.fn(),
  availability: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }))
vi.mock('next/navigation', () => ({ unstable_rethrow: vi.fn() }))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => ({ APP_ENV: 'local' }) }))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.permission }))
vi.mock('@/modules/content/tts/governance-service', () => ({
  checkTtsProviderConnection: mocks.check,
  setTtsProviderAvailability: mocks.availability,
}))
vi.mock('@/modules/content/tts/preset-management', () => ({}))
vi.mock('@/modules/content/tts/voice-preparation', () => ({}))

import { setTtsProviderAvailabilityAction } from '@/app/dashboard/(protected)/settings/generation/tts-actions'
import { ContentServiceError } from '@/modules/content/service-contracts'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.permission.mockResolvedValue({ user: { id: 'admin', role: 'admin' } })
  mocks.check.mockResolvedValue({ status: 'passed' })
  mocks.availability.mockResolvedValue({
    id: 'provider',
    status: 'active',
    displayName: '本地语音服务',
  })
})

const run = (enabled = true) =>
  setTtsProviderAvailabilityAction('provider', enabled, {}, new FormData())

describe('speech service activation checks', () => {
  it('checks the current environment before enabling with the same authorized actor', async () => {
    await expect(run()).resolves.toEqual({ success: '本地语音服务已启用' })
    expect(mocks.permission).toHaveBeenCalledWith({ generationConfig: ['write'] })
    expect(mocks.check).toHaveBeenCalledWith(
      { providerVersionId: 'provider', environment: 'local' },
      expect.objectContaining({ adminUserId: 'admin', role: 'admin' }),
    )
    expect(mocks.availability).toHaveBeenCalledWith(
      { providerVersionId: 'provider', enabled: true },
      mocks.check.mock.calls[0]?.[1],
    )
    expect(mocks.check.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.availability.mock.invocationCallOrder[0] as number,
    )
  })

  it('waits for the check to finish before switching services', async () => {
    let finishCheck: (value: { status: 'passed' }) => void = () => {}
    mocks.check.mockReturnValue(
      new Promise<{ status: 'passed' }>((resolve) => {
        finishCheck = resolve
      }),
    )
    const result = run()
    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledOnce())
    expect(mocks.availability).not.toHaveBeenCalled()
    finishCheck({ status: 'passed' })
    await expect(result).resolves.toEqual({ success: '本地语音服务已启用' })
    expect(mocks.availability).toHaveBeenCalledOnce()
  })

  it('preserves the active service when a connection check fails and refreshes the result', async () => {
    mocks.check.mockResolvedValue({ status: 'failed', errorCode: 'INVALID_CREDENTIALS' })
    await expect(run()).resolves.toEqual({
      error: '连接检查失败，未启用：INVALID_CREDENTIALS',
    })
    expect(mocks.availability).not.toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/settings/generation')
  })

  it('does not switch services when the check rejects a deleted or superseded version', async () => {
    mocks.check.mockRejectedValue(new ContentServiceError('请刷新页面后重试', 'INVALID_STATE'))
    await expect(run()).resolves.toEqual({ error: '请刷新页面后重试' })
    expect(mocks.availability).not.toHaveBeenCalled()
  })

  it('preserves activation errors if configuration changes after a successful check', async () => {
    mocks.availability.mockRejectedValue(
      new ContentServiceError('请刷新页面后重试', 'INVALID_STATE'),
    )
    await expect(run()).resolves.toEqual({ error: '请刷新页面后重试' })
    expect(mocks.check).toHaveBeenCalledOnce()
  })

  it('can disable an unreachable service without checking it', async () => {
    await expect(run(false)).resolves.toEqual({ success: '本地语音服务已停用' })
    expect(mocks.check).not.toHaveBeenCalled()
    expect(mocks.availability).toHaveBeenCalledWith(
      { providerVersionId: 'provider', enabled: false },
      expect.objectContaining({ adminUserId: 'admin' }),
    )
  })

  it('does not probe or switch before the operator is authorized', async () => {
    mocks.permission.mockRejectedValue(new Error('Access denied'))
    await expect(run()).resolves.toHaveProperty('error')
    expect(mocks.check).not.toHaveBeenCalled()
    expect(mocks.availability).not.toHaveBeenCalled()
  })
})
