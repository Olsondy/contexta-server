import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentProposalCard } from '@/components/agent/agent-proposal-card'
import { GenerationTaskCenter } from '@/components/agent/generation-task-center'
import { RevisionTtsPanel } from '@/components/revision-tts-panel'
import { TtsTaskAttempts } from '@/components/tts-execution-history'
import { TtsJobItemList, TtsJobList } from '@/components/tts-job-list'
import { WordLibraryActions, WordLibraryTable } from '@/components/word-library-table'
import { taskCenterQuerySchema } from '@/modules/content/generation/task-center-presentation'
import type {
  RevisionTtsState,
  TtsJobListItem,
  TtsJobSummary,
} from '@/modules/content/tts/contracts'
import { audioTaskActivityDay } from '@/modules/content/tts/task-presentation'

vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard/tasks',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content', () => ({ addSelectedWordsToWordbookAction: vi.fn() }))
vi.mock('@/app/dashboard/(protected)/tasks/actions', () => ({
  cancelProductionRunAction: vi.fn(),
  regenerateRunsWithNoteAction: vi.fn(),
  retryBatchFailedRunsAction: vi.fn(),
  retryProductionRunAction: vi.fn(),
}))
vi.mock('@/app/dashboard/actions/tts', () => ({
  completeTtsImportUploadAction: vi.fn(),
  createManualTtsForRevisionAction: vi.fn(),
  createManualTtsJobAction: vi.fn(),
  createBulkTtsJobsAction: vi.fn(),
  summarizeAudioPackageExportAction: vi.fn(),
  prepareTtsImportUploadAction: vi.fn(),
}))

const job: TtsJobSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  trigger: 'manual',
  status: 'succeeded',
  providerCode: 'contexta-fake-tts',
  voiceCode: 'contexta-fake-en-v1',
  itemCount: 4,
  succeededCount: 4,
  failedCount: 0,
  failureCodes: [],
  providerCallCount: 1,
  failedProviderCallCount: 0,
  inputCharacters: 10,
  averageLatencyMs: 12,
  latestSupplierRequestId: 'tts-fixture-request',
  createdAt: new Date('2026-09-15T00:00:00.000Z'),
  completedAt: new Date('2026-09-15T00:01:00.000Z'),
}

const listedWord: TtsJobListItem['words'][number] = {
  wordId: 'word-id',
  lemma: 'ubiquitous',
  revisionId: '22222222-2222-4222-8222-222222222223',
  revisionNumber: 1,
  revisionStatus: 'approved',
  purposeName: '雅思词汇训练',
  themeName: '综合语境',
}

const listedJob: TtsJobListItem = { ...job, words: [listedWord], wordCount: 1 }

const state: RevisionTtsState = {
  configured: true,
  autoGenerateByDefault: false,
  latestJob: job,
  items: [
    {
      slotKey: 'word.pronunciation.us',
      accent: 'american',
      slotInstanceKey: 'word.pronunciation.us',
      contentRef: null,
      label: '单词美音',
      sourceText: 'ubiquitous',
      status: 'succeeded',
      audioAssetId: '22222222-2222-4222-8222-222222222222',
      playbackPath: '/dashboard/audio-assets/22222222-2222-4222-8222-222222222222/playback',
      error: null,
    },
  ],
}

describe('TTS content workflow UI', () => {
  it('keeps the automatic TTS override inside Batch confirmation', () => {
    const cardProps: Parameters<typeof AgentProposalCard>[0] = {
      proposal: {
        id: '11111111-1111-4111-8111-111111111111',
        objectiveId: '22222222-2222-4222-8222-222222222222',
        kind: 'scheme_draft',
        status: 'pending',
        contentHash: 'a'.repeat(64),
        expectedTargetVersion: null,
        inputSummary: { title: '自动音频确认' },
        body: {
          schemaVersion: 'approved-scheme-proposal.v1',
          title: '自动音频确认',
          confirmedFacts: {
            learningPurposes: ['日常英语'],
            purposes: {
              日常英语: {
                difficulty: 'B1',
                targetWords: [
                  {
                    entityType: 'content_word',
                    entityId: '33333333-3333-4333-8333-333333333333',
                    displayValue: 'ubiquitous',
                    normalizedValue: 'ubiquitous',
                  },
                  {
                    entityType: 'content_word',
                    displayValue: 'meticulous',
                    normalizedValue: 'meticulous',
                  },
                ],
              },
            },
          },
          purposePlans: [
            {
              purposeCode: 'purpose-0123456789abcdef01234567',
              purposeName: '日常英语',
              purposeIsNew: true,
              suggestedName: '日常英语词本',
              suggestedTitleEn: 'Everyday English',
              reusableWordIds: ['33333333-3333-4333-8333-333333333333'],
              wordRegistration: {
                newLemmas: ['meticulous'],
                archivedLemmas: ['obsolete'],
                provenance: 'agent_recommendation',
              },
            },
          ],
          contentStandardRef: 'short-training.v2',
          workflowRef: 'short-training-workflow.v2',
          promptArtifacts: [
            {
              stage: 'content',
              taskPromptVersionId: 'content.v1',
              taskPromptTemplate: 'Generate content.',
              taskPromptHash: 'b'.repeat(64),
            },
          ],
          outputContract: {
            schemaVersion: 'content-package.v2',
            moduleVersions: ['lexical.v1'],
          },
          validationPolicy: { rulesVersion: 'rules.v1', requiredChecks: ['schema'] },
          evaluationPolicy: { suiteVersion: 'suite.v1', minimumPassRate: 1 },
          executionPolicy: { maxRepairAttemptsPerStage: 1, maxCalls: 2, maxTotalTokens: 5_000 },
        },
        createdAt: '2026-09-15T00:00:00.000Z',
        resolvedAt: null,
      },
      canWrite: true,
      canApprove: true,
      executionModels: [
        {
          modelVersionId: '44444444-4444-4444-8444-444444444444',
          providerVersionId: '55555555-5555-4555-8555-555555555555',
          providerDisplayName: 'Mock Provider',
          modelDisplayName: 'Mock Model',
          providerCode: 'mock-provider',
          supplierModelId: 'mock-model',
          protocol: 'mock',
          modelVersion: 1,
        },
      ],
      sourceModelVersionId: '44444444-4444-4444-8444-444444444444',
      audioOptions: {
        providerName: 'Local Fake Speech',
        accents: {
          american: { voiceName: 'American Reader' },
          british: { voiceName: 'British Reader' },
        },
      },
      productionCandidates: [],
      pending: false,
      onApply: vi.fn(),
      onReject: vi.fn(),
      onOpenArtifact: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(AgentProposalCard, cardProps))
    expect(html).toContain('aria-label="音频"')
    expect(html).toContain('Mock Provider · Mock Model')
    expect(html).toContain('role="combobox"')
    expect(html).toContain('美音 · American Reader')
    expect(html).toContain('英音 · British Reader')
    expect(html).not.toContain('TTS Provider')
    expect(html).toContain('Local Fake Speech')
    expect(html).toContain('American Reader')
    expect(html).toContain('British Reader')
    expect(html).toContain('日常英语')
    expect(html).toContain('语言难度')
    expect(html).toContain('新建用途')
    expect(html).toContain('确认新建学习用途“日常英语”')
    expect(html).toContain('已有已批准内容')
    expect(html).toContain('全部重新生成')
    expect(html).toContain('词表 · 2 个词')
    expect(html).toContain('新登记')
    expect(html).toContain('其中 1 个将在确认时登记为新词条')
    expect(html).not.toContain('新词来源')
    expect(html).toContain('词条 obsolete')
    // Without a usable voice the batch still generates text, with the audio filled later.
    const textOnly = renderToStaticMarkup(
      createElement(AgentProposalCard, { ...cardProps, audioOptions: null }),
    )
    expect(textOnly).toContain('本批只生成文本，音频可在设置后补全')
  })

  it('renders content audio inside the Revision and exposes an authenticated playback path', () => {
    const html = renderToStaticMarkup(
      createElement(RevisionTtsPanel, {
        wordId: 'word-id',
        revisionId: 'revision-id',
        state,
        canGenerate: true,
        execution: { mode: 'fake' },
      }),
    )
    expect(html).toContain('模拟音频 · 非真实语音')
    expect(html).toContain('单词美音')
    // The list plays through the shared control, not a native browser player.
    expect(html).not.toContain('controls=""')
    expect(html).toContain('/dashboard/audio-assets/22222222-2222-4222-8222-222222222222/playback')
    expect(html).not.toContain('生成音频')
    expect(html).toContain('替换全部音频')
    // Replacing the selected slots takes over the same button only after a selection.
    expect(html).not.toContain('替换音频（')
  })

  it('keeps audio tasks in the existing task center presentation', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [listedJob],
        detailHref: (jobId) => `/dashboard/tasks?tab=audio&ttsJob=${jobId}`,
      }),
    )
    expect(html).toContain('内容音频任务')
    expect(html).toContain('词条任务')
    expect(html).toContain('进度</th>')
    expect(html).not.toContain('>状态</th>')
    const header = html.match(/<thead[\s\S]*?<\/thead>/u)?.[0] ?? ''
    expect(header.match(/<th /gu)).toHaveLength(7)
    expect(html).not.toContain('>内容版本</th>')
    expect(html).toContain('v1')
    expect(html).toContain('已批准')
    expect(html).toContain(
      'href="/dashboard/words/word-id?revision=22222222-2222-4222-8222-222222222223#generated-content"',
    )
    expect(html).toContain(
      'href="/dashboard/words/word-id?revision=22222222-2222-4222-8222-222222222223"',
    )
    expect(html).toContain('ubiquitous')
    expect(html).toContain('手动补全 · 首次执行 · 未选择语音服务')
    expect(html).toContain('雅思词汇训练')
    expect(html).toContain('>已处理 4 / 4</span>')
    expect(html).toContain(`href="/dashboard/tasks?tab=audio&amp;ttsJob=${job.id}"`)
    expect(html).toContain('首次执行')
    expect(html).toContain('1 个音频任务 · 共 4 项音频')
    expect(html).not.toContain('contexta-fake-tts')
    expect(html).not.toContain('语音工作台')
  })

  it('names a replacement as its own kind of task', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [{ ...listedJob, trigger: 'manual', replacing: true }],
        detailHref: (jobId) => `/dashboard/tasks?tab=audio&ttsJob=${jobId}`,
      }),
    )
    expect(html).toContain('替换音频 · 首次执行')
    expect(html).not.toContain('手动补全')
  })

  it('marks a word pronunciation task in place of a version and leaves it without a scope', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [
          {
            ...listedJob,
            taskKey: 'word:word-id',
            taskWordId: 'word-id',
            taskRevisionId: null,
            words: [
              {
                ...listedWord,
                revisionId: null,
                revisionNumber: null,
                revisionStatus: null,
                purposeName: '',
                themeName: '',
              },
            ],
          },
        ],
        detailHref: (jobId) => `/dashboard/tasks?tab=audio&ttsJob=${jobId}`,
      }),
    )
    const row = html.match(/<tbody[\s\S]*?<\/tr>/u)?.[0] ?? ''
    expect(row).toContain('单词发音')
    expect(row).not.toMatch(/>v\d/u)
    expect(row).toContain('href="/dashboard/words/word-id"')
    expect(row).toContain('<span class="text-muted-foreground">—</span>')
  })

  it('shows a bulk audio operation as one batch row counted per word', () => {
    const batchId = '44444444-4444-4444-8444-444444444444'
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [
          {
            ...listedJob,
            status: 'running',
            itemCount: 240,
            wordCount: 240,
            retryJobIds: [job.id],
            batch: {
              id: batchId,
              scope: 'wordbook',
              wordbookId: 'wordbook-id',
              wordbookName: '托福·留学生活',
              mode: 'replace',
              slotKeys: ['word.pronunciation.us'],
              requestedByName: '林老师',
              scopes: [{ purposeName: '雅思词汇训练', themeName: '综合语境' }],
              retryCount: 1,
              lastWord: {
                ...listedJob,
                startedAt: new Date('2026-09-15T00:00:00.000Z'),
                completedAt: new Date('2026-09-15T00:00:03.100Z'),
              },
              wordCounts: {
                total: 240,
                succeeded: 150,
                failed: 4,
                running: 6,
                pending: 80,
                cancelled: 0,
              },
            },
          },
        ],
        detailHref: (jobId) => `/dashboard/tasks?tab=audio&ttsJob=${jobId}`,
        batchHref: (id) => `/dashboard/tasks?tab=audio&ttsBatch=${id}`,
        onRetry: vi.fn(),
      }),
    )
    expect(html).toContain('批量')
    expect(html).toContain('托福·留学生活')
    expect(html).toContain('替换单词美音 · 240 个词条 · 含 1 次重试')
    expect(html).toContain('>已处理 154 / 240 个词条</span>')
    expect(html).toContain('重试失败词条（4）')
    // Latest activity and elapsed time describe the word the batch executed last.
    expect(html).toContain('ubiquitous')
    expect(html).toContain('首次生成完成')
    expect(html).toContain('3.1 秒')
    // A batch does not fold; its words open in the batch drawer.
    expect(html).not.toContain('data-slot="audio-task-fold"')
    expect(html).toContain(`href="/dashboard/tasks?tab=audio&amp;ttsBatch=${batchId}"`)
    // The batch opens as a whole; it has no per-version detail link of its own.
    expect(html).not.toContain(`ttsJob=${job.id}"`)
    expect(html.match(/>查看</gu)).toHaveLength(1)
  })

  it('distinguishes a fully failed audio job from a partially failed one', () => {
    const render = (succeededCount: number) =>
      renderToStaticMarkup(
        createElement(TtsJobList, {
          jobs: [
            {
              ...listedJob,
              status: 'failed',
              itemCount: 12,
              succeededCount,
              failedCount: 12 - succeededCount,
            },
          ],
          detailHref: () => '/dashboard/tasks',
        }),
      )
    expect(render(0)).not.toContain('部分失败')
    expect(render(1)).toContain('成功 1')
    expect(render(1)).toContain('失败 11')
    expect(render(0)).toContain('失败 12')
  })

  it('uses one execution table with independently expandable history and submission time', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobItemList, {
        detail: {
          job: listedJob,
          items: [],
          attempts: [
            { job: listedJob, items: [] },
            { job: { ...listedJob, id: 'old-failure', status: 'failed' }, items: [] },
          ],
        },
      }),
    )
    expect(html).toContain('执行记录')
    expect(html).not.toContain('>模型服务</th>')
    // Executions read as a timeline, newest first, each titled by its order and its source.
    expect(html).toContain('data-slot="tts-executions-timeline"')
    expect(html.match(/<li\b/gu)).toHaveLength(2)
    expect(html.indexOf('第 2 次 · 补全')).toBeLessThan(html.indexOf('首次生成'))
    expect(html).toContain('音频项概况')
    expect(html).toContain('耗时')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('tts-execution-cards')
    expect(html).not.toMatch(/<th[^>]*>执行<\/th>/u)
  })

  it('keeps the selected execution errors readable without repeating word columns in the narrow card', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobItemList, {
        detail: {
          job: listedJob,
          items: [],
          attempts: [
            {
              job: { ...listedJob, status: 'failed' },
              items: [
                {
                  ...listedWord,
                  id: 'failed-item',
                  label: '单词美音',
                  status: 'failed',
                  error: '无法连接语音服务，请稍后重试',
                  completedAt: null,
                },
              ],
            },
          ],
        },
      }),
    )
    expect(html).toContain('无法连接语音服务，请稍后重试')
    expect(html).toContain('单词美音')
    expect(html).toContain('音频名称')
    expect(html).toContain('失败原因')
    expect(html).not.toMatch(/<th\b[^>]*>单词<\/th>/u)
  })

  it('shows retry only for failed audio jobs when the operator can retry', () => {
    const failed = { ...listedJob, status: 'failed' as const, failedCount: 4, succeededCount: 0 }
    const render = (onRetry?: (jobId: string) => void) =>
      renderToStaticMarkup(
        createElement(TtsJobList, {
          jobs: [failed, { ...listedJob, id: 'successful' }],
          detailHref: () => '/dashboard/tasks',
          onRetry,
        }),
      )
    expect(render()).not.toContain('>重试</button>')
    expect(render(() => {})).toContain('>重试</button>')
  })

  it('lists every audio item of a job and opens on its failures', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobItemList, {
        detail: {
          job: { ...listedJob, status: 'failed', succeededCount: 1, failedCount: 1, itemCount: 2 },
          items: [
            {
              ...listedWord,
              id: '33333333-3333-4333-8333-333333333333',
              label: '词卡阅读 · 美式',
              status: 'failed',
              error: 'TTS_PROVIDER_TIMEOUT: 语音服务超时',
              completedAt: new Date('2026-09-15T00:01:00.000Z'),
            },
            {
              ...listedWord,
              id: '44444444-4444-4444-8444-444444444444',
              label: '单词美音',
              status: 'succeeded',
              error: null,
              completedAt: new Date('2026-09-15T00:01:00.000Z'),
            },
          ],
        },
      }),
    )
    expect(html).toContain('词卡阅读 · 美式')
    expect(html).toContain('TTS_PROVIDER_TIMEOUT: 语音服务超时')
    expect(html).toContain('单词美音')
    expect(html).toContain('全部音频 · 2 项')
  })

  it('separates recent audio jobs from the paginated text list using the URL tab', () => {
    const renderTab = (
      tab: string,
      batch?: string,
      activity: ComponentProps<typeof GenerationTaskCenter>['activity'] = {
        text: null,
        audio: null,
      },
    ) =>
      renderToStaticMarkup(
        createElement(GenerationTaskCenter, {
          batches: [],
          selectedBatch: null,
          canWrite: false,
          canViewTechnicalDetails: false,
          query: taskCenterQuerySchema.parse({ tab, batch }),
          total: 0,
          pageSize: 10,
          ttsJobs: [listedJob],
          audioTotal: 1,
          audioPageSize: 20,
          activity,
        }),
      )
    const text = renderTab('text')
    expect(text).toContain('暂无生成任务')
    expect(text).toContain('内容生成')
    expect(text).toContain('音频生成')
    expect(text).not.toContain('data-slot="badge-ripple"')
    expect(text).not.toContain('最近 20 条音频任务')
    const audio = renderTab('audio')
    expect(audio).toContain('音频任务分页')
    expect(audio).toContain('audio-search')
    expect(audio).toContain('>已处理 4 / 4</span>')
    expect(audio).not.toContain('batch-search')
    expect(audio).not.toContain('批次分页')
    expect(audio).not.toContain('Fake TTS 结果只用于')
    const bookmark = renderTab('audio', '55555555-5555-4555-8555-555555555555')
    expect(bookmark).toContain('batch-search')
    expect(bookmark).not.toContain('最近 20 条音频任务')

    // The hidden tab remains observable even when its visible list is empty.
    const hiddenAudio = renderTab('text', undefined, { text: null, audio: 'running' })
    expect(hiddenAudio).toContain('aria-label="音频生成，有任务正在生成"')
    expect(hiddenAudio).not.toContain('aria-label="内容生成，有任务')
    expect(hiddenAudio).toContain('data-slot="badge-ripple"')
    const hiddenText = renderTab('audio', undefined, { text: 'pending', audio: null })
    expect(hiddenText).toContain('aria-label="内容生成，有任务排队中"')
    expect(hiddenText).not.toContain('aria-label="音频生成，有任务')
  })

  const wordLibraryProps = (purposeSelected: boolean): ComponentProps<typeof WordLibraryTable> => ({
    items: [
      {
        id: 'word-id',
        lemma: 'ubiquitous',
        latestRevisionId: '11111111-1111-4111-8111-111111111111',
        latestRevisionStatus: 'draft',
        latestRevisionHasContent: true,
        latestRevisionTtsStatus: 'succeeded',
        latestRevisionQuestionCount: 10,
        purposes: [
          {
            purposeId: 'purpose-academic',
            purposeName: '学术阅读',
            themeId: 'theme',
            themeName: '综合语境',
            revisionNumber: 1,
            revisionId: '11111111-1111-4111-8111-111111111111',
            revisionCreatedAt: new Date('2026-09-15T00:00:00.000Z'),
            status: 'draft',
            hasContent: true,
            ttsStatus: 'succeeded',
            audioSlots: [{ slotKey: 'card.reading', accent: 'american' }],
            latestTtsJobId: null,
            quality: null,
            openReports: { openCount: 0, latest: null },
          },
          {
            purposeId: 'purpose-daily',
            purposeName: '日常沟通',
            themeId: 'theme',
            themeName: '综合语境',
            revisionNumber: 1,
            revisionId: '22222222-2222-4222-8222-222222222222',
            revisionCreatedAt: new Date('2026-09-15T00:00:00.000Z'),
            status: 'approved',
            hasContent: true,
            ttsStatus: 'missing',
            audioSlots: [],
            latestTtsJobId: null,
            quality: null,
            openReports: { openCount: 0, latest: null },
          },
        ],
        submittableRevisionIds: ['11111111-1111-4111-8111-111111111111'],
        archivedAt: null,
        createdAt: new Date('2026-09-14T00:00:00.000Z'),
        updatedAt: new Date('2026-09-15T00:00:00.000Z'),
      },
    ],
    wordbooks: [],
    canManageWordbooks: true,
    canGenerateTts: true,
    purposeSelected,
    canSubmitReview: true,
    canApprove: true,
    ttsExecution: { mode: 'fake' },
    ttsBulkExports: [],
    ttsImports: [
      {
        jobId: '55555555-5555-4555-8555-555555555555',
        status: 'succeeded',
        itemCount: 2,
        succeededCount: 1,
        rejectedCount: 1,
        failedCount: 0,
        lastError: null,
        uploadCompletedAt: new Date('2026-09-15T00:00:00.000Z'),
        byteSize: 73,
        receivedBytes: 73,
        createdAt: new Date('2026-09-15T00:00:00.000Z'),
      },
    ],
    bulkExportScope: { kind: 'word_filter', archived: 'active' },
    filteredHasContent: true,
    canDirectUploadTts: true,
    toolbar: createElement('form', { 'aria-label': '筛选词条' }),
    toolbarActions: createElement('button', { type: 'button' }, '新建词条'),
    filterChips: createElement('div', { 'data-test': 'applied-word-conditions' }, '主题条件'),
  })

  it('keeps review status in collapsed content scopes', () => {
    const html = renderToStaticMarkup(createElement(WordLibraryTable, wordLibraryProps(false)))
    expect(html).toContain('2 份内容')
    expect(html).not.toContain('草稿数')
    expect(html).not.toContain('待审核数')
    expect(html).not.toContain('已批准数')
  })

  it('shows audio completeness and keeps selection actions out of the idle list', () => {
    const html = renderToStaticMarkup(createElement(WordLibraryTable, wordLibraryProps(true)))
    expect(html).toContain('生成概况')
    expect(html).toContain('需处理')
    expect(html).toContain('音频')
    const actions = html.indexOf('data-slot="word-library-actions"')
    const conditions = html.indexOf('data-test="applied-word-conditions"')
    expect(actions).toBeGreaterThan(html.indexOf('aria-label="筛选词条"'))
    for (const label of ['新建词条', '音频']) {
      expect(html.indexOf(label)).toBeGreaterThan(actions)
      expect(html.indexOf(label)).toBeLessThan(conditions)
    }
    expect(html.indexOf('音频')).toBeLessThan(html.indexOf('新建词条'))
    expect(html).not.toContain('选择 TTS Provider')
    expect(html).not.toContain('生成音频（0）')
    expect(html).not.toContain('导出已选（0）')
    expect(html).not.toContain('已选 0 个词条')
    expect(html).toContain('/dashboard/words/word-id')
    expect(html).not.toContain('>查看内容<')
  })

  it('puts the audio menu between joining a wordbook and the primary review action', () => {
    const html = renderToStaticMarkup(
      createElement(WordLibraryActions, {
        count: 12,
        clear: () => {},
        join: createElement('button', { type: 'button' }, '加入词本（12）'),
        audio: createElement('button', { type: 'button' }, '音频'),
        review: createElement('button', { type: 'button' }, '提交审核（8）'),
        idle: createElement('button', { type: 'button' }, '新建词条'),
      }),
    )
    const order = ['已选 12 个词条', '清空选择', '加入词本（12）', '>音频<', '提交审核（8）'].map(
      (label) => html.indexOf(label),
    )
    expect(order.every((position) => position >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html).not.toContain('新建词条')
  })

  it('omits the audio menu when the operator lacks permission', () => {
    const html = renderToStaticMarkup(
      createElement(WordLibraryTable, { ...wordLibraryProps(true), canGenerateTts: false }),
    )
    expect(html).not.toContain('aria-label="音频"')
    expect(html).not.toContain('选择 ZIP 配音包')
  })
})

describe('audio prerequisite failures', () => {
  const unresolved: TtsJobListItem = {
    ...listedJob,
    status: 'failed',
    execution: null,
    providerCode: '',
    voiceCode: '',
    itemCount: 0,
    succeededCount: 0,
    failedCount: 0,
    providerCallCount: 0,
    failureReason: '内容生成失败，未能生成音频',
    retryBlockedReason: '请先重试内容',
    words: [{ ...listedWord, revisionId: null }],
    recoveredRevisionId: null,
  }
  it('shows an unresolved word and the real prerequisite failure without invented audio items', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [unresolved],
        detailHref: (id) => `/dashboard/tasks?tab=audio&ttsJob=${id}`,
        onRetry: vi.fn(),
      }),
    )
    expect(html).toContain('请先重试内容')
    expect(html).toContain('内容生成失败，未能生成音频')
    expect(html).toContain('未发起合成')
    expect(html).toContain('disabled')
    expect(html).not.toContain('revision=null')
    expect(html).not.toContain('0/0')
    const detail = renderToStaticMarkup(
      createElement(TtsJobItemList, { detail: { job: unresolved, items: [] } }),
    )
    expect(detail).toContain('请先重试内容')
    expect(detail).not.toContain('没有失败的音频项')
  })
  it('offers audio retry against the recovered revision and keeps the original failure readable', () => {
    const ready = {
      ...unresolved,
      retryBlockedReason: null,
      recoveredRevisionId: listedWord.revisionId,
      words: [listedWord],
    }
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [ready],
        detailHref: (id) => `/dashboard/tasks?ttsJob=${id}`,
        onRetry: vi.fn(),
      }),
    )
    expect(html).toContain('内容已就绪')
    expect(html).toContain(`revision=${listedWord.revisionId}`)
    expect(html).not.toContain('请先重试内容')
    expect(html).not.toContain(' disabled=')
    expect(html).toContain('内容生成失败，未能生成音频')
  })
  it('keeps a settled failure as neutral history without a retry action', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [{ ...unresolved, failureResolved: true, retryBlockedReason: '音频已补齐' }],
        detailHref: (id) => `/dashboard/tasks?ttsJob=${id}`,
        onRetry: vi.fn(),
      }),
    )
    expect(html).toContain('已补齐')
    expect(html).toContain('查看')
    expect(html).not.toContain('>重试<')
    expect(html).not.toContain('text-destructive')
    expect(html).not.toContain('0/0')
  })
})

describe('audio item retry scope', () => {
  it('offers retry only for current failed slots and keeps success and in-flight slots intact', () => {
    const word = listedWord
    const item = (id: string, slot: string, status: 'failed' | 'running' | 'succeeded') => ({
      ...word,
      id,
      slotInstanceKey: slot,
      label: slot,
      status,
      error: status === 'failed' ? `错误 ${slot}` : null,
      startedAt: new Date('2026-09-15T00:00:00Z'),
      completedAt: status === 'running' ? null : new Date('2026-09-15T00:00:02Z'),
    })
    const html = renderToStaticMarkup(
      createElement(TtsJobItemList, {
        canRetry: true,
        execution: { mode: 'fake' },
        detail: {
          job: listedJob,
          items: [],
          attempts: [
            {
              job: { ...listedJob, id: 'latest', createdAt: new Date('2026-09-16T00:00:00Z') },
              items: [
                item('a', 'slot-a', 'running'),
                item('b', 'slot-b', 'failed'),
                item('c', 'slot-c', 'succeeded'),
              ],
            },
            {
              job: { ...listedJob, id: 'old', status: 'failed' },
              items: [item('old-a', 'slot-a', 'failed')],
            },
          ],
        },
      }),
    )
    expect(html).toContain('aria-label="重试slot-b"')
    expect(html).not.toContain('aria-label="重试slot-a"')
    expect(html).not.toContain('aria-label="重试slot-c"')
    expect(html).toContain('2.0 秒')
    expect(html).toContain('计时中')
    expect(html).toContain('重试失败音频（1）')
  })
})

it('keeps regeneration available for successful audio and hides it from read-only operators', () => {
  const detail = {
    job: listedJob,
    items: [
      {
        ...listedWord,
        id: 'success-item',
        slotInstanceKey: 'word.pronunciation.us',
        label: '单词美音',
        status: 'succeeded' as const,
        error: null,
        completedAt: new Date(),
      },
    ],
  }
  const render = (canRetry: boolean) =>
    renderToStaticMarkup(
      createElement(TtsJobItemList, { detail, canRetry, execution: { mode: 'fake' } }),
    )
  expect(render(true)).toContain('>重新生成</button>')
  expect(render(true)).toContain('aria-label="重新生成单词美音"')
  expect(render(true)).not.toContain('重试全部失败项')
  expect(render(false)).not.toContain('>重新生成</button>')
})

describe('audio task activity and completion presentation', () => {
  const renderJobs = (jobs: TtsJobListItem[]) =>
    renderToStaticMarkup(
      createElement(TtsJobList, { jobs, detailHref: () => '/dashboard/tasks?tab=audio' }),
    )

  it('groups by latest business-day activity and folds older history only beside other groups', () => {
    const html = renderJobs([
      { ...listedJob, id: 'older', activityDay: 'earlier' },
      { ...listedJob, id: 'recent', activityDay: 'recent' },
      { ...listedJob, id: 'yesterday', activityDay: 'yesterday' },
      { ...listedJob, id: 'today', status: 'running', activityDay: 'today' },
    ])
    expect(html.indexOf('data-activity-day="today"')).toBeLessThan(
      html.indexOf('data-activity-day="yesterday"'),
    )
    expect(html.indexOf('data-activity-day="yesterday"')).toBeLessThan(
      html.indexOf('data-activity-day="recent"'),
    )
    expect(html).toContain('aria-expanded="false" aria-controls="audio-tasks-earlier"')
    expect(html).not.toContain('id="audio-tasks-earlier"')
    expect(html).toContain('进行中 1')
    expect(renderJobs([{ ...listedJob, activityDay: 'earlier' }])).toContain(
      'aria-expanded="true" aria-controls="audio-tasks-earlier"',
    )
  })

  it('uses business midnight and the latest update, and preserves the server bucket', () => {
    const now = new Date('2026-11-20T16:01:00Z')
    const classify = (date: string) =>
      audioTaskActivityDay({ ...listedJob, updatedAt: new Date(date) }, now)
    expect(classify('2026-11-20T16:00:00Z')).toBe('today')
    expect(classify('2026-11-20T15:59:59Z')).toBe('yesterday')
    expect(classify('2026-11-15T16:00:00Z')).toBe('recent')
    expect(classify('2026-11-13T16:00:00Z')).toBe('earlier')
    expect(audioTaskActivityDay({ ...listedJob, activityDay: 'today' }, now)).toBe('today')
  })

  it('sorts by latest activity within each group and keeps retry counts in the task subtitle', () => {
    const html = renderJobs([
      {
        ...listedJob,
        id: 'a',
        activityDay: 'today',
        updatedAt: new Date('2026-11-21T00:00:00Z'),
        words: [{ ...listedWord, lemma: 'older-activity' }],
      },
      {
        ...listedJob,
        id: 'b',
        activityDay: 'today',
        updatedAt: new Date('2026-11-21T01:00:00Z'),
        attemptCount: 3,
        words: [{ ...listedWord, lemma: 'newer-activity' }],
      },
    ])
    expect(html.indexOf('>newer-activity</a>')).toBeLessThan(html.indexOf('>older-activity</a>'))
    expect(html).toContain('3 次执行')
  })

  it('counts terminal failures and cancellations as completed while retaining all item states', () => {
    const html = renderJobs([
      {
        ...listedJob,
        status: 'running',
        itemCount: 8,
        succeededCount: 3,
        failedCount: 2,
        runningCount: 1,
        pendingCount: 1,
        cancelledCount: 1,
      },
    ])
    expect(html).toContain('aria-valuenow="75"')
    expect(html).toContain('已处理 6 / 8 项')
    for (const segment of ['succeeded', 'running', 'failed', 'cancelled'])
      expect(html).toContain(`data-progress-segment="${segment}"`)
    expect(html).toContain('排队 1')
    expect(html.match(/data-slot="badge-ripple"/gu)).toHaveLength(2)
    // Like the content generation tab, only finished failed or cancelled tasks need attention.
    expect(html).not.toContain('需关注')
    const failed = renderJobs([
      { ...listedJob, status: 'failed', succeededCount: 0, failedCount: 4 },
    ])
    expect(failed).toContain('aria-valuenow="100"')
    expect(failed).toContain('失败 4')
    expect(failed).toContain('需关注 1')
    const empty = renderJobs([])
    expect(empty).toContain('colSpan="7"')
    expect(empty).not.toContain('data-slot="progress-track"')
  })
})

describe('audio execution disclosure and toolbar', () => {
  const oldAttempt = {
    ...listedJob,
    id: 'old-attempt',
    status: 'failed' as const,
    providerName: '历史服务',
    succeededCount: 0,
    failedCount: 4,
    createdAt: new Date('2026-09-14T00:00:00Z'),
  }
  const attempts = [{ ...listedJob, providerName: '最新服务' }, oldAttempt]
  const detailHref = (id: string, revision?: string | null, attempt?: string) =>
    `/dashboard/tasks?ttsJob=${id}&ttsRevision=${revision ?? ''}${attempt ? `&ttsAttempt=${attempt}` : ''}`

  it('starts execution history folded and provides precise per-attempt detail links', () => {
    const task = { ...listedJob, taskRevisionId: listedWord.revisionId, attempts, attemptCount: 2 }
    const main = renderToStaticMarkup(createElement(TtsJobList, { jobs: [task], detailHref }))
    expect(main).toContain('aria-expanded="false" aria-controls="audio-task-attempts-')
    expect(main).toContain('含 2 次执行')
    const firstCell = main.match(/<td\b[\s\S]*?<\/td>/u)?.[0] ?? ''
    expect(firstCell.indexOf('data-slot="audio-task-fold"')).toBeLessThan(
      firstCell.indexOf('lang="en"'),
    )
    expect(firstCell).toMatch(
      /<button[^>]*data-slot="audio-task-fold"[\s\S]*?<svg[\s\S]*?<\/button>/u,
    )
    expect(firstCell).not.toContain('group/attempts')
    expect(main).not.toContain('历次执行记录</table>')
    expect(main).not.toContain('查看本次明细')
    expect(main).not.toContain('ttsAttempt=')
    const history = renderToStaticMarkup(createElement(TtsTaskAttempts, { job: task, detailHref }))
    const header = history.match(/<thead[\s\S]*?<\/thead>/u)?.[0] ?? ''
    expect(header.match(/<th /gu)).toHaveLength(7)
    expect(history).toContain('本次范围')
    expect(history).not.toContain('本次结果')
    const titles = [...history.matchAll(/<span class="font-medium">([^<]+)<\/span>/gu)]
    expect(titles.map((title) => title[1])).toEqual(['第 2 次 · 补全', '首次生成'])
    expect(history.match(/aria-label="查看首次生成的音频明细"/gu)).toHaveLength(2)
    expect(history.match(/aria-label="查看第 2 次 · 补全的音频明细"/gu)).toHaveLength(2)
    expect(history).toContain('全部 4 项')

    expect(history).toContain('历史服务')
    expect(history).toContain('ttsAttempt=old-attempt')
    expect(history).toContain('ttsRevision=22222222-2222-4222-8222-222222222223')
    expect(history).toContain('查看完整音频明细')
  })

  it('opens only the requested execution and falls back to latest for a stale attempt id', () => {
    const detail = {
      job: listedJob,
      items: [],
      attempts: attempts.map((job) => ({ job, items: [] })),
    }
    const render = (focusAttemptId?: string) =>
      renderToStaticMarkup(createElement(TtsJobItemList, { detail, focusAttemptId }))
    const focused = render('old-attempt')
    expect(focused).toContain('aria-expanded="true" aria-controls="tts-execution-old-attempt"')
    expect(focused).toContain(`aria-expanded="false" aria-controls="tts-execution-${listedJob.id}"`)
    expect(focused.match(/aria-expanded="true"/gu)).toHaveLength(1)
    expect(focused).toContain('data-tts-highlighted="true"')
    expect(render('missing-attempt')).toContain(
      `aria-expanded="true" aria-controls="tts-execution-${listedJob.id}"`,
    )
    expect(render()).not.toContain('data-tts-highlighted="true"')
  })

  it('retains waiting-service and failure context in the progress column', () => {
    const html = renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [
          {
            ...listedJob,
            status: 'pending',
            waitingForProvider: true,
            succeededCount: 0,
            pendingCount: 4,
            failureReason: '服务暂时不可用',
          },
        ],
        detailHref,
      }),
    )
    expect(html).toContain('等待语音服务恢复')
    expect(html).toContain('title="服务暂时不可用"')
    expect(html).toContain('data-slot="badge-ripple"')
    expect(html).not.toContain('>状态</th>')
  })

  it('places page retry next to refresh above the audio table and respects permissions', () => {
    const render = (canRetryAudio: boolean) =>
      renderToStaticMarkup(
        createElement(GenerationTaskCenter, {
          batches: [],
          selectedBatch: null,
          canWrite: false,
          canViewTechnicalDetails: false,
          canRetryAudio,
          query: taskCenterQuerySchema.parse({ tab: 'audio' }),
          total: 0,
          pageSize: 20,
          ttsJobs: [{ ...listedJob, status: 'failed', failedCount: 4, succeededCount: 0 }],
          audioTotal: 1,
          audioPageSize: 20,
        }),
      )
    const html = render(true)
    const toolbar = html.indexOf('data-slot="audio-task-actions"')
    const retry = html.indexOf('重试本页失败任务（1）')
    expect(toolbar).toBeGreaterThan(-1)
    expect(retry).toBeGreaterThan(html.indexOf('刷新', toolbar))
    expect(retry).toBeLessThan(html.indexOf('aria-label="内容音频任务"'))
    expect(html.match(/重试本页失败任务（1）/gu)).toHaveLength(1)
    expect(render(false)).not.toContain('重试本页失败任务（')
  })
})

describe('audio latest activity and elapsed columns', () => {
  const render = (overrides: Partial<TtsJobListItem> = {}) =>
    renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [{ ...listedJob, ...overrides }],
        detailHref: () => '/dashboard/tasks',
      }),
    )

  it('shows seven main columns with the same latest execution supplying activity and duration', () => {
    const old = {
      ...listedJob,
      id: 'old',
      createdAt: new Date('2026-09-14T00:00:00Z'),
      startedAt: new Date('2026-09-14T00:00:00Z'),
      completedAt: new Date('2026-09-14T00:10:00Z'),
    }
    const latest = {
      ...listedJob,
      id: 'new',
      status: 'failed' as const,
      retryOfJobId: old.id,
      startedAt: new Date('2026-09-15T00:00:00Z'),
      completedAt: new Date('2026-09-15T00:00:03.500Z'),
    }
    // The current slot summary may be successful while the newest regeneration failed.
    const html = render({ status: 'succeeded', attempts: [old, latest], attemptCount: 2 })
    const header = html.match(/<thead[\s\S]*?<\/thead>/u)?.[0] ?? ''
    expect([...header.matchAll(/<th [^>]*>([^<]+)<\/th>/gu)].map((match) => match[1])).toEqual([
      '词条任务',
      '用途 · 主题',
      '进度',
      '最近活动',
      '最近耗时',
      '提交时间',
      '操作',
    ])
    expect(html).toContain('<span class="text-destructive">第 2 次重试失败</span>')
    expect(html).toContain('09-15 08:00')
    expect(html).toContain('3.5 秒')
    expect(html).not.toContain('600.0 秒')
    expect(html).toContain('手动补全 · 含 2 次执行 · 未选择语音服务')
  })

  it('covers first execution, imports, running, queueing, recovery and missing start times', () => {
    expect(render()).toContain('首次生成完成')
    expect(render()).not.toContain('0.0 秒')
    expect(render({ trigger: 'external_import' })).toContain('首次导入完成')
    const running = render({ status: 'running', startedAt: listedJob.createdAt, completedAt: null })
    expect(running).toContain('首次生成中')
    expect(running).toContain('计时中')
    expect(render({ status: 'pending', completedAt: null })).toContain('首次生成排队中')
    expect(render({ status: 'pending', waitingForProvider: true })).toContain('等待语音服务恢复')
    expect(render({ status: 'failed', failureResolved: true })).toContain('原失败音频已补齐')
    expect(render({ status: 'cancelled' })).toContain('首次生成已取消')
    expect(render({ attempts: [{ ...listedJob, id: 'unlinked' }], attemptCount: 2 })).toContain(
      '第 2 次补全完成',
    )
  })
})

describe('audio task content scope and scheme', () => {
  const render = (overrides: Partial<TtsJobListItem> = {}) =>
    renderToStaticMarkup(
      createElement(TtsJobList, {
        jobs: [{ ...listedJob, ...overrides }],
        detailHref: () => '/dashboard/tasks',
      }),
    )

  it('names the scheme an automatic task followed instead of the bare trigger', () => {
    const html = render({ trigger: 'automatic', schemeName: '托福留学生活 · 第 2 批' })
    expect(html).toContain('随方案 · 托福留学生活 · 第 2 批 · 首次执行')
    expect(html).not.toContain('自动生成 · 首次执行')
    expect(render({ trigger: 'automatic' })).toContain('自动生成 · 首次执行')
  })

  it('shows the purpose over the theme the version belongs to', () => {
    const html = render()
    expect(html).toContain(
      '雅思词汇训练</span><span class="wrap-anywhere text-xs text-muted-foreground">综合语境',
    )
  })
})
