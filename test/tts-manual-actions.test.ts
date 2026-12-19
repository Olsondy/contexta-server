import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContentServiceError } from '@/modules/content/service-contracts'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  createBatch: vi.fn(),
  retry: vi.fn(),
  authorize: vi.fn(),
  refresh: vi.fn(),
  bulkExport: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.authorize }))
vi.mock('@/modules/content/tts/service', () => ({
  createManualTtsJob: mocks.create,
  retryFailedTtsJobs: mocks.retry,
}))
vi.mock('@/modules/content/tts/batch-service', () => ({
  createTtsJobBatch: mocks.createBatch,
  replaceWordbookAudio: vi.fn(),
}))
vi.mock('@/modules/content/tts/export-service', () => ({
  createTtsBulkExportJob: mocks.bulkExport,
}))
vi.mock('@/modules/content/tts/import-service', () => ({
  prepareTtsImportUpload: vi.fn(),
  completeTtsImportUpload: vi.fn(),
}))

import {
  createBulkTtsJobsAction,
  createManualTtsForRevisionAction,
  createManualTtsJobAction,
  createTtsBulkExportJobAction,
  replaceTtsAudioAction,
  retryFailedTtsJobsAction,
} from '@/app/dashboard/actions/tts'

const revisionId = '11111111-1111-4111-8111-111111111111'
beforeEach(() => {
  vi.clearAllMocks()
  mocks.authorize.mockResolvedValue({ user: { id: 'operator', role: 'editor' } })
  mocks.create.mockResolvedValue({
    created: true,
    jobId: 'job',
    revisionCount: 1,
    itemCount: 2,
    skippedItemCount: 0,
  })
})

describe('manual revision audio actions', () => {
  it('limits a replacement to the chosen audio slots', async () => {
    const form = new FormData()
    form.append('slotInstanceKey', 'word.pronunciation.us')
    form.append('slotInstanceKey', 'question.context:q-1')
    await createManualTtsForRevisionAction('word', revisionId, 'replace', {}, form)
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      revisionIds: [revisionId],
      mode: 'replace',
      slotInstanceKeys: ['word.pronunciation.us', 'question.context:q-1'],
    })
  })

  it.each(['fill_missing', 'replace'] as const)(
    'leaves the service and voices to the server for %s',
    async (mode) => {
      const result = await createManualTtsForRevisionAction(
        'word',
        revisionId,
        mode,
        {},
        new FormData(),
      )
      expect(mocks.create).toHaveBeenCalledWith(
        { revisionIds: [revisionId], mode },
        expect.objectContaining({ adminUserId: 'operator', role: 'editor' }),
      )
      expect(mocks.authorize).toHaveBeenCalledWith({ content: ['update'] })
      expect(result).toMatchObject({ jobId: 'job' })
      expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/words/word')
    },
  )

  it('reports slots skipped for an unset accent voice', async () => {
    mocks.create.mockResolvedValue({
      created: true,
      jobId: 'job',
      revisionCount: 1,
      itemCount: 6,
      skippedItemCount: 1,
    })
    const form = new FormData()
    form.append('revisionIds', revisionId)
    const result = await createManualTtsJobAction({}, form)
    expect(result.success).toContain('1 项未设置口音音色，已跳过')
  })

  it('preserves service rejection without refreshing or reporting success', async () => {
    mocks.create.mockRejectedValue(
      new ContentServiceError('生产环境必须选择已治理的 TTS Provider', 'INVALID_STATE'),
    )
    const result = await createManualTtsForRevisionAction(
      'word',
      revisionId,
      'replace',
      {},
      new FormData(),
    )
    expect(result.error).toBe('生产环境必须选择已治理的 TTS Provider')
    expect(result.success).toBeUndefined()
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('does not create a job when authorization fails', async () => {
    mocks.authorize.mockRejectedValue(new Error('Forbidden'))
    await createManualTtsForRevisionAction('word', revisionId, 'replace', {}, new FormData())
    expect(mocks.create).not.toHaveBeenCalled()
  })
})

it('passes the exact item and content version through the authorized retry action', async () => {
  mocks.retry.mockResolvedValue({ created: 1, skipped: 0, errors: [] })
  const itemId = '22222222-2222-4222-8222-222222222222'
  const result = await retryFailedTtsJobsAction(['source-job'], [revisionId], [itemId])
  expect(mocks.authorize).toHaveBeenCalledWith({ content: ['update'] })
  expect(mocks.retry).toHaveBeenCalledWith(
    ['source-job'],
    expect.objectContaining({ adminUserId: 'operator' }),
    [revisionId],
    [itemId],
  )
  expect(result.success).toContain('1 项音频重试')
})

describe('bulk audio actions', () => {
  const wordbookId = '33333333-3333-4333-8333-333333333333'
  beforeEach(() => {
    mocks.createBatch.mockResolvedValue({
      batchId: 'batch',
      jobCount: 2,
      revisionCount: 120,
      itemCount: 240,
      skippedItemCount: 0,
      errors: [],
    })
  })

  it('fills a word-list selection as one batch without a wordbook', async () => {
    const form = new FormData()
    form.append('revisionIds', revisionId)
    const result = await createBulkTtsJobsAction(null, {}, form)
    expect(mocks.createBatch).toHaveBeenCalledWith(
      { revisionIds: [revisionId], mode: 'fill_missing', scope: 'selection' },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
    expect(result.success).toBe('已创建音频任务：120 个内容版本、240 个音频项')
  })

  it('replaces chosen kinds on wordbook members as one batch of that wordbook', async () => {
    const form = new FormData()
    form.append('revisionIds', revisionId)
    form.append('slotKeys', 'word.pronunciation.us')
    await replaceTtsAudioAction(wordbookId, {}, form)
    expect(mocks.createBatch).toHaveBeenCalledWith(
      {
        revisionIds: [revisionId],
        mode: 'replace',
        slotKeys: ['word.pronunciation.us'],
        scope: 'selection',
        wordbookId,
      },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
    expect(mocks.refresh).toHaveBeenCalledWith(`/dashboard/wordbooks/${wordbookId}`)
  })

  it('replaces chosen kinds on a word-list selection as one batch without a wordbook', async () => {
    const form = new FormData()
    form.append('revisionIds', revisionId)
    form.append('slotKeys', 'card.reading')
    const result = await replaceTtsAudioAction(null, {}, form)
    expect(mocks.createBatch).toHaveBeenCalledWith(
      {
        revisionIds: [revisionId],
        mode: 'replace',
        slotKeys: ['card.reading'],
        scope: 'selection',
      },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
    expect(mocks.refresh).not.toHaveBeenCalledWith(expect.stringContaining('/dashboard/wordbooks/'))
    expect(result.success).toBe('已创建替换任务：120 个内容版本、240 个音频项')
  })

  it('says so when the same words are already being processed', async () => {
    mocks.createBatch.mockResolvedValue({
      batchId: null,
      jobCount: 0,
      revisionCount: 0,
      itemCount: 0,
      skippedItemCount: 0,
      errors: [],
    })
    const result = await createBulkTtsJobsAction(null, {}, new FormData())
    expect(result.success).toBe('相同内容的音频任务已在处理中')
  })
})

describe('bulk audio export action', () => {
  const purposeId = '33333333-3333-4333-8333-333333333333'
  const themeId = '44444444-4444-4444-8444-444444444444'

  it('exports only the filtered purpose and theme', async () => {
    mocks.bulkExport.mockResolvedValue({ jobId: 'export-job' })
    const form = new FormData()
    form.append('bulkExportQuery', 'data')
    form.append('bulkExportArchived', 'active')
    form.append('bulkExportPurposeId', purposeId)
    form.append('bulkExportThemeId', themeId)
    await createTtsBulkExportJobAction({}, form)
    expect(mocks.bulkExport).toHaveBeenCalledWith(
      { kind: 'word_filter', query: 'data', purposeId, themeId, archived: 'active' },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
  })

  it('leaves purpose and theme open when the list is not filtered by them', async () => {
    mocks.bulkExport.mockResolvedValue({ jobId: 'export-job' })
    await createTtsBulkExportJobAction({}, new FormData())
    expect(mocks.bulkExport).toHaveBeenCalledWith(
      {
        kind: 'word_filter',
        query: undefined,
        purposeId: undefined,
        themeId: undefined,
        archived: 'active',
      },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
  })
})
