import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BatchTaskDetails, BatchTaskList, BatchWordTasks } from '@/components/agent/batch-task-list'
import { taskCenterQuerySchema } from '@/modules/content/generation/task-center-presentation'
import type { GenerationTaskBatchDto } from '@/modules/content/generation/task-center-service'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard/tasks',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))

describe('BatchTaskList Component', () => {
  it('renders friendly empty state when batches are empty', () => {
    const html = renderToStaticMarkup(
      <BatchTaskList
        batches={[]}
        query={taskCenterQuerySchema.parse({})}
        canWrite
        canViewTechnicalDetails
      />,
    )
    expect(html).toContain('暂无生成任务')
    // The empty list keeps its column headers, like other admin tables.
    expect(html).toContain('<th data-slot="table-head"')
    expect(html).toContain('进度</th>')
    expect(html).not.toContain('>状态</th>')
    expect(html).toContain('colSpan="6"')
    expect(html).not.toContain('打开内容助手')
  })

  it('renders truthful terminal progress, draft links and state-aware actions', () => {
    const mockBatch: GenerationTaskBatchDto = {
      id: 'batch-test-12345678',
      status: 'running',
      approvedSchemeId: 'scheme-1',
      schemeName: '托福核心学科词汇测试',
      schemeHash: 'hash123',
      wordCount: 3,
      purposeNames: ['托福'],
      scopes: [{ purposeName: '托福', themeName: '留学生活' }],
      model: { provider: 'DeepSeek', model: 'deepseek-chat', modelVersionId: 'model-1' },
      automaticTts: {
        enabled: true,
        providerCode: 'iflytek-english',
        voiceCodes: ['en-us-amy'],
        counts: { pending: 0, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
      },
      snapshot: {
        approvedSchemeSchemaVersion: 'approved-generation-scheme.v1',
        selectionSnapshotId: 'selection-1',
        modelSelectionHash: 'model-hash',
        agentConfigurationHash: 'a'.repeat(64),
        agentDefinitionVersion: 'content-operations-definition.v1',
        purposeNames: ['托福'],
      },
      counts: {
        total: 3,
        queued: 0,
        running: 1,
        succeeded: 1,
        failed: 1,
        cancelled: 0,
        skipped: 0,
        unknown: 0,
      },
      attempts: { retries: 0, regenerations: 0, regenerationFailures: 0 },
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
      activityDay: 'today',
      tasks: [],
      taskSummary: { total: 0, lowQuality: 0, purposeCount: 0 },
      pausedCount: 0,
      outputStops: [],
      repetitionStops: [],
      latestActivity: null,
      completedAt: null,
      retries: [],
      runs: [
        {
          retryOfRunId: null,
          model: { provider: 'DeepSeek', model: 'deepseek-chat', modelVersionId: 'model-1' },
          runId: 'run-1',
          wordId: 'word-1',
          lemma: 'fluctuate',
          purposeName: '雅思',
          status: 'failed',
          job: {
            id: 'job-1',
            status: 'failed',
            attempts: 3,
            maxAttempts: 3,
            availableAt: '2026-09-07T00:00:00.000Z',
            lockedAt: null,
            lockedBy: null,
            lastError: 'Provider 响应超时 504',
          },
          stages: [],
          calls: [],
          revision: null,
          inputSchemaVersion: 'generation-input.v1',
          inputHash: 'hash-in-1',
          schemeHash: 'hash-sch-1',
          lastError: { message: '供应商接口调用超时 (504 Gateway Timeout)' },
          failureReasons: [],
          stoppedByRepetition: false,
          stoppedByOutput: false,
          waitingForProvider: false,
          createdAt: '2026-09-07T00:00:00.000Z',
          startedAt: '2026-09-07T00:00:00.000Z',
          completedAt: '2026-09-07T00:00:10.000Z',
        },
        {
          retryOfRunId: null,
          model: { provider: 'DeepSeek', model: 'deepseek-chat', modelVersionId: 'model-1' },
          runId: 'run-2',
          wordId: 'word-2',
          lemma: 'coherent',
          purposeName: '雅思',
          status: 'succeeded',
          job: {
            id: 'job-2',
            status: 'succeeded',
            attempts: 1,
            maxAttempts: 3,
            availableAt: '2026-09-07T00:00:00.000Z',
            lockedAt: null,
            lockedBy: null,
            lastError: null,
          },
          stages: [],
          calls: [
            {
              id: 'call-1',
              stage: 'content',
              operation: 'generation',
              status: 'succeeded',
              provider: 'DeepSeek',
              model: 'deepseek-chat',
              supplierRequestId: 'req-1',
              inputTokens: 800,
              outputTokens: 400,
              cacheTokens: 0,
              costMicros: 2400,
              costCurrency: 'CNY',
              costSource: 'provider_reported',
              latencyMs: 1500,
              errorCategory: null,
              errorRetryable: null,
              renderedPromptHash: 'hash-p',
              hasDiagnostics: false,
            },
          ],
          revision: { id: 'rev-1', number: 1, status: 'draft', quality: null },
          inputSchemaVersion: 'generation-input.v1',
          inputHash: 'hash-in-2',
          schemeHash: 'hash-sch-2',
          lastError: null,
          failureReasons: [],
          stoppedByRepetition: false,
          stoppedByOutput: false,
          waitingForProvider: false,
          createdAt: '2026-09-07T00:00:00.000Z',
          startedAt: '2026-09-07T00:00:00.000Z',
          completedAt: '2026-09-07T00:00:02.000Z',
        },
        {
          retryOfRunId: null,
          model: { provider: 'DeepSeek', model: 'deepseek-chat', modelVersionId: 'model-1' },
          runId: 'run-3',
          wordId: 'word-3',
          lemma: 'pragmatic',
          purposeName: '雅思',
          status: 'running',
          job: {
            id: 'job-3',
            status: 'running',
            attempts: 1,
            maxAttempts: 3,
            availableAt: '2026-09-07T00:00:00.000Z',
            lockedAt: '2026-09-07T00:00:01.000Z',
            lockedBy: 'worker-1',
            lastError: null,
          },
          stages: [],
          calls: [],
          revision: null,
          inputSchemaVersion: 'generation-input.v1',
          inputHash: 'hash-in-3',
          schemeHash: 'hash-sch-3',
          lastError: null,
          failureReasons: [],
          stoppedByRepetition: false,
          stoppedByOutput: false,
          waitingForProvider: false,
          createdAt: '2026-09-07T00:00:00.000Z',
          startedAt: '2026-09-07T00:00:01.000Z',
          completedAt: null,
        },
      ],
    }

    const html = renderToStaticMarkup(
      <>
        <BatchTaskList
          batches={[mockBatch]}
          query={taskCenterQuerySchema.parse({})}
          canWrite
          canViewTechnicalDetails
        />
        <BatchTaskDetails
          batch={mockBatch}
          busy={false}
          pendingRunIds={[]}
          query={{ ...taskCenterQuerySchema.parse({ view: 'all' }), batch: mockBatch.id }}
          onCancel={() => {}}
          onRepeat={() => {}}
          canWrite
          canViewTechnicalDetails
        />
      </>,
    )

    // The card retains scheme context and the selected model; technical model identity belongs to the Sheet header as well.
    expect(html).toContain('data-task-batch=')
    expect(html).not.toContain('内容方案')
    expect(html).toContain('deepseek-chat')
    // Provider codes stay in the Sheet header; the row names only the frozen model.
    expect(html).toContain('的执行明细')
    expect(html).not.toContain('查看明细')
    expect(html).not.toContain('处理异常')
    expect(html).toContain('托福核心学科词汇测试')
    expect(html).toContain('data-slot="table"')

    // Finished failures count as execution progress; the running task is still incomplete.
    expect(html).toContain('已处理 2 / 3 项词条任务')
    expect(html).toContain('aria-valuenow="67"')
    expect(html).not.toContain('词条已完成生成')

    // Verify Exception Callout & Zero-click Error Details for 'fluctuate'
    expect(html).toContain('异常记录')
    expect(html).toContain('fluctuate')
    expect(html).toContain('供应商接口调用超时 (504 Gateway Timeout)')

    // Verify Content Readiness List & metadata
    expect(html).toContain('全部词条')
    expect(html).toContain('重试记录')
    expect(html).toContain('全部执行记录')
    expect(html).toContain('执行状态')
    expect(html).toContain('coherent')
    expect(html).toContain('v1')
    expect(html).not.toContain('>内容版本</th>')
    // The lemma and exact-revision links occupy the same cell.
    const wordCell =
      html
        .match(/<td\b[\s\S]*?<\/td>/gu)
        ?.find((cell) => cell.includes('aria-label="查看 coherent 的内容"')) ?? ''
    expect(wordCell).toContain('revision=rev-1#generated-content')
    expect(html).not.toContain('内容版本 v1')
    expect(html).toContain('词条')
    expect(html).not.toContain('版本 / 异常原因')
    expect(html).toContain('提交时间')
    expect(html).not.toContain('更新时间')
    expect(html).toContain('尝试')
    expect(html).toContain('耗时')
    expect(html).not.toContain('data-slot="task-automatic-tts"')
    expect(html).toContain('/dashboard/words/word-2?revision=rev-1#generated-content')
    expect(html).toContain('aria-label="查看 coherent · 雅思 · v1 的质检原因"')
    expect(html).toContain('查看原因')
    expect(html).toContain('cursor-pointer text-accent-strong underline underline-offset-4')
    expect(html).not.toContain('aria-label="查看 fluctuate · 雅思')
    expect(html).not.toContain('href="/dashboard/review"')
    expect(html).not.toContain('放弃')
    expect(html).not.toContain('aria-label="取消 fluctuate"')

    // Verify Technical Diagnostics in details
    expect(html).toContain('执行记录')
    expect(html).not.toContain('诊断详情')
    expect(html).toMatch(/<tr[^>]*id="run-run-3"[^>]*aria-current="true"/)
    expect(html).toContain('data-slot="task-execution-record"')
    expect(html).not.toContain('aria-label="查看 fluctuate 的执行记录"')
    expect(html).not.toContain('aria-label="关闭操作区"')
    expect(html).not.toContain('更多操作')
    expect(html).toContain('pragmatic：生成中，可取消任务')
    expect(html).not.toContain('fluctuate：生成失败，可取消任务')
    expect(html).toContain('选择本页可重新生成的词条')

    // Verify Batch retry action
    expect(html).toContain('重试失败项（1）')
    const footer = html.indexOf('data-slot="task-details-pagination"')
    expect(footer).toBeGreaterThan(html.indexOf('执行记录'))
    expect(html.indexOf('重试失败项（1）')).toBeLessThan(
      html.indexOf('data-slot="task-details-cards"'),
    )
    expect(html.indexOf('data-slot="task-execution-card"')).toBeLessThan(footer)

    const draftBadge = html.match(
      /<span[^>]*data-variant="outline"[^>]*aria-label="v1 草稿"[^>]*>(.*?)<\/span>/u,
    )
    expect(draftBadge?.[1]).toBe('v1')
    expect(html).toContain('aria-label="查看 coherent 的 v1 内容（草稿）"')

    const runningRun = mockBatch.runs[2]
    if (!runningRun) throw new Error('Expected the running run fixture')
    const waitingRun: GenerationTaskBatchDto['runs'][number] = {
      ...runningRun,
      runId: 'run-4',
      lemma: 'resilient',
      status: 'pending',
      job: { ...runningRun.job, status: 'pending', lockedAt: null, lockedBy: null },
      waitingForProvider: true,
    }
    const waiting = renderToStaticMarkup(
      <BatchTaskDetails
        batch={{ ...mockBatch, runs: [waitingRun] }}
        busy={false}
        pendingRunIds={[]}
        query={{ ...taskCenterQuerySchema.parse({ view: 'all' }), batch: mockBatch.id }}
        onCancel={() => {}}
        onRepeat={() => {}}
        canWrite
        canViewTechnicalDetails={false}
      />,
    )
    expect(waiting).toContain('等待模型服务恢复')
    expect(waiting).toContain('resilient：排队中，可取消任务')

    for (const [grade, revisionStatus, expectedVersion] of [
      ['A', 'draft', 'v1'],
      ['B', 'in_review', 'v1 待审核'],
      ['C', 'approved', 'v1 已批准'],
      [null, 'approved', 'v1 已批准'],
    ] as const) {
      const preview = renderToStaticMarkup(
        <BatchWordTasks
          batch={{
            ...mockBatch,
            tasks: [
              {
                key: 'task-1',
                wordId: 'word-2',
                lemma: 'coherent',
                purposeName: '雅思',
                themeName: '校园生活',
                status: 'succeeded',
                revision: {
                  id: 'historical-rev',
                  number: 1,
                  status: revisionStatus,
                  quality: grade ? { grade, action: 'quick_review', majorCount: 0 } : null,
                },
                failureReason: null,
                durationMs: 1000,
                audioStatus: null,
                retries: 0,
                regenerations: 0,
                latestRegenerationFailed: false,
                createdAt: mockBatch.createdAt,
                updatedAt: mockBatch.updatedAt,
              },
            ],
          }}
          detailsHref="/dashboard/tasks?batch=batch-1"
        />,
      )
      expect(preview).toContain('aria-label="查看 coherent · 雅思 · 校园生活 · v1 的质检原因"')
      expect(preview).toContain('revision=historical-rev')
      const version = preview.match(
        /<span[^>]*data-variant="outline"[^>]*aria-label="v1 [^"]+"[^>]*>(.*?)<\/span>/u,
      )
      expect(version?.[1]).toBe(expectedVersion)
      expect(version?.[1]).not.toContain('data-slot="badge-dot"')
      expect(preview).toContain(grade ?? '未评级')
    }
  })

  it('renders batch rows grouped by activity day with truthful state counts and accent terminal progress', () => {
    const statuses = [
      'succeeded',
      'running',
      'partially_succeeded',
      'failed',
      'cancelled',
      'pending',
    ] as const

    const batches: GenerationTaskBatchDto[] = statuses.map((status, index) => ({
      id: `batch-${index}`,
      status,
      approvedSchemeId: `scheme-${index}`,
      schemeName: `方案 ${index}`,
      schemeHash: `hash-${index}`,
      wordCount: 10,
      purposeNames: ['日常英语'],
      scopes: [{ purposeName: '日常英语', themeName: '综合语境' }],
      model:
        index === 0
          ? { provider: '', model: '', modelVersionId: null }
          : { provider: 'DeepSeek', model: 'deepseek-chat', modelVersionId: 'model-1' },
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
      counts: {
        total: 10,
        queued: status === 'pending' ? 10 : 0,
        running: status === 'running' ? 2 : 0,
        succeeded: status === 'succeeded' ? 10 : status === 'partially_succeeded' ? 6 : 0,
        failed: status === 'failed' ? 10 : status === 'partially_succeeded' ? 4 : 0,
        cancelled: status === 'cancelled' ? 10 : 0,
        skipped: 0,
        unknown: 0,
      },
      attempts: { retries: 0, regenerations: 0, regenerationFailures: 0 },
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
      activityDay: 'today',
      tasks: [],
      taskSummary: { total: 0, lowQuality: 0, purposeCount: 0 },
      pausedCount: 0,
      outputStops: [],
      repetitionStops:
        status === 'cancelled'
          ? [
              {
                batchPurposeId: 'group-1',
                purposeName: '日常英语',
                themeName: '办公室',
                signal: 'reading-openings' as const,
                value: 0.63,
                stoppedCount: 7,
              },
            ]
          : [],
      latestActivity: null,
      completedAt: null,
      retries: [],
      runs: [],
    }))

    const html = renderToStaticMarkup(
      <BatchTaskList
        batches={batches}
        query={taskCenterQuerySchema.parse({})}
        canWrite
        canViewTechnicalDetails
      />,
    )

    expect(html).toContain('data-task-batch=')
    expect(html).toContain('10 项词条任务')
    expect(html).toContain('data-activity-day="today"')
    expect(html).toContain('6 个批次 · 60 项词条任务')
    // Only the stopped batch is marked, beside its name with the detail as a tooltip (ADR 0110).
    expect(html.match(/data-attention="repetition"/g)).toHaveLength(1)
    expect(html).toMatch(
      /方案 4<\/span><span[^>]*><span[^>]*title="主阅读开头重复 63%，已停止 7 个排队任务"[^>]*data-attention="repetition"[^>]*>.*?题材重复<\/span>/,
    )
    expect(html).toContain('data-slot="table"')
    expect(html).toContain('日常英语')
    expect(html).toContain('data-task-count="failed"')

    // Verify empty model fallback and frozen model
    expect(html).toContain('未记录')
    expect(html).toContain('deepseek-chat')
    expect(html).not.toContain('DeepSeek')

    // Verify action button is strictly "查看详情" and no "处理异常"
    expect(html).toContain('的执行明细')
    expect(html).not.toContain('查看明细')
    expect(html).not.toContain('处理异常')

    // Execution results carry the status without a separate batch badge; omit zero values.
    expect(html).toContain('成功 6')
    expect(html).toContain('失败 4')
    expect(html).not.toContain('成功 10 · 失败 0')

    const editorHtml = renderToStaticMarkup(
      <BatchTaskList batches={batches} query={taskCenterQuerySchema.parse({})} />,
    )
    expect(editorHtml).toContain('日常英语')
    expect(editorHtml).not.toContain('deepseek-chat')
    expect(editorHtml).not.toContain('模型未记录')

    // The consolidated column names every outcome and keeps the header to six columns.
    expect(html).toContain('进度</th>')
    expect(html).not.toContain('>状态</th>')
    expect(html.match(/data-slot="table-head"/g)).toHaveLength(6)
    expect(html).toContain('已处理')
    expect(html).toContain('生成中 2')
    expect(html).toContain('失败 10')
    expect(html).toContain('取消 10')
    expect(html).toContain('排队 10')

    // Result colors belong to the dots; no standalone batch status badge remains.
    expect(html).not.toContain('data-variant="status"')
    expect(html).toContain('bg-success/70')
    expect(html).toContain('bg-destructive/70')
    expect(html).toContain('bg-accent/70')
    expect(html).toContain('bg-muted-foreground/70')
    expect(html).toContain('data-slot="badge-ripple"')
    expect(html).toContain('animate-ping')
    expect(html).toContain('motion-reduce:hidden')
    expect(html).not.toContain('border-success/20 bg-success/10 text-success')
    expect(html).not.toContain('border-warning/20 bg-warning/10 text-warning')
    expect(html).not.toContain('border-destructive/20 bg-destructive/10 text-destructive')

    // Progress reports execution completion while the segments retain their actual outcomes.
    expect(html).toContain('已处理 10 / 10 项词条任务')
    expect(html).toContain('data-tone="accent"')
    // Each non-zero word-task state draws its own bar segment and labelled count.
    expect(html).toContain('data-progress-segment="succeeded"')
    expect(html).toContain('data-progress-segment="failed"')
    expect(html).toContain('data-progress-segment="running"')
    expect(html).toContain('data-task-count="queued"')
    expect(html).not.toContain('data-progress-segment="queued"')
  })
})
