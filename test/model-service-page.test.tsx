import { beforeEach, describe, expect, it, vi } from 'vitest'
import GenerationSettingsPage from '@/app/dashboard/(protected)/settings/generation/page'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  workbench: vi.fn(),
  calls: vi.fn(),
  tts: vi.fn(),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminSession: mocks.auth }))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => ({ APP_ENV: 'local' }) }))
vi.mock('@/modules/content/generation/governance-service', () => ({
  getProviderCallDiagnostics: async () => null,
  getProviderGovernanceWorkbench: mocks.workbench,
  listProviderCalls: mocks.calls,
}))
vi.mock('@/modules/content/tts/governance-service', () => ({
  getTtsGovernanceWorkbench: mocks.tts,
}))
vi.mock('@/components/agent/provider-governance-workbench', () => ({
  ProviderGovernanceWorkbench: () => null,
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`)
  },
}))
const callId = '0875914b-adf8-4ab3-9f20-1f136a0182ae'
const page = (query: Record<string, string> = {}) =>
  GenerationSettingsPage({ searchParams: Promise.resolve(query) })
beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } })
  mocks.workbench.mockResolvedValue({ calls: { items: [], total: 30, page: 2, pageSize: 25 } })
  mocks.tts.mockResolvedValue({ providers: [], voices: [] })
  mocks.calls.mockResolvedValue({ items: [] })
})
describe('model service call details', () => {
  it('keeps list filters and pagination separate from an off-page selected call', async () => {
    const call = { id: callId, sourceId: 'turn-old' }
    mocks.calls.mockResolvedValue({ items: [call] })
    const result = await page({
      section: 'calls',
      callId,
      provider: 'selected-provider',
      status: 'failed',
      turnId: 'turn-current',
      page: '2',
      environment: 'test',
    })
    expect(mocks.workbench).toHaveBeenCalledWith(
      {
        environment: 'test',
        callFilter: {
          provider: 'selected-provider',
          status: 'failed',
          turnId: 'turn-current',
          page: 2,
          pageSize: 25,
        },
      },
      expect.objectContaining({ role: 'admin' }),
    )
    expect(mocks.calls).toHaveBeenCalledWith(
      { callId, page: 1, pageSize: 1 },
      expect.objectContaining({ role: 'admin' }),
    )
    expect(result.props.data.calls.total).toBe(30)
    expect(result.props.selectedCall).toEqual(call)
  })
  it('reuses a call already on the current page', async () => {
    const call = { id: callId }
    mocks.workbench.mockResolvedValue({ calls: { items: [call] } })
    const result = await page({ callId })
    expect(result.props.section).toBe('calls')
    expect(result.props.selectedCall).toEqual(call)
    expect(mocks.calls).not.toHaveBeenCalled()
  })
  it('does not load a separate detail when none is selected', async () => {
    await page({ section: 'calls' })
    expect(mocks.calls).not.toHaveBeenCalled()
  })
  it('keeps a missing call selected so the sheet can show an explicit empty state', async () => {
    const result = await page({ section: 'calls', callId })
    expect(result.props.selectedCallId).toBe(callId)
    expect(result.props.selectedCall).toBeNull()
  })
  it('does not send malformed call IDs to the service', async () => {
    const result = await page({ section: 'calls', callId: 'invalid' })
    expect(result.props.selectedCall).toBeNull()
    expect(mocks.calls).not.toHaveBeenCalled()
  })
  it('rejects a role without model-service access before reading any data', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'editor-1', role: 'editor' } })
    await expect(page({ callId })).rejects.toThrow('redirect:/dashboard/forbidden')
    expect(mocks.workbench).not.toHaveBeenCalled()
    expect(mocks.tts).not.toHaveBeenCalled()
    expect(mocks.calls).not.toHaveBeenCalled()
  })

  it('keeps invalid fields available for correction and skips the call query', async () => {
    const result = await page({ section: 'calls', provider: 'x'.repeat(81), model: 'kept-model' })
    expect(mocks.workbench).toHaveBeenCalledWith(
      { environment: 'local', skipCalls: true },
      expect.objectContaining({ role: 'admin' }),
    )
    expect(result.props.callFilterErrors).toEqual({ provider: '供应商条件不能超过 80 个字符' })
  })
})
