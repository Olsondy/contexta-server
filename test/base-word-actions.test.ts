import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContentServiceError } from '@/modules/content/service-contracts'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  archiveMany: vi.fn(),
  setPriority: vi.fn(),
  setPriorities: vi.fn(),
  authorize: vi.fn(),
  refresh: vi.fn(),
  redirect: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.authorize }))
vi.mock('@/modules/content/generation/wordbook-service', () => ({}))
vi.mock('@/modules/content/learning-priority/service', () => ({
  setWordLearningPriority: mocks.setPriority,
  setWordsLearningPriority: mocks.setPriorities,
}))
vi.mock('@/modules/content/service', async () => ({
  ...(await import('@/modules/content/service-contracts')),
  createWord: mocks.create,
  updateWord: mocks.update,
  setWordArchived: mocks.archive,
  archiveWords: mocks.archiveMany,
}))

import {
  archiveWordsAction,
  createWordAction,
  setWordArchivedAction,
  setWordLearningPriorityAction,
  setWordsLearningPriorityAction,
  updateWordAction,
} from '@/app/dashboard/actions/content'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.authorize.mockResolvedValue({
    user: { id: 'operator', role: 'editor', name: 'Operator' },
  })
  mocks.create.mockResolvedValue({ wordId: 'word-id' })
  mocks.archiveMany.mockResolvedValue({ archivedCount: 2 })
})

function form() {
  const data = new FormData()
  data.set('lemma', 'ubiquitous')
  data.set('sourceId', 'obsolete-source')
  return data
}

describe('base Word maintenance actions', () => {
  it('creates only a lemma and stays on the registry with both lists invalidated', async () => {
    await expect(createWordAction({}, form())).resolves.toEqual({ success: '词条已创建' })
    expect(mocks.authorize).toHaveBeenCalledWith({ content: ['create'] })
    expect(mocks.create).toHaveBeenCalledWith(
      { lemma: 'ubiquitous' },
      expect.objectContaining({ adminUserId: 'operator', role: 'editor' }),
    )
    expect(mocks.redirect).not.toHaveBeenCalled()
    expect(mocks.refresh.mock.calls.map(([path]) => path)).toEqual([
      '/dashboard/words',
      '/dashboard/word-library',
    ])
  })

  it('updates the same identity and refreshes its existing content deep link', async () => {
    await expect(updateWordAction('word-id', {}, form())).resolves.toEqual({
      success: '词条已更新',
    })
    expect(mocks.authorize).toHaveBeenCalledWith({ content: ['update'] })
    expect(mocks.update).toHaveBeenCalledWith(
      'word-id',
      { lemma: 'ubiquitous' },
      expect.objectContaining({ adminUserId: 'operator' }),
    )
    expect(mocks.refresh.mock.calls.map(([path]) => path)).toEqual([
      '/dashboard/words',
      '/dashboard/word-library',
      '/dashboard/words/word-id',
    ])
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'archives/restores through the existing service (%s)',
    async (archived) => {
      const result = await setWordArchivedAction('word-id', archived, {}, new FormData())
      expect(result.success).toBe(archived ? '词条已归档' : '词条已恢复')
      expect(mocks.archive).toHaveBeenCalledWith(
        'word-id',
        archived,
        expect.objectContaining({ adminUserId: 'operator' }),
      )
      expect(mocks.authorize).toHaveBeenCalledWith({ content: ['update'] })
      expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/word-library')
      expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/words/word-id')
    },
  )

  it('returns field errors without navigation or invalidation', async () => {
    mocks.create.mockRejectedValue(
      new ContentServiceError('该单词已存在', 'CONFLICT', { lemma: ['该单词已存在'] }),
    )
    const data = form()
    await expect(createWordAction({}, data)).resolves.toEqual({
      error: '该单词已存在',
      fieldErrors: { lemma: ['该单词已存在'] },
    })
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  it('bulk archives all selected IDs and invalidates each selected detail once', async () => {
    const first = 'a62f463d-e3b7-4d89-b939-77a317980267'
    const second = 'c9576c83-782d-4737-8c5f-e0d6ba45ed80'
    const data = new FormData()
    for (const id of [second, first, second, first.toUpperCase()]) data.append('wordIds', id)
    await expect(archiveWordsAction({}, data)).resolves.toEqual({
      success: '已归档 2 个词条',
    })
    expect(mocks.authorize).toHaveBeenCalledWith({ content: ['update'] })
    expect(mocks.archiveMany).toHaveBeenCalledExactlyOnceWith(
      [second, first, second, first.toUpperCase()],
      expect.objectContaining({ adminUserId: 'operator', role: 'editor' }),
    )
    expect(mocks.refresh.mock.calls.map(([path]) => path)).toEqual([
      '/dashboard/words',
      '/dashboard/word-library',
      `/dashboard/words/${second}`,
      `/dashboard/words/${first}`,
    ])
    expect(mocks.archive).not.toHaveBeenCalled()
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  it('reports the actual count when selected Words were already archived', async () => {
    mocks.archiveMany.mockResolvedValue({ archivedCount: 0 })
    const data = new FormData()
    data.append('wordIds', 'already-archived')
    await expect(archiveWordsAction({}, data)).resolves.toEqual({
      success: '已归档 0 个词条',
    })
    expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/word-library')
    expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/words/already-archived')
  })

  it.each(['validation', 'missing', 'unexpected'] as const)(
    'returns bulk archive failures without invalidation (%s)',
    async (failure) => {
      const error = {
        validation: new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', {
          wordIds: ['请选择要归档的词条'],
        }),
        missing: new ContentServiceError('部分词条不存在', 'NOT_FOUND'),
        unexpected: new Error('Database unavailable'),
      }[failure]
      mocks.archiveMany.mockRejectedValue(error)
      await expect(archiveWordsAction({}, new FormData())).resolves.toEqual(
        error instanceof ContentServiceError
          ? { error: error.message, fieldErrors: error.fieldErrors }
          : { error: '操作暂时不可用，请稍后再试。' },
      )
      expect(mocks.archiveMany).toHaveBeenCalledWith([], expect.any(Object))
      expect(mocks.refresh).not.toHaveBeenCalled()
      expect(mocks.redirect).not.toHaveBeenCalled()
    },
  )

  it('passes malformed non-string selections to service validation without dropping entries', async () => {
    const data = new FormData()
    data.append('wordIds', 'a62f463d-e3b7-4d89-b939-77a317980267')
    data.append('wordIds', new Blob(['invalid']), 'word.txt')
    mocks.archiveMany.mockRejectedValue(
      new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED'),
    )
    expect(await archiveWordsAction({}, data)).toMatchObject({ error: '请检查表单输入' })
    expect(mocks.archiveMany).toHaveBeenCalledWith(data.getAll('wordIds'), expect.any(Object))
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it.each(['create', 'update', 'archive', 'archiveMany'] as const)(
    'cannot mutate when Action authorization fails (%s)',
    async (command) => {
      mocks.authorize.mockRejectedValue(new Error('Forbidden'))
      const run = {
        create: () => createWordAction({}, form()),
        update: () => updateWordAction('word-id', {}, form()),
        archive: () => setWordArchivedAction('word-id', true, {}, form()),
        archiveMany: () => archiveWordsAction({}, form()),
      }
      await expect(run[command]()).rejects.toThrow('Forbidden')
      expect(mocks.create).not.toHaveBeenCalled()
      expect(mocks.update).not.toHaveBeenCalled()
      expect(mocks.archive).not.toHaveBeenCalled()
      expect(mocks.archiveMany).not.toHaveBeenCalled()
      expect(mocks.refresh).not.toHaveBeenCalled()
    },
  )
})

describe('learning priority actions (ADR 0096)', () => {
  const form = (values: Record<string, string | string[]>) => {
    const data = new FormData()
    for (const [key, value] of Object.entries(values)) {
      for (const item of [value].flat()) data.append(key, item)
    }
    return data
  }

  it('saves one scope value and refreshes the registry', async () => {
    mocks.setPriority.mockResolvedValue({ changed: true })
    const result = await setWordLearningPriorityAction(
      'word-id',
      'purpose-id',
      'theme-id',
      {},
      form({ level: 'high', reasonZh: '通用高频' }),
    )
    expect(mocks.setPriority).toHaveBeenCalledWith(
      {
        wordId: 'word-id',
        purposeId: 'purpose-id',
        themeId: 'theme-id',
        level: 'high',
        reasonZh: '通用高频',
      },
      expect.objectContaining({ adminUserId: 'operator', role: 'editor' }),
    )
    expect(result).toEqual({ success: '学习优先级已保存' })
    expect(mocks.refresh).toHaveBeenCalledWith('/dashboard/word-library')
  })

  it('reports an unchanged value without claiming a save', async () => {
    mocks.setPriority.mockResolvedValue({ changed: false })
    const result = await setWordLearningPriorityAction(
      'w',
      'p',
      't',
      {},
      form({ level: 'low', reasonZh: 'x' }),
    )
    expect(result).toEqual({ success: '学习优先级没有变化' })
  })

  it('surfaces the field message in the bulk dialog', async () => {
    mocks.setPriorities.mockRejectedValue(
      new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', {
        reasonZh: ['请填写判断理由'],
      }),
    )
    const result = await setWordsLearningPriorityAction(
      {},
      form({ wordIds: ['a', 'b'], purposeId: 'p', themeId: 't', level: 'high' }),
    )
    expect(result).toEqual({ error: '请填写判断理由' })
  })

  it('reports bulk results including skipped words', async () => {
    mocks.setPriorities.mockResolvedValue({
      changedCount: 2,
      unchangedCount: 0,
      skippedArchivedCount: 1,
      skippedOutsideScopeCount: 0,
    })
    const result = await setWordsLearningPriorityAction(
      {},
      form({ wordIds: ['a', 'b', 'c'], purposeId: 'p', themeId: 't', level: 'none' }),
    )
    expect(mocks.setPriorities).toHaveBeenCalledWith(
      expect.objectContaining({ wordIds: ['a', 'b', 'c'], level: 'none' }),
      expect.anything(),
    )
    expect(result).toEqual({ success: '已更新 2 个词条的学习优先级，跳过 1 个' })
  })
})
