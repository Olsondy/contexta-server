import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), mutate: vi.fn(), refresh: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }))
vi.mock('@/modules/auth/auth', () => ({ auth: { api: { getSession: mocks.session } } }))
vi.mock('@/modules/content/service', async () => import('@/modules/content/service-contracts'))
vi.mock('@/modules/content/generation/batch-service', () => ({
  cancelGenerationRunByOperator: mocks.mutate,
}))
vi.mock('@/modules/content/generation/agent-copy-service', () => ({
  listAgentCopyHistory: mocks.mutate,
}))
vi.mock('@/modules/content/generation/governance-service', () => ({
  archiveProvider: mocks.mutate,
}))
vi.mock('@/modules/content/tts/governance-service', () => ({
  archiveTtsProvider: mocks.mutate,
}))
vi.mock('@/modules/content/tts/preset-management', () => ({
  createSpeechService: mocks.mutate,
  saveSpeechService: mocks.mutate,
  saveSpeechVoice: mocks.mutate,
}))
vi.mock('@/modules/content/tts/voice-preparation', () => ({
  retryTtsVoicePreparation: mocks.mutate,
}))
vi.mock('@/modules/content/tts/service', () => ({ createManualTtsJob: mocks.mutate }))
vi.mock('@/modules/content/tts/export-service', () => ({}))
vi.mock('@/modules/content/tts/import-service', () => ({}))
vi.mock('@/modules/learner-identity/production', () => ({
  createProductionLearnerIdentityService: mocks.mutate,
}))
vi.mock('@/modules/content/generation/agent-facts', () => ({
  setAgentConversationArchived: mocks.mutate,
}))
vi.mock('@/modules/content/generation/approved-scheme-service', () => ({}))
vi.mock('@/modules/content/generation/configurable-scheme-agent-service', () => ({}))
vi.mock('@/modules/content/generation/conversation-trace', () => ({}))
vi.mock('@/modules/content/generation/scheme-turn-model-service', () => ({}))
vi.mock('@/modules/content/generation/task-center-service', () => ({}))
vi.mock('@/modules/content/tts/batch-service', () => ({}))

import { archiveSchemeConversationAction } from '@/app/dashboard/(protected)/content-plans/actions'
import { listAgentCopyHistoryAction } from '@/app/dashboard/(protected)/settings/agent/copy-actions'
import { archiveProviderAction } from '@/app/dashboard/(protected)/settings/generation/actions'
import {
  archiveTtsProviderAction,
  createTtsProviderAction,
  retrySpeechVoiceAction,
  saveSpeechServiceAction,
  saveSpeechVoiceAction,
} from '@/app/dashboard/(protected)/settings/generation/tts-actions'
import { cancelProductionRunAction } from '@/app/dashboard/(protected)/tasks/actions'
import { suspendLearnerAction } from '@/app/dashboard/actions/learners'
import { createManualTtsJobAction } from '@/app/dashboard/actions/tts'

const actions = [
  ['tasks', () => cancelProductionRunAction('run')],
  ['content plans', () => archiveSchemeConversationAction('conversation')],
  ['agent settings history', () => listAgentCopyHistoryAction({})],
  ['model settings', () => archiveProviderAction({})],
  ['speech settings', () => archiveTtsProviderAction('provider', {}, new FormData())],
  ['speech preset creation', () => createTtsProviderAction({}, new FormData())],
  ['speech voice update', () => saveSpeechVoiceAction('provider', null, {}, new FormData())],
  ['speech service edit', () => saveSpeechServiceAction('provider', {}, new FormData())],
  ['speech voice recovery', () => retrySpeechVoiceAction('voice', {}, new FormData())],
  ['audio jobs', () => createManualTtsJobAction({}, new FormData())],
  ['learners', () => suspendLearnerAction('learner', {}, new FormData())],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(null)
})

describe('admin actions preserve authentication redirects', () => {
  it.each(actions)(
    '%s redirects an expired session without executing business work',
    async (_, run) => {
      await expect(run()).rejects.toMatchObject({
        digest: expect.stringContaining(';/login;'),
      })
      expect(mocks.mutate).not.toHaveBeenCalled()
    },
  )

  it('keeps permission denial separate from session expiry', async () => {
    mocks.session.mockResolvedValue({
      user: { id: 'editor', role: 'editor', name: 'Editor', email: 'editor@example.com' },
      session: { id: 'session', expiresAt: new Date('2099-01-01') },
    })
    await expect(archiveProviderAction({})).rejects.toMatchObject({
      digest: expect.stringContaining(';/dashboard/forbidden;'),
    })
    expect(mocks.mutate).not.toHaveBeenCalled()
  })
})
