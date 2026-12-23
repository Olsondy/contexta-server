import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  BatchTaskDetails,
  BatchTaskList,
  BatchWordTasks,
  TaskCallSummary,
} from '@/components/agent/batch-task-list'
import { TaskExecutionRecord } from '@/components/agent/task-execution-record'
import { PaginationBar } from '@/components/pagination-bar'
import { deriveProductionBatchCounts } from '@/modules/content/generation/production-contracts'
import {
  summarizeTaskCalls,
  taskAttentionCounts,
  taskCenterHref,
  taskCenterQuerySchema,
  taskRunList,
  validationFailureReasons,
} from '@/modules/content/generation/task-center-presentation'
import type {
  GenerationTaskBatchDto,
  GenerationTaskRunDto,
} from '@/modules/content/generation/task-center-service'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard/tasks',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))

function run(
  id: string,
  status: GenerationTaskRunDto['status'],
  changes: Partial<GenerationTaskRunDto> = {},
): GenerationTaskRunDto {
  return {
    runId: id,
    retryOfRunId: null,
    model: null,
    wordId: id,
    lemma: id,
    purposeName: '雅思',
    status,
    job: {
      id,
      status,
      attempts: 1,
      maxAttempts: 3,
      availableAt: '2026-09-07T00:00:00Z',
      lockedAt: null,
      lockedBy: null,
      lastError: null,
    },
    stages: [],
    calls: [],
    revision: null,
    inputSchemaVersion: 'generation-input.v1',
    inputHash: '',
    schemeHash: '',
    lastError: null,
    failureReasons: [],
    stoppedByRepetition: false,
    stoppedByOutput: false,
    waitingForProvider: false,
    createdAt: '2026-09-07T00:00:00Z',
    startedAt: null,
    completedAt: null,
    ...changes,
  }
}
function batch(
  runs: GenerationTaskRunDto[],
  retries: GenerationTaskRunDto[] = [],
): GenerationTaskBatchDto {
  return {
    id: 'batch-1',
    status: 'failed',
    approvedSchemeId: 'scheme-1',
    schemeName: '内容方案',
    wordCount: new Set(runs.map((run) => run.wordId)).size,
    purposeNames: ['日常英语'],
    scopes: [{ purposeName: '日常英语', themeName: '综合语境' }],
    schemeHash: '',
    model: { provider: '', model: '', modelVersionId: null },
    automaticTts: {
      enabled: false,
      providerCode: null,
      voiceCodes: [],
      counts: { pending: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
    },
    snapshot: {
      approvedSchemeSchemaVersion: '',
      selectionSnapshotId: '',
      modelSelectionHash: '',
      agentConfigurationHash: null,
      agentDefinitionVersion: null,
      purposeNames: [],
    },
    counts: deriveProductionBatchCounts({
      selectedWordCount: runs.length,
      skippedWordCount: 0,
      runStatuses: runs.map((r) => r.status),
    }),
    attempts: { retries: retries.length, regenerations: 0, regenerationFailures: 0 },
    runs,
    retries,
    createdAt: '2026-09-07T00:00:00Z',
    updatedAt: '2026-09-07T00:00:00Z',
    activityDay: 'today',
    tasks: [],
    taskSummary: { total: 0, lowQuality: 0, purposeCount: 0 },
    pausedCount: 0,
    outputStops: [],
    repetitionStops: [],
    latestActivity: null,
    completedAt: null,
  }
}
const query = { ...taskCenterQuerySchema.parse({ view: 'attention' }), batch: 'batch-1' }
const controls = {
  busy: false,
  pendingRunIds: [],
  onCancel() {},
  onRepeat() {},
  canWrite: true,
  canViewTechnicalDetails: false,
}

function call(
  changes: Partial<GenerationTaskRunDto['calls'][number]>,
): GenerationTaskRunDto['calls'][number] {
  return {
    id: 'call',
    stage: 'content',
    operation: 'generation',
    status: 'succeeded',
    provider: 'mock',
    model: 'mock',
    supplierRequestId: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheTokens: 0,
    costMicros: 0,
    costCurrency: 'CNY',
    costSource: 'estimated',
    latencyMs: 0,
    errorCategory: null,
    errorRetryable: null,
    renderedPromptHash: '',
    hasDiagnostics: false,
    ...changes,
  }
}

describe('task center recovery and presentation', () => {
  it.each([
    ['partially_succeeded', 97, 3, 0],
    ['failed', 0, 100, 0],
    ['cancelled', 0, 0, 100],
    ['partially_succeeded', 97, 0, 3],
  ] as const)(
    'reports finished %s tasks as 100%% while preserving outcomes',
    (status, succeeded, failed, cancelled) => {
      const data = batch([])
      data.status = status
      data.counts = { ...data.counts, total: 100, succeeded, failed, cancelled }
      const html = renderToStaticMarkup(<BatchTaskList batches={[data]} query={query} />)
      expect(html).toContain('已处理 100 / 100 项词条任务')
      expect(html).toContain('aria-valuenow="100"')
      if (succeeded) expect(html).toContain(`成功 ${succeeded}`)
      if (failed) expect(html).toContain(`失败 ${failed}`)
      if (cancelled) expect(html).toContain(`取消 ${cancelled}`)
    },
  )

  it('does not round incomplete work up to 100 percent', () => {
    const data = batch([])
    data.status = 'running'
    data.counts = { ...data.counts, total: 1000, succeeded: 999, running: 1 }
    const html = renderToStaticMarkup(<BatchTaskList batches={[data]} query={query} />)
    expect(html).toContain('已处理 999 / 1000 项词条任务')
    expect(html).toContain('aria-valuenow="99"')
    expect(html).not.toContain('aria-valuenow="100"')
  })

  it('opens the target execution page and releases the deep-link focus on manual navigation', () => {
    const focusRun = '11111111-1111-4111-8111-111111111111'
    const data = batch([
      run(focusRun, 'failed', { lemma: 'dividend' }),
      ...Array.from({ length: 25 }, (_, i) =>
        run(`new-${i}`, 'succeeded', {
          lemma: 'dividend',
          createdAt: '2026-09-08T00:00:00Z',
        }),
      ),
    ])
    const focused = taskCenterQuerySchema.parse({ view: 'history', q: 'dividend', focusRun })
    const list = taskRunList(data, focused)
    expect(list.page).toBe(2)
    expect(list.items.some((item) => item.runId === focusRun)).toBe(true)
    expect(taskCenterHref(focused, { runPage: 1 })).not.toContain('focusRun=')
    expect(taskCenterHref(focused, { q: 'another-word' })).not.toContain('focusRun=')
  })

  it('keeps the revision scope in audio links and clears it when closing the drawer', () => {
    const audio = taskCenterQuerySchema.parse({
      tab: 'audio',
      ttsJob: '11111111-1111-4111-8111-111111111111',
      ttsRevision: '22222222-2222-4222-8222-222222222222',
      ttsAttempt: '44444444-4444-4444-8444-444444444444',
    })
    expect(taskCenterHref(audio)).toContain(`ttsRevision=${audio.ttsRevision}`)
    expect(taskCenterHref(audio)).toContain(`ttsAttempt=${audio.ttsAttempt}`)
    expect(taskCenterHref(audio, { ttsJob: audio.ttsJob })).not.toContain('ttsAttempt=')
    expect(taskCenterHref(audio, { audioPage: 2 })).not.toContain('ttsAttempt=')
    expect(taskCenterHref(audio, { audioStatus: 'attention' })).not.toContain('ttsAttempt=')
    expect(taskCenterHref(audio, { ttsJob: audio.ttsJob, ttsAttempt: audio.ttsAttempt })).toContain(
      `ttsAttempt=${audio.ttsAttempt}`,
    )
    expect(taskCenterQuerySchema.parse({ ttsAttempt: 'invalid' }).ttsAttempt).toBeUndefined()
    const closed = taskCenterHref(audio, { ttsJob: undefined })
    expect(closed).not.toContain('ttsJob=')
    expect(closed).not.toContain('ttsRevision=')
    expect(closed).not.toContain('ttsAttempt=')
    expect(taskCenterHref(audio, { batch: '33333333-3333-4333-8333-333333333333' })).not.toContain(
      'ttsRevision=',
    )
  })

  it('renders batch rows without mounting execution detail', () => {
    const data = batch([run('hidden-execution', 'failed')])
    const html = renderToStaticMarkup(<BatchTaskList batches={[data]} query={query} canWrite />)
    expect(html).toContain('data-task-batch="batch-1"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('batch-batch-1-tasks"><td')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('batch=batch-1')
    expect(html).not.toContain('id="run-hidden-execution"')
    expect(html).not.toContain('关联词本')
    expect(html).not.toContain('任务操作结果')
  })

  it('renders the combined exception status as a recognized filter', () => {
    const html = renderToStaticMarkup(
      <BatchTaskDetails
        batch={batch([run('failed', 'failed')])}
        query={{ ...query, view: 'history', runStatus: 'attention' }}
        {...controls}
      />,
    )
    expect(html).toContain('异常与取消')
    expect(html).not.toContain('未识别的执行状态')
  })

  it('keeps a fully reused batch at zero real tasks without claiming completed generations', () => {
    const data = { ...batch([]), status: 'succeeded' as const, wordCount: 3 }
    const html = renderToStaticMarkup(<BatchTaskList batches={[data]} query={query} />)
    expect(html).toContain('0 项词条任务')
    expect(html).toContain('暂无生成任务')
    expect(html).not.toContain('data-progress-segment')
    expect(html).not.toContain('>100%</span>')
  })

  it('combines search with the latest-run view while retaining history', () => {
    const first = run('fluctuate', 'failed')
    const retry = run('retry', 'pending', {
      wordId: first.wordId,
      lemma: first.lemma,
      retryOfRunId: first.runId,
    })
    const other = run('coherent', 'succeeded')
    const data = batch([first, other], [retry])
    expect(taskRunList(data, { ...query, view: 'all' }).items).toEqual([retry, other])
    expect(taskRunList(data, { ...query, view: 'all', q: 'FLUC', runPage: 99 }).items).toEqual([
      retry,
    ])
    expect(taskRunList(data, { ...query, view: 'all', q: 'FLUC' }).items).toEqual([retry])
    // Several entries list exactly those words, so a part of one no longer matches.
    const both = `${retry.lemma.toUpperCase()}，${other.lemma}`
    expect(taskRunList(data, { ...query, view: 'all', q: both }).items).toEqual([retry, other])
    expect(taskRunList(data, { ...query, view: 'all', q: `fluc、${other.lemma}` }).items).toEqual([
      other,
    ])
  })

  it('keeps reader details free of mutation and technical controls', () => {
    const data = batch([run('failed', 'failed'), run('queued', 'pending')])
    const html = renderToStaticMarkup(
      <BatchTaskDetails
        batch={data}
        query={{ ...query, view: 'all' }}
        {...controls}
        canWrite={false}
      />,
    )
    expect(html).not.toContain('aria-label="重试')
    expect(html).not.toContain('aria-label="取消')
    expect(html).not.toContain('诊断详情')
    expect(html).not.toContain('批次诊断摘要')
    expect(html).toContain('data-slot="task-details-pagination"')
    expect(html).toContain('data-slot="task-details-scroll"')
  })
  it('keeps initial history and follows retry-of-retry, without offering duplicate recovery', () => {
    const first = run('original', 'failed')
    const retry = run('retry', 'failed', { wordId: first.wordId, retryOfRunId: first.runId })
    const latest = run('latest', 'pending', { wordId: first.wordId, retryOfRunId: retry.runId })
    const data = batch([first], [retry, latest])
    expect(taskRunList(data, query).items).toEqual([])
    expect(taskRunList(data, { ...query, view: 'content' }).items).toEqual([latest])
    expect(taskRunList(data, { ...query, view: 'all' }).items).toEqual([latest])
    expect(taskRunList(data, query).retryableIds.size).toBe(0)
    expect(data.counts.failed).toBe(1)
  })

  it('separates latest word tasks, latest exceptions, all retries and execution history', () => {
    const original = run('original', 'failed')
    const retried = run('retried', 'failed', {
      retryOfRunId: original.runId,
      wordId: original.wordId,
    })
    const latest = run('latest', 'succeeded', {
      retryOfRunId: retried.runId,
      wordId: original.wordId,
    })
    const cancelled = run('cancelled', 'cancelled')
    const pending = run('pending', 'pending')
    const data = batch([original, cancelled, pending], [retried, latest])
    const ids = (view: typeof query.view) =>
      taskRunList(data, { ...query, view }).items.map((item) => item.runId)

    expect(ids('all')).toEqual(['pending', 'latest', 'cancelled'])
    expect(ids('attention')).toEqual(['cancelled'])
    expect(ids('retries')).toEqual(['retried', 'latest'])
    expect(ids('history')).toEqual(['retried', 'pending', 'original', 'latest', 'cancelled'])
    expect(ids('content')).toEqual(['pending', 'latest'])
    const history = taskRunList(data, { ...query, view: 'history' })
    expect([...history.retryableIds]).toEqual(['cancelled'])
    expect([...history.regenerableIds].sort()).toEqual(['cancelled', 'latest'])
    expect(history.retryableIds.has(original.runId)).toBe(false)
    expect(history.regenerableIds.has(retried.runId)).toBe(false)
  })

  it('limits only the retries view to exact submitted run IDs, including superseded retries', () => {
    const original = run('original', 'failed')
    const retry = run('retry', 'failed', { retryOfRunId: original.runId })
    const latest = run('latest', 'pending', { retryOfRunId: retry.runId })
    const unrelated = run('unrelated', 'failed', { retryOfRunId: 'other-original' })
    const data = batch([original], [unrelated, retry, latest])
    const retriesQuery = { ...query, view: 'retries' as const }

    expect(taskRunList(data, retriesQuery).items).toEqual([unrelated, retry, latest])
    expect(taskRunList(data, retriesQuery, [retry.runId, 'missing', original.runId]).items).toEqual(
      [retry],
    )
    expect(taskRunList(data, retriesQuery, []).total).toBe(0)
    expect(taskRunList(data, retriesQuery, []).totalPages).toBe(1)
    expect(taskRunList(data, { ...query, view: 'all' }, []).total).toBe(2)
    expect(taskRunList(data, { ...query, view: 'history' }, []).total).toBe(4)
    expect(taskRunList(data, retriesQuery, [retry.runId]).retryableIds.has(retry.runId)).toBe(false)
  })

  it.each(['all', 'attention', 'retries', 'history', 'content'] as const)(
    'orders %s by newest creation and descending ID before stable pagination without mutating input',
    (view) => {
      const status = view === 'attention' ? 'failed' : 'succeeded'
      const retries = Array.from({ length: 45 }, (_, index) =>
        run(`retry-${String(index).padStart(2, '0')}`, status, {
          retryOfRunId: `original-${index}`,
          createdAt: index < 5 ? '2026-09-08T00:00:00Z' : '2026-09-07T00:00:00Z',
        }),
      )
      const originals = retries.map((_retry, index) => run(`original-${index}`, 'failed'))
      const data = batch(originals, retries)
      const originalOrder = [...data.runs]
      const retryOrder = [...data.retries]
      const expected = [...(view === 'history' ? [...originals, ...retries] : retries)].sort(
        (left, right) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
          right.runId.localeCompare(left.runId),
      )
      const allPages = Array.from(
        { length: Math.ceil(expected.length / 20) },
        (_, index) => taskRunList(data, { ...query, view, runPage: index + 1 }).items,
      ).flat()

      expect(allPages).toEqual(expected)
      expect(allPages.slice(0, 5).map((item) => item.runId)).toEqual([
        'retry-04',
        'retry-03',
        'retry-02',
        'retry-01',
        'retry-00',
      ])
      expect(new Set(allPages.map((item) => item.runId)).size).toBe(expected.length)
      expect(data.runs).toEqual(originalOrder)
      expect(data.retries).toEqual(retryOrder)
      expect(taskRunList(data, { ...query, view, runPage: 99 }).items).toEqual(
        allPages.slice(-(expected.length % 20 || 20)),
      )
    },
  )

  it('intersects each view with search and run status without exposing replaced failures', () => {
    const original = run('original', 'failed', { lemma: 'Fluctuate' })
    const retry = run('retry', 'cancelled', {
      lemma: 'Fluctuate',
      retryOfRunId: original.runId,
    })
    const latest = run('latest', 'running', { lemma: 'Fluctuate', retryOfRunId: retry.runId })
    const other = run('other', 'failed', { lemma: 'coherent' })
    const data = batch([original, other], [retry, latest])
    const search = { ...query, q: 'FLUC', runStatus: 'attention' as const }

    expect(taskRunList(data, { ...search, view: 'all' }).items).toEqual([])
    expect(taskRunList(data, { ...search, view: 'attention' }).items).toEqual([])
    expect(taskRunList(data, { ...search, view: 'retries' }).items).toEqual([retry])
    expect(taskRunList(data, { ...search, view: 'history' }).items).toEqual([retry, original])
    expect(taskRunList(data, { ...search, view: 'history', runStatus: 'failed' }).items).toEqual([
      original,
    ])
    expect(taskRunList(data, { ...search, view: 'all', runStatus: 'running' }).items).toEqual([
      latest,
    ])
    expect(taskRunList(data, { ...search, view: 'content', runStatus: 'running' }).items).toEqual([
      latest,
    ])
  })

  it('filters runs by the quality grade of their draft', () => {
    const graded = (id: string, grade: 'A' | 'D' | 'F' | null) =>
      run(id, 'succeeded', {
        revision: {
          id: `revision-${id}`,
          number: 1,
          status: 'draft',
          quality: grade ? { grade, action: 'sample_review', majorCount: 0 } : null,
        },
      })
    const good = graded('good', 'A')
    const weak = graded('weak', 'D')
    const broken = graded('broken', 'F')
    const pending = graded('pending', null)
    const data = batch([good, weak, broken, pending])
    const ids = (runGrade: z.infer<typeof taskCenterQuerySchema>['runGrade']) =>
      taskRunList(data, { ...query, view: 'all', runGrade }).items.map((item) => item.runId)

    expect(ids('low').sort()).toEqual([broken.runId, weak.runId].sort())
    expect(ids('A')).toEqual([good.runId])
    expect(ids('ungraded')).toEqual([pending.runId])
    expect(ids('all')).toHaveLength(4)
  })

  it('offers regeneration with a note for finished words that are not in review or active', () => {
    const succeeded = run('succeeded', 'succeeded', {
      revision: {
        id: 'r1',
        number: 2,
        status: 'draft',
        quality: null,
      } as GenerationTaskRunDto['revision'],
    })
    const reviewing = run('reviewing', 'succeeded', {
      revision: {
        id: 'r2',
        number: 3,
        status: 'in_review',
        quality: null,
      } as GenerationTaskRunDto['revision'],
    })
    const failed = run('failed', 'failed')
    const busyOriginal = run('busy', 'failed')
    const busyRetry = run('busy-retry', 'running', {
      wordId: busyOriginal.wordId,
      retryOfRunId: busyOriginal.runId,
    })
    const data = batch([succeeded, reviewing, failed, busyOriginal], [busyRetry])
    const ids = taskRunList(data, query).regenerableIds

    expect([...ids].sort()).toEqual(['failed', 'succeeded'])

    const html = renderToStaticMarkup(
      <BatchTaskDetails batch={data} query={{ ...query, view: 'all' }} {...controls} canWrite />,
    )
    expect(html).toContain('aria-label="选择 succeeded"')
    const readOnly = renderToStaticMarkup(
      <BatchTaskDetails
        batch={data}
        query={{ ...query, view: 'all' }}
        {...controls}
        canWrite={false}
      />,
    )
    expect(readOnly).not.toContain('aria-label="选择')
  })

  it('labels terminal failures and cancellations accurately and never offers cancellation on them', () => {
    const data = batch([run('failed', 'failed'), run('cancelled', 'cancelled')])
    const html = renderToStaticMarkup(
      <>
        <BatchTaskList batches={[data]} query={query} canWrite />
        <BatchTaskDetails batch={data} query={query} {...controls} />
      </>,
    )
    expect(html).toContain('已处理 2 / 2 项词条任务')
    expect(html).toContain('生成失败')
    expect(html).toContain('已取消')
    expect(html).not.toContain('在异常记录中勾选词条')
    expect(html).not.toContain('当前有')
    expect(html).not.toContain('已完成生成')
    expect(html).not.toContain('放弃')
    expect(html).not.toContain('aria-label="取消')
    expect(html).toContain('重试失败项（1）')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuenow="100"')
    expect(html).toContain('for="search-batch-1"')
  })

  it('notes retries and a failed regeneration that kept the earlier draft', () => {
    const data = {
      ...batch([run('succeeded', 'succeeded')]),
      attempts: { retries: 2, regenerations: 1, regenerationFailures: 1 },
      tasks: [
        {
          key: 'purpose:word',
          wordId: 'word-abandon',
          lemma: 'abandon',
          purposeName: '雅思',
          status: 'succeeded' as const,
          revision: { id: 'revision-2', number: 2, status: 'draft' as const, quality: null },
          failureReason: null,
          durationMs: 75_000,
          audioStatus: null,
          retries: 2,
          regenerations: 1,
          latestRegenerationFailed: true,
          createdAt: '2026-09-06T23:58:45Z',
          updatedAt: '2026-09-07T00:00:00Z',
        },
      ],
    }
    const row = renderToStaticMarkup(<BatchTaskList batches={[data]} query={query} canWrite />)
    expect(row).toContain('1 项重新生成失败')
    expect(row).toContain('含 2 次重试 · 1 次重新生成')
    expect(row).toContain('已处理 1 / 1 项词条任务')
    const html = renderToStaticMarkup(
      <BatchWordTasks batch={data} detailsHref="/dashboard/tasks" />,
    )
    expect(html).toContain('2 次重试 · 1 次重新生成')
    expect(html).toContain('最近一次重新生成失败，原草稿保留')
    expect(html).toContain('/dashboard/words/word-abandon?revision=revision-2#generated-content')
    expect(html).toContain('v2')
    expect(html).toContain('1 分 15 秒')
    expect(html).toMatch(/datetime="2026-09-06T23:58:45Z"/i)
    expect(html).not.toMatch(/datetime="2026-09-07T00:00:00Z"/i)
    expect(html).not.toContain('自动音频')
  })

  it('uses real revision states and exact content deep links', () => {
    const data = batch([
      run('word', 'succeeded', {
        revision: { id: 'approved-revision', number: 2, status: 'approved', quality: null },
      }),
    ])
    const html = renderToStaticMarkup(
      <BatchTaskDetails batch={data} query={{ ...query, view: 'content' }} {...controls} />,
    )
    expect(html).toContain('/dashboard/words/word?revision=approved-revision#generated-content')
    expect(html).toContain('已批准')
    expect(html).not.toContain('查看草稿')
    expect(html).not.toContain('/dashboard/review')
  })

  it('renders at most 20 runs and preserves URL search and paging boundaries', () => {
    const data = batch(Array.from({ length: 500 }, (_, i) => run(`word-${i}`, 'failed')))
    const list = taskRunList(data, { ...query, runPage: 999 })
    expect(list.page).toBe(25)
    expect(list.items).toHaveLength(20)
    const html = renderToStaticMarkup(<BatchTaskDetails batch={data} query={query} {...controls} />)
    expect((html.match(/id="run-/g) ?? []).length).toBe(20)
    expect(html).not.toContain('id="run-word-20"')
    const href = taskCenterHref({ ...query, q: 'long & word', view: 'all' }, { runPage: 2 })
    const parsed = new URL(href, 'http://127.0.0.1:3100').searchParams
    expect(parsed.get('q')).toBe('long & word')
    expect(parsed.get('runPage')).toBe('2')
    expect(
      taskCenterQuerySchema.parse({ page: '-1', runPage: 'Infinity', q: ['x'], view: 'invalid' }),
    ).toMatchObject({
      page: 1,
      runPage: 1,
      q: '',
      view: 'all',
      status: 'all',
      search: '',
      runStatus: 'all',
      retryScope: 'all',
    })
    expect(
      taskCenterQuerySchema.parse({ runStatus: 'invalid', retryScope: 'invalid' }),
    ).toMatchObject({
      runStatus: 'all',
      retryScope: 'all',
    })
  })

  it('disables all mutation controls together while another mutation is pending', () => {
    const data = batch([run('failed', 'failed'), run('waiting', 'pending')])
    const html = renderToStaticMarkup(
      <BatchTaskDetails
        batch={data}
        query={{ ...query, view: 'all' }}
        {...controls}
        busy
        pendingRunIds={['failed']}
      />,
    )
    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    const mutations = buttons.filter((tag) => /aria-label=".*可取消任务"/.test(tag))
    expect(mutations).toHaveLength(1)
    for (const tag of mutations) expect(tag).toContain('disabled')
  })

  it('words every content validation item for operators and leaves other failures alone', () => {
    expect(
      validationFailureReasons({
        code: 'PROMPT_INJECTION_OUTPUT',
        message: '输出包含提示注入式指令',
        errors: [
          { path: 'senses[1].examples[0].sentence', message: '例句未包含声明的目标词 evidence' },
          {
            path: 'questions[3].context.text',
            message: '语境有 35 个英文词，须为 40–100 个',
          },
          {
            path: 'questions[3].context.text',
            message: '语境有 35 个英文词，须为 40–100 个',
          },
          { path: 'anchorReading', message: '主阅读的词数或段落数不符合方案规则' },
          {
            path: 'questions[5].context.targetText',
            message: '第 6 题 context.targetText 当前为“evidences”，必须逐字写“evidence”',
          },
        ],
      }),
    ).toEqual([
      '词义 2：例句未包含声明的目标词 evidence',
      '第 4 题：语境有 35 个英文词，须为 40–100 个',
      '主阅读：主阅读的词数或段落数不符合方案规则',
      '第 6 题 context.targetText 当前为“evidences”，必须逐字写“evidence”',
    ])
    expect(
      validationFailureReasons({ code: 'PROVIDER_TIMEOUT', message: 'Provider call timed out' }),
    ).toEqual([])
    expect(validationFailureReasons(null)).toEqual([])
  })

  it('keeps toolbar field names accessible without visible titles', () => {
    const html = renderToStaticMarkup(
      <BatchTaskDetails batch={batch([run('word', 'failed')])} query={query} {...controls} />,
    )
    expect(html.match(/<label(?=[^>]*for="search-batch-1")[^>]*>/)?.[0]).toContain('sr-only')
    expect(html.match(/<label(?=[^>]*for="filter-runStatus")[^>]*>/)?.[0]).toContain('sr-only')
    expect(html).toContain('aria-label="搜索本批单词"')
    expect(html).toContain('aria-label="执行状态"')
  })

  it('keeps the current page and its record in permanent cards above shared word-list pagination', () => {
    const runs = Array.from({ length: 41 }, (_, index) =>
      run(`word-${index.toString().padStart(2, '0')}`, 'failed'),
    )
    const data = batch(runs)
    const currentQuery = { ...query, runPage: 2 }
    const html = renderToStaticMarkup(
      <BatchTaskDetails batch={data} query={currentQuery} {...controls} onRefresh={() => {}} />,
    )
    const first = taskRunList(data, currentQuery).items[0]
    if (!first) throw new Error('Expected a record on the second page')
    expect(html).toMatch(
      new RegExp(`<tr[^>]*id="run-${first.runId}"[^>]*tabindex="0"[^>]*aria-current="true"`),
    )
    expect(html).toContain('data-slot="task-execution-record"')
    expect(html).toContain('aria-label="执行记录"')
    expect(html).toContain('md:grid-cols-2')
    expect(html).not.toContain('data-panel-open')
    expect(html).not.toContain('关闭操作区')
    expect(html).not.toMatch(/<button[^>]*aria-label="查看 word-[^"]*的执行记录"/)
    const actions = html.indexOf('data-slot="task-details-actions"')
    const cards = html.indexOf('data-slot="task-details-cards"')
    const footer = html.indexOf('data-slot="task-details-pagination"')
    expect(actions).toBeLessThan(html.indexOf('刷新', actions))
    expect(html.indexOf('刷新', actions)).toBeLessThan(html.indexOf('重试失败项（20）'))
    expect(html.indexOf('重试失败项（20）')).toBeLessThan(cards)
    expect(cards).toBeLessThan(html.indexOf('data-slot="task-execution-card"'))
    expect(html.indexOf('data-slot="task-execution-card"')).toBeLessThan(footer)
    expect(html).toContain(
      renderToStaticMarkup(
        <PaginationBar
          page={2}
          pageSize={20}
          total={41}
          label="执行记录分页"
          scroll={false}
          hrefForPage={(runPage) => taskCenterHref(currentQuery, { runPage })}
        />,
      ),
    )
    expect(html).toContain('第 2 / 3 页 · 共 41 条 · 每页 20 条')
  })

  it('clears the record card when the table filters have no matches', () => {
    const html = renderToStaticMarkup(
      <BatchTaskDetails
        batch={batch([run('failed', 'failed')])}
        query={{ ...query, q: 'missing' }}
        {...controls}
      />,
    )
    expect(html).toContain('没有匹配的执行记录')
    expect(html).toContain('data-slot="task-execution-card"')
    expect(html).not.toContain('data-slot="task-execution-record"')
    expect(html).toContain('第 1 / 1 页 · 共 0 条 · 每页 20 条')
    expect(html).toMatch(/aria-label="上一页"[^>]*disabled/)
    expect(html).toMatch(/aria-label="下一页"[^>]*disabled/)
  })

  it('reads complete errors and exact timestamps in the record sidebar while respecting technical permissions', () => {
    const record = run('failed', 'failed', {
      failureReasons: ['第 1 题：语境太短', '第 2 题：目标词定位缺失'],
      operatorNote: '检查长度',
      model: { provider: 'private-provider', model: 'private-model', modelVersionId: 'model' },
      startedAt: '2026-09-07T00:01:00Z',
      completedAt: '2026-09-07T00:02:00Z',
    })
    const renderRecord = (canViewTechnicalDetails: boolean) =>
      renderToStaticMarkup(
        <TaskExecutionRecord
          run={record}
          history={[record]}
          schemeModel={null}
          modelName={(model) => model?.model ?? '未记录'}
          canViewTechnicalDetails={canViewTechnicalDetails}
          onSelect={() => {}}
        />,
      )
    const editor = renderRecord(false)
    expect(editor).toContain('第 1 题：语境太短')
    expect(editor).toContain('第 2 题：目标词定位缺失')
    expect(editor).toContain('2026-09-07 08:01:00')
    expect(editor).toContain('2026-09-07 08:02:00')
    expect(editor).toContain('检查长度')
    expect(editor).toContain('执行历史（1）')
    expect(editor).not.toContain('private-model')
    expect(editor).not.toContain('语音服务')
    expect(renderRecord(true)).toContain('private-model')
  })

  it('keeps currencies, sources, known zero and missing costs separate', () => {
    const calls = [
      call({ costMicros: 1_000_000, costCurrency: 'USD' }),
      call({ costMicros: 2_000_000, costSource: 'provider_reported' }),
      call({ costMicros: null, inputTokens: null }),
      call({ costMicros: 0 }),
    ]
    expect(summarizeTaskCalls(calls)).toMatchObject({
      unknownCosts: 1,
      unknownTokens: 1,
      costs: [
        { currency: 'USD', source: 'estimated', micros: 1_000_000 },
        { currency: 'CNY', source: 'provider_reported', micros: 2_000_000 },
        { currency: 'CNY', source: 'estimated', micros: 0 },
      ],
    })
    const html = renderToStaticMarkup(<TaskCallSummary calls={calls} />)
    expect(html).toContain('预估费用：USD 1.0000')
    expect(html).toContain('供应商返回费用：CNY 2.0000')
    expect(html).toContain('预估费用：CNY 0.0000')
    expect(html).toContain('1 次调用费用未知')
    expect(html).not.toContain('¥')
  })

  it('keeps cancellation neutral when nothing failed and counts only the latest run per chain', () => {
    const data = batch(
      [run('a', 'cancelled'), run('b', 'cancelled'), run('c', 'failed')],
      [run('c-retry', 'succeeded', { retryOfRunId: 'c' })],
    )
    expect(taskAttentionCounts(data)).toEqual({ failed: 0, cancelled: 2 })
    const html = renderToStaticMarkup(<BatchTaskDetails batch={data} query={query} {...controls} />)
    expect(taskRunList(data, query).total).toBe(2)
    expect(html).toContain('已取消')
    expect(html).not.toContain('需要继续时，勾选词条并使用底部的重新生成入口。')
    expect(html).not.toContain('项生成失败')
    expect(html).not.toContain('text-destructive">该任务已取消')
  })

  it('keeps all audio information out of content tables and execution details', () => {
    const data = {
      ...batch([run('word', 'succeeded')]),
      tasks: [
        {
          key: 'purpose:word',
          wordId: 'word',
          lemma: 'abandon',
          purposeName: '雅思',
          status: 'succeeded' as const,
          revision: {
            id: 'revision-audio-test',
            number: 1,
            status: 'draft' as const,
            quality: null,
          },
          failureReason: null,
          durationMs: 100,
          audioStatus: 'failed' as const,
          retries: 0,
          regenerations: 0,
          latestRegenerationFailed: false,
          createdAt: '2026-09-07T00:00:00Z',
          updatedAt: '2026-09-07T00:00:00Z',
        },
      ],
      automaticTts: {
        enabled: true,
        providerCode: 'hidden-audio-service',
        voiceCodes: ['hidden-audio-voice'],
        counts: { pending: 0, running: 0, succeeded: 3, failed: 1, cancelled: 0 },
      },
    }
    const html = renderToStaticMarkup(
      <>
        <BatchTaskList batches={[data]} query={query} canWrite />
        <BatchWordTasks batch={data} detailsHref="/dashboard/tasks?batch=example" />
        <BatchTaskDetails batch={data} query={query} {...controls} />
      </>,
    )
    for (const text of [
      '自动音频',
      '音频任务',
      'hidden-audio-service',
      'hidden-audio-voice',
      'tab=audio',
    ])
      expect(html).not.toContain(text)
    expect(html).not.toContain('>内容版本</th>')
    expect(html).toContain('词条')
  })
})
