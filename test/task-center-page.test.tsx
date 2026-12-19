import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  activity: vi.fn(),
  listTts: vi.fn(),
  session: vi.fn(),
}))
vi.mock('@/modules/content/generation/task-center-service', () => ({
  getGenerationTaskCenter: mocks.get,
  getGenerationTaskActivity: mocks.activity,
}))
vi.mock('@/modules/content/generation/execution-model-service', () => ({
  listSelectableContentModels: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminSession: mocks.session }))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => ({ APP_ENV: 'test' }) }))
vi.mock('@/modules/content/tts/governance-service', () => ({
  getActiveTtsExecutionPreview: vi.fn().mockResolvedValue({ mode: 'unavailable' }),
}))
vi.mock('@/modules/content/tts/admin-query', () => ({ listRecentTtsJobs: mocks.listTts }))
vi.mock('@/components/agent/generation-task-center', () => ({ GenerationTaskCenter: () => null }))

import TasksPage from '@/app/dashboard/(protected)/tasks/page'

beforeEach(() => {
  mocks.session.mockResolvedValue({ user: { id: 'reader', role: 'editor' } })
  mocks.get.mockResolvedValue({
    batches: [],
    selectedBatch: null,
    selectedBatchId: null,
    page: 1,
    total: 0,
    pageSize: 10,
    canWrite: false,
    canViewTechnicalDetails: false,
  })
  mocks.listTts.mockResolvedValue({ items: [], page: 1, total: 0, pageSize: 20 })
  mocks.activity.mockResolvedValue({ text: null, audio: null })
})

describe('task center server page boundary', () => {
  it('passes unfiltered activity even when the filtered lists are empty', async () => {
    mocks.activity.mockResolvedValue({ text: 'running', audio: 'pending' })
    const element = await TasksPage({
      searchParams: Promise.resolve({ search: 'no match', status: 'succeeded', page: '3' }),
    })
    expect(mocks.activity).toHaveBeenLastCalledWith(
      expect.objectContaining({ adminUserId: 'reader', role: 'editor' }),
    )
    expect(element.props).toMatchObject({
      batches: [],
      ttsJobs: [],
      activity: { text: 'running', audio: 'pending' },
    })
  })

  it('loads an unselected list by default and passes validated global filters to the service', async () => {
    const element = await TasksPage({
      searchParams: Promise.resolve({ search: '  plan  ', status: 'running', page: '2' }),
    })
    expect(mocks.get).toHaveBeenLastCalledWith(
      expect.objectContaining({ adminUserId: 'reader', role: 'editor' }),
      { page: 2, batchId: undefined, search: 'plan', status: 'running' },
    )
    expect(element.props).toMatchObject({
      selectedBatch: null,
      query: { page: 1, search: 'plan', status: 'running' },
    })
    expect(element.props.query.batch).toBeUndefined()
  })

  it('skips text batches on the audio tab and still loads them for an open batch', async () => {
    mocks.get.mockClear()
    const audio = await TasksPage({ searchParams: Promise.resolve({ tab: 'audio' }) })
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.listTts).toHaveBeenCalled()
    expect(audio.props).toMatchObject({ textLoaded: false, batches: [], total: 0 })
    const text = await TasksPage({ searchParams: Promise.resolve({}) })
    expect(mocks.get).toHaveBeenCalledTimes(1)
    expect(text.props).toMatchObject({ textLoaded: true })
    const batch = '55555555-5555-4555-8555-555555555555'
    await TasksPage({ searchParams: Promise.resolve({ tab: 'audio', batch }) })
    expect(mocks.get).toHaveBeenCalledTimes(2)
  })

  it('keeps a missing bookmark in the URL so the Sheet can show an explicit missing state', async () => {
    const batch = '55555555-5555-4555-8555-555555555555'
    const element = await TasksPage({ searchParams: Promise.resolve({ batch }) })
    expect(element.props).toMatchObject({ selectedBatch: null, query: { batch } })
  })
})
