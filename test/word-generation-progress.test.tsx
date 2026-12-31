import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  summarizeCombinedGeneration,
  summarizeWordGeneration,
  WordGenerationDetails,
  WordGenerationProgressCell,
  wordGenerationRows,
} from '@/components/word-generation-progress'
import { WordContentScopeTable, WordLibraryTable } from '@/components/word-library-table'
import type { WordPurposeContent } from '@/modules/content/service'
import type { WordGenerationProgress } from '@/modules/content/word-generation-query'

vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/dashboard/words',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content', () => ({
  addSelectedWordsToWordbookAction: vi.fn(),
  submitWordRevisionsAction: vi.fn(),
}))
vi.mock('@/app/dashboard/actions/tts', () => ({
  createManualTtsJobAction: vi.fn(),
  createBulkTtsJobsAction: vi.fn(),
  summarizeAudioPackageExportAction: vi.fn(),
  completeTtsImportUploadAction: vi.fn(),
  prepareTtsImportUploadAction: vi.fn(),
}))

const progress = (status: WordGenerationProgress['status']): WordGenerationProgress => ({
  purposeId: 'academic',
  purposeName: '学术阅读',
  themeId: 'theme',
  themeName: '综合语境',
  batchId: 'batch-id',
  runId: '11111111-1111-4111-8111-111111111111',
  status,
})

function props(purposeSelected: boolean): ComponentProps<typeof WordLibraryTable> {
  return {
    items: [
      {
        id: 'word-id',
        lemma: 'abound',
        latestRevisionId: null,
        latestRevisionStatus: null,
        latestRevisionHasContent: false,
        latestRevisionTtsStatus: 'unconfigured',
        latestRevisionQuestionCount: 0,
        purposes: [],
        submittableRevisionIds: [],
        archivedAt: null,
        createdAt: new Date('2026-10-21'),
        updatedAt: new Date('2026-10-21'),
      },
    ],
    wordbooks: [],
    canManageWordbooks: false,
    canGenerateTts: false,
    ttsExecution: { mode: 'fake' },
    ttsBulkExports: [],
    ttsImports: [],
    bulkExportScope: { kind: 'word_filter', archived: 'active' },
    filteredHasContent: true,
    canDirectUploadTts: false,
    purposeSelected,
    canSubmitReview: false,
    canApprove: false,
  }
}

const render = (input: ComponentProps<typeof WordLibraryTable>) =>
  renderToStaticMarkup(createElement(WordLibraryTable, input))

describe('word library generation progress', () => {
  it('plays the bound pronunciation from the word row', () => {
    const input = props(false)
    input.pronunciationByWord = {
      'word-id': [
        {
          slotKey: 'word.pronunciation.us',
          label: '单词美音',
          playbackPath: '/dashboard/audio-assets/asset-us/playback',
        },
      ],
    }
    const html = render(input)
    expect(html).toContain('src="/dashboard/audio-assets/asset-us/playback"')
    expect(html).toContain('aria-label="播放 abound 的单词美音"')
    expect(render(props(false))).not.toContain('<audio')
  })

  it('shows per-purpose generation counts separately from draft/review counts', () => {
    const input = props(false)
    input.generationProgressByWord = {
      'word-id': [
        progress('running'),
        { ...progress('pending'), purposeId: 'daily', purposeName: '日常沟通' },
      ],
    }
    const html = render(input)
    expect(html).toContain('生成概况')
    expect(html).toContain('展开生成明细')
    expect(html).not.toContain('排队中')
    expect(html).not.toContain('草稿数')
    expect(html).not.toContain('待审核数')
    expect(html).not.toContain('已批准数')
    expect(html).not.toContain('abound 草稿 1 个学习用途')
    const toggle = html.match(
      /<button\b[^>]*aria-label="展开 abound 的内容"[^>]*>[\s\S]*?<\/button>/,
    )?.[0]
    expect(toggle).toBeDefined()
    expect(toggle).toContain('2 份内容')
    expect(toggle).toContain('aria-expanded="false"')
    expect(toggle).toContain('aria-controls="scopes-word-id"')
    expect(html.match(/aria-controls="scopes-word-id"/g)).toHaveLength(1)
  })

  it.each(['pending', 'running', 'failed', 'cancelled'] as const)(
    'shows %s for a first generation without claiming content already exists',
    (status) => {
      const input = props(true)
      input.generationProgressByWord = { 'word-id': [progress(status)] }
      const html = render(input)
      expect(html).toContain(
        { pending: '排队中', running: '生成中', failed: '需处理', cancelled: '需处理' }[status],
      )
      expect(html).toContain('1 份内容')
      expect(html).toContain('展开生成明细')
      expect(html).not.toContain('查看词条')
    },
  )

  it('preserves approved content while regeneration is running or fails', () => {
    const input = props(true)
    const word = input.items[0]
    if (!word) throw new Error('Missing fixture word')
    word.latestRevisionStatus = 'approved'
    word.latestRevisionHasContent = true
    word.latestRevisionId = 'revision-academic'
    word.purposes = [content('academic', { status: 'approved' })]
    for (const status of ['running', 'failed'] as const) {
      input.generationProgressByWord = { 'word-id': [progress(status)] }
      const html = render(input)
      expect(word.purposes[0]?.status).toBe('approved')
      expect(html).toContain(status === 'running' ? '生成中' : '需处理')
    }
    word.latestRevisionStatus = 'draft'
    input.generationProgressByWord = { 'word-id': [progress('succeeded')] }
    const completed = render(input)
    expect(completed).toContain('需处理')
    expect(completed).not.toContain('重新生成中')
    expect(completed).not.toContain('查看生成任务')
  })

  it('keeps the no-content state when the chosen purpose has no generation task', () => {
    expect(render(props(true))).toContain('未开始')
  })

  it('links both word and view action to the newest generated scope regardless of scope order', () => {
    const input = props(false)
    input.items = [
      {
        ...fixtureWord(),
        purposes: [
          content('older', { revisionCreatedAt: new Date('2026-02-01'), themeId: 'old-theme' }),
          content('newest', { revisionCreatedAt: new Date('2026-11-01'), themeId: 'new-theme' }),
          content('empty', { hasContent: false, revisionCreatedAt: new Date('2026-11-20') }),
        ],
      },
    ]
    const html = render(input)
    const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)].filter((match) =>
      match[1]?.startsWith('/dashboard/words/word-id?'),
    )
    expect(links).toHaveLength(2)
    expect(links[0]?.[1]).toBe(links[1]?.[1])
    const destination = new URL(
      links[0]?.[1]?.replaceAll('&amp;', '&') ?? '',
      'https://example.test',
    )
    expect(destination.searchParams.get('purpose')).toBe('newest')
    expect(destination.searchParams.get('theme')).toBe('new-theme')
    expect(destination.searchParams.get('revision')).toBe('revision-newest')
    expect(html).toContain('aria-label="查看 abound 的内容"')
  })

  it('keeps the selected empty scope as the view destination before content is generated', () => {
    const input = props(true)
    input.bulkExportScope = {
      kind: 'word_filter',
      archived: 'active',
      purposeId: 'academic',
      themeId: 'theme',
    }
    input.intendedScopesByWord = {
      'word-id': [
        {
          purposeId: 'academic',
          purposeName: '学术阅读',
          themeId: 'theme',
          themeName: '综合语境',
        },
      ],
    }
    const html = render(input)
    expect(html).toContain('purpose=academic&amp;theme=theme')
    expect(html).not.toContain('&amp;revision=')
  })

  it('keeps empty-table column spans aligned with the six data columns and optional selection', () => {
    for (const [canManageWordbooks, canGenerateTts] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const input = props(false)
      input.canManageWordbooks = canManageWordbooks
      input.canGenerateTts = canGenerateTts
      input.items = []
      const html = render(input)
      const headers = [...html.matchAll(/<th\s/g)].length
      expect(headers).toBe(canManageWordbooks || canGenerateTts ? 7 : 6)
      expect(html).toContain(`colSpan="${headers}"`)
      const labels = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((match) => match[1])
      expect(labels.slice(-6)).toEqual(['单词', '发音', '内容', '生成概况', '创建时间', '操作'])
      expect(html).not.toContain('展开内容</span>')
    }
  })
})

function content(
  purposeId: string,
  overrides: Partial<WordPurposeContent> = {},
): WordPurposeContent {
  return {
    purposeId,
    purposeName: purposeId,
    themeId: 'theme',
    themeName: '综合语境',
    revisionNumber: 1,
    revisionId: `revision-${purposeId}`,
    revisionCreatedAt: new Date('2026-03-02T08:30:00Z'),
    status: 'draft',
    hasContent: true,
    ttsStatus: 'missing',
    audioSlots: [],
    latestTtsJobId: null,
    quality: null,
    openReports: { openCount: 0, latest: null },
    ...overrides,
  }
}

function fixtureWord() {
  const word = props(false).items[0]
  if (!word) throw new Error('Missing fixture word')
  return word
}

describe('combined generation details', () => {
  it('combines running work and independent problems without counting an active retry as failed', () => {
    const running = {
      purposeId: 'a',
      purposeName: 'a',
      themeId: 'theme',
      themeName: '综合语境',
      generation: progress('running'),
    }
    expect(summarizeCombinedGeneration([running])).toEqual({
      active: 'running',
      needsAttention: false,
      unstarted: false,
    })
    const failed = {
      purposeId: 'b',
      purposeName: 'b',
      themeId: 'theme',
      themeName: '综合语境',
      generation: progress('failed'),
    }
    expect(summarizeCombinedGeneration([running, failed])).toEqual({
      active: 'running',
      needsAttention: true,
      unstarted: false,
    })
    expect(
      summarizeCombinedGeneration([
        { ...running, generation: progress('pending') },
        {
          purposeId: 'c',
          purposeName: 'c',
          themeId: 'theme',
          themeName: '综合语境',
          content: content('c', { ttsStatus: 'failed' }),
        },
      ]),
    ).toEqual({ active: 'pending', needsAttention: true, unstarted: false })
    expect(
      summarizeCombinedGeneration([
        {
          purposeId: 'c',
          purposeName: 'c',
          themeId: 'theme',
          themeName: '综合语境',
          content: content('c', { ttsStatus: 'running' }),
        },
      ]),
    ).toEqual({ active: 'running', needsAttention: false, unstarted: false })
  })

  it('renders at most two badges with no external text/audio labels or counts', () => {
    const word = fixtureWord()
    const html = renderProgress(word, [
      progress('running'),
      { ...progress('failed'), purposeId: 'daily' },
    ])
    expect(html.match(/data-slot="badge"/g)).toHaveLength(2)
    expect(html).toContain('生成中')
    expect(html).toContain('需处理')
    expect(html).toContain('data-slot="badge-ripple"')
    expect(html).toContain('animate-ping')
    expect(html.match(/data-slot="badge-dot"/g)).toHaveLength(2)
    expect(html).not.toContain('文本')
    expect(html).not.toContain('音频')
    expect(html).not.toContain('个学习用途')
  })

  it('joins imported content and first-generation tasks without leaking another purpose into the selected view', () => {
    const word = fixtureWord()
    word.latestRevisionId = 'revision-academic'
    word.purposes = [content('academic'), content('daily')]
    expect(wordGenerationRows(word, [], true).map((row) => row.purposeId)).toEqual([
      'academic',
      'daily',
    ])
    word.purposes = []
    word.latestRevisionId = null
    const first = wordGenerationRows(word, [progress('pending')], true)
    expect(first).toHaveLength(1)
    expect(first[0]?.content).toBeUndefined()
    expect(summarizeWordGeneration(first).audio).toEqual([])
    expect(wordGenerationRows(word, [progress('pending')], false)).toHaveLength(1)
  })

  it('retains simultaneous audio problems and active work, and separates first attempts from regeneration', () => {
    const word = fixtureWord()
    word.purposes = [
      content('academic', { status: 'approved', ttsStatus: 'succeeded' }),
      content('daily', { ttsStatus: 'failed' }),
      content('business', { ttsStatus: 'running' }),
      content('reading', { ttsStatus: 'stale' }),
    ]
    const rows = wordGenerationRows(
      word,
      [progress('failed'), { ...progress('failed'), purposeId: 'new-purpose' }],
      false,
    )
    const summary = summarizeWordGeneration(rows)
    expect(summary.text).toEqual([
      { status: 'failed', label: '生成失败', count: 1 },
      { status: 'failed', label: '重新生成失败', count: 1 },
    ])
    expect(summary.audio.map((item) => item.status)).toEqual(['failed', 'stale', 'running'])
  })

  it('links exact text and audio tasks, and only offers audio generation to operators who can write', () => {
    const word = fixtureWord()
    word.purposes = [content('academic', { ttsStatus: 'failed', latestTtsJobId: 'audio-job-id' })]
    const rows = wordGenerationRows(word, [progress('failed')], false)
    const detail = (canGenerateTts: boolean) =>
      renderToStaticMarkup(
        createElement(WordGenerationDetails, {
          lemma: 'abound',
          rows,
          canGenerateTts,
          ttsExecution: { mode: 'fake' },
        }),
      )
    expect(detail(false)).toContain(
      'batch=batch-id&amp;q=abound&amp;view=history&amp;focusRun=11111111-1111-4111-8111-111111111111#run-11111111-1111-4111-8111-111111111111',
    )
    expect(detail(false)).toContain('/dashboard/tasks?ttsJob=audio-job-id')
    expect(detail(false)).toContain('内容重新生成失败')
    expect(detail(false)).toContain('音频生成失败')
    expect(detail(false)).not.toContain('<table')
    expect(detail(false)).not.toContain('<th')
    expect(detail(false)).not.toContain('补全音频')
    expect(detail(true)).toContain('补全音频')
    const revision = rows[0]?.content
    if (!revision) throw new Error('Missing detail content')
    revision.ttsStatus = 'running'
    expect(detail(true)).not.toContain('补全音频')
    revision.ttsStatus = 'stale'
    expect(detail(true)).toContain('更新音频')
  })

  it('omits completed purposes and review status from the remaining audio details', () => {
    const word = fixtureWord()
    word.purposes = [
      content('finished-purpose', { status: 'approved', ttsStatus: 'succeeded' }),
      content('academic', { status: 'in_review', ttsStatus: 'missing' }),
    ]
    const html = renderToStaticMarkup(
      createElement(WordGenerationDetails, {
        lemma: 'abound',
        rows: wordGenerationRows(word, [progress('succeeded')], false),
        canGenerateTts: true,
        ttsExecution: { mode: 'fake' },
      }),
    )
    expect(html).toContain('学术阅读')
    expect(html).toContain('音频')
    expect(html).toContain('补全音频')
    expect(html).not.toContain('finished-purpose')
    expect(html).not.toContain('文本')
    expect(html).not.toContain('待审核')
    expect(html).not.toContain('已批准')
    expect(html).not.toContain('/dashboard/tasks?batch=')
  })

  it('labels content directly without headers or an audio failure before content exists', () => {
    const html = renderToStaticMarkup(
      createElement(WordGenerationDetails, {
        lemma: 'abound',
        rows: [
          {
            purposeId: 'academic',
            purposeName: '学术阅读',
            themeId: 'theme',
            themeName: '综合语境',
            generation: progress('pending'),
          },
        ],
        canGenerateTts: true,
        ttsExecution: { mode: 'fake' },
      }),
    )
    expect(html).toContain('内容排队中')
    expect(html).not.toContain('音频')
    expect(html).not.toContain('<th')
    expect(html).toContain('/dashboard/tasks?batch=')
  })
})

function renderProgress(
  word: ReturnType<typeof fixtureWord>,
  progressRows: WordGenerationProgress[] = [],
  purposeSelected = false,
) {
  return renderToStaticMarkup(
    createElement(WordGenerationProgressCell, {
      word,
      progress: progressRows,
      purposeSelected,
      canGenerateTts: true,
      ttsExecution: { mode: 'fake' },
    }),
  )
}

describe('completed generation state', () => {
  it.each(['generated', 'imported'] as const)(
    'shows the same noninteractive completion for %s content',
    (origin) => {
      const word = fixtureWord()
      word.purposes = [content('academic', { ttsStatus: 'succeeded' })]
      const html = renderProgress(word, origin === 'generated' ? [progress('succeeded')] : [])
      expect(html).toContain('已完成')
      expect(html).toContain('bg-success/70')
      expect(html).not.toContain('<button')
      expect(html).not.toContain('明细')
      expect(html).not.toContain('内容已就绪')
    },
  )

  it('distinguishes no task from an empty latest revision despite a historical success', () => {
    const word = fixtureWord()
    expect(renderProgress(word)).toContain('未开始')
    word.purposes = [content('academic', { hasContent: false, ttsStatus: 'unconfigured' })]
    const html = renderProgress(word, [progress('succeeded')])
    expect(html).toContain('需处理')
    expect(html).not.toContain('已完成')
    expect(html).toContain('明细')
  })

  it('reopens for new text tasks and the latest revision audio, then settles again', () => {
    const word = fixtureWord()
    word.purposes = [content('academic', { ttsStatus: 'succeeded' })]
    expect(renderProgress(word, [progress('succeeded')])).toContain('已完成')
    for (const status of ['pending', 'running', 'failed'] as const) {
      const html = renderProgress(word, [progress(status)])
      expect(html).toContain('明细')
      expect(html).not.toContain('已完成')
      expect(html).not.toContain('可试听')
    }
    for (const ttsStatus of ['missing', 'pending', 'running', 'stale', 'failed'] as const) {
      word.purposes = [content('academic', { revisionId: 'new-revision', ttsStatus })]
      const html = renderProgress(word, [progress('succeeded')])
      expect(html).toContain(
        ttsStatus === 'running' ? '生成中' : ttsStatus === 'pending' ? '排队中' : '需处理',
      )
      expect(html).toContain('明细')
      expect(html).not.toContain('已完成')
      expect(html).not.toContain('已生成')
    }
    word.purposes = [content('academic', { revisionId: 'new-revision', ttsStatus: 'succeeded' })]
    expect(renderProgress(word, [progress('succeeded')])).toContain('已完成')
  })

  it('keeps completion scoped to the selected purpose', () => {
    const word = fixtureWord()
    word.latestRevisionId = 'revision-academic'
    word.purposes = [content('academic', { ttsStatus: 'succeeded' }), content('daily')]
    const daily = word.purposes.pop()
    expect(renderProgress(word, [progress('succeeded')], true)).toContain('已完成')
    if (daily) word.purposes.push(daily)
    const all = renderProgress(word, [progress('succeeded')])
    expect(all).toContain('需处理')
    expect(all).not.toContain('已完成')
  })

  it('hides cancelled regeneration when usable content remains', () => {
    const word = fixtureWord()
    word.purposes = [content('academic', { ttsStatus: 'succeeded' })]
    expect(renderProgress(word, [progress('cancelled')])).toContain('已完成')
    word.purposes = []
    expect(renderProgress(word, [progress('cancelled')])).toContain('需处理')
  })
})

// A book may declare a scope before it has a generation attempt or a revision.
describe('intended wordbook content scopes', () => {
  it('keeps ungenerated membership visible without borrowing another theme revision', () => {
    const word = fixtureWord()
    const rows = wordGenerationRows(word, [], false, [
      {
        purposeId: 'academic',
        purposeName: '学术阅读',
        themeId: 'campus',
        themeName: '留学生活',
      },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.content).toBeUndefined()
    expect(rows[0]?.generation).toBeUndefined()
    expect(summarizeCombinedGeneration(rows).unstarted).toBe(true)
  })

  it('merges only the matching purpose and theme when work starts', () => {
    const word = fixtureWord()
    const scopes = [
      {
        purposeId: 'academic',
        purposeName: '学术阅读',
        themeId: 'theme',
        themeName: '综合语境',
      },
      {
        purposeId: 'academic',
        purposeName: '学术阅读',
        themeId: 'campus',
        themeName: '留学生活',
      },
    ]
    const rows = wordGenerationRows(word, [progress('pending')], false, scopes)
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.themeId === 'campus')?.generation).toBeUndefined()
    expect(rows.find((row) => row.themeId === 'theme')?.generation?.status).toBe('pending')
  })
})

describe('expanded content scope table', () => {
  it('sorts content by generation time across themes and puts ungenerated scopes last', () => {
    const word = fixtureWord()
    word.purposes = [
      content('academic', { revisionNumber: 12 }),
      content('academic', {
        themeId: 'campus',
        revisionNumber: 1,
        revisionCreatedAt: new Date('2026-03-03T08:30:00Z'),
      }),
      content('daily', {
        revisionCreatedAt: new Date('2026-03-01T08:30:00Z'),
      }),
    ]
    const rows = wordGenerationRows(word, [{ ...progress('running'), themeId: 'pending' }], false, [
      { ...progress('pending'), themeId: 'unstarted' },
    ])
    expect(rows.slice(0, 3).map((row) => `${row.purposeId}:${row.themeId}`)).toEqual([
      'academic:campus',
      'academic:theme',
      'daily:theme',
    ])
    expect(
      rows
        .slice(3)
        .map((row) => row.themeId)
        .sort(),
    ).toEqual(['pending', 'unstarted'])
  })

  it('opens the newest content from the word link with its exact scope and revision', () => {
    const input = props(false)
    const word = input.items[0]
    if (!word) throw new Error('Missing fixture word')
    word.purposes = [
      content('academic', { revisionNumber: 12 }),
      content('daily', {
        themeId: 'campus',
        revisionCreatedAt: new Date('2026-03-03T08:30:00Z'),
      }),
    ]
    const html = render(input)
    expect(html).toContain(
      'returnTo=%2Fdashboard%2Fwords&amp;purpose=daily&amp;theme=campus&amp;revision=revision-daily',
    )
  })

  it('keeps a filtered ungenerated word link in its pending scope without a revision', () => {
    const input = props(true)
    input.bulkExportScope = { kind: 'word_filter', archived: 'active', purposeId: 'academic' }
    input.intendedScopesByWord = {
      'word-id': [{ ...progress('pending'), themeId: 'campus' }],
    }
    const html = render(input)
    expect(html).toContain('purpose=academic&amp;theme=campus')
    expect(html).not.toContain('revision=')
  })

  it('links exact content to the full detail and preserves the list return URL', () => {
    const current = content('academic', {
      themeId: 'campus',
      themeName: '留学生活',
      status: 'approved',
    })
    const html = renderToStaticMarkup(
      createElement(WordContentScopeTable, {
        wordId: 'word-id',
        rows: [
          {
            purposeId: current.purposeId,
            purposeName: current.purposeName,
            themeId: current.themeId,
            themeName: current.themeName,
            content: current,
          },
        ],
        rememberList: () => {},
        returnHref: '/dashboard/words?theme=campus&page=3',
        canGenerateTts: false,
        ttsExecution: { mode: 'fake' },
      }),
    )
    expect(html).toContain('查看内容')
    expect(html).toContain('purpose=academic&amp;theme=campus&amp;revision=revision-academic')
    expect(html).toContain('returnTo=%2Fdashboard%2Fwords%3Ftheme%3Dcampus%26page%3D3')
    expect(html).toContain('已批准')
    expect(html).not.toContain('原创内容')
    expect(html).toContain('生成时间')
    expect(html).toContain('dateTime="2026-03-02T08:30:00.000Z"')
    expect(html).toContain('2026-03-02 16:30')
    expect(html).not.toContain('查看词条')
  })

  it('shows pending-only scopes without a fabricated revision or content action', () => {
    const html = renderToStaticMarkup(
      createElement(WordContentScopeTable, {
        wordId: 'word-id',
        rows: [
          {
            purposeId: 'academic',
            purposeName: '学术阅读',
            themeId: 'campus',
            themeName: '留学生活',
          },
        ],
        rememberList: () => {},
        returnHref: '/dashboard/words',
        canGenerateTts: false,
        ttsExecution: { mode: 'fake' },
      }),
    )
    expect(html).toContain('待生成本主题内容')
    expect(html).not.toContain('查看内容')
    expect(html).not.toContain('revision=')
    expect(html).not.toContain('<time')
  })

  it('links open learner reports to the reported revision and question', () => {
    const current = content('academic', {
      openReports: {
        openCount: 3,
        latest: { wordRevisionId: 'revision-old', questionKey: 'q2' },
      },
    })
    const row = {
      purposeId: current.purposeId,
      purposeName: current.purposeName,
      themeId: current.themeId,
      themeName: current.themeName,
    }
    const html = (rowContent: WordPurposeContent) =>
      renderToStaticMarkup(
        createElement(WordContentScopeTable, {
          wordId: 'word-id',
          rows: [{ ...row, content: rowContent }],
          rememberList: () => {},
          returnHref: '/dashboard/words?feedback=open',
          canGenerateTts: false,
          ttsExecution: { mode: 'fake' },
        }),
      )
    const reported = html(current)
    expect(reported).toContain('待处理反馈')
    expect(reported).toContain('3 条')
    expect(reported).toContain(
      'revision=revision-old&amp;tab=questions&amp;question=q2&amp;returnTo=%2Fdashboard%2Fwords%3Ffeedback%3Dopen',
    )
    expect(html(content('academic'))).not.toContain('tab=questions')
  })
})
