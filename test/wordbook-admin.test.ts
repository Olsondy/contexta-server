import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWordbookAssociationItems } from '@/components/word-library-table'
import { getWordbookBookThickness, WordbookCoverCard } from '@/components/wordbook-cover-card'
import { WordbookCoverPicker } from '@/components/wordbook-cover-picker'
import { WordbookMemberTable } from '@/components/wordbook-member-table'
import { parseWordbookListSearchParams } from '@/modules/content/generation/wordbook-admin'
import type { WordbookGenerationPreview } from '@/modules/content/generation/wordbook-generation-handoff'
import type {
  WordbookCardDto,
  WordbookMemberDto,
} from '@/modules/content/generation/wordbook-service'
import { getWordbookCoverPreset } from '@/modules/content/wordbook-cover-presets'

vi.mock('@/app/dashboard/actions/wordbook-generation', () => ({
  prepareWordbookGenerationAction: vi.fn(),
}))
const emptyGenerationPreview: WordbookGenerationPreview = {
  unreadyWordIds: [],
  generatingWordIds: [],
  eligibleCount: 0,
  words: [],
}

const actionMocks = vi.hoisted(() => ({
  addWordbookMembers: vi.fn(),
  createWordbook: vi.fn(),
  updateWordbook: vi.fn(),
  revalidatePath: vi.fn(),
  requireAdminPermission: vi.fn(),
  submitWordbookRevisions: vi.fn(),
  setWordbookAccessTier: vi.fn(),
}))

vi.mock('@/modules/wordbook-entitlements/service', () => ({
  createWordbookEntitlementService: () => ({
    setWordbookAccessTier: actionMocks.setWordbookAccessTier,
  }),
}))

vi.mock('@/app/dashboard/actions/content-quality', () => ({
  readContentQualityReportAction: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: actionMocks.revalidatePath }))
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => '/dashboard/wordbooks/wordbook-id',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/modules/auth/service', () => ({
  requireAdminPermission: actionMocks.requireAdminPermission,
}))
vi.mock('@/app/dashboard/actions/tts', () => ({
  createManualTtsJobAction: vi.fn(),
  createBulkTtsJobsAction: vi.fn(),
  replaceTtsAudioAction: vi.fn(),
  replaceWordbookAudioAction: vi.fn(),
}))
vi.mock('@/lib/request-id', () => ({ createRequestId: () => 'req_wordbook_action_test' }))
vi.mock('@/modules/content/learning-priority/service', () => ({}))
vi.mock('@/modules/content/generation/service', () => ({
  enqueueGenerationRun: vi.fn(),
  provisionMockGenerationScheme: vi.fn(),
}))
vi.mock('@/modules/content/generation/wordbook-service', () => ({
  addWordbookMembers: actionMocks.addWordbookMembers,
  createWordbook: actionMocks.createWordbook,
  setWordbookArchived: vi.fn(),
  setWordbookMemberArchived: vi.fn(),
  updateWordbook: actionMocks.updateWordbook,
}))
vi.mock('@/modules/content/release/service', () => ({
  activateWordbookRelease: vi.fn(),
  createWordbookReleaseDraft: vi.fn(),
  discardWordbookReleaseDraft: vi.fn(),
  revokeActiveWordbookRelease: vi.fn(),
  updateWordbookReleaseDraft: vi.fn(),
}))
vi.mock('@/modules/content/theme-service', () => ({
  createContentTheme: vi.fn(),
  appendContentThemeScope: vi.fn(),
  renameContentTheme: vi.fn(),
  setContentThemeArchived: vi.fn(),
}))
vi.mock('@/modules/content/service', () => {
  class ContentServiceError extends Error {
    constructor(
      message: string,
      readonly code: string,
      readonly fieldErrors?: Record<string, string[]>,
    ) {
      super(message)
    }
  }
  return {
    ContentServiceError,
    approveWordRevision: vi.fn(),
    createContentSource: vi.fn(),
    createNextWordRevision: vi.fn(),
    createWord: vi.fn(),
    getWordDetail: vi.fn(),
    recordGenerationWarningDisposition: vi.fn(),
    returnWordRevision: vi.fn(),
    setContentSourceArchived: vi.fn(),
    setWordArchived: vi.fn(),
    submitWordbookRevisions: actionMocks.submitWordbookRevisions,
    submitWordRevision: vi.fn(),
    updateContentSource: vi.fn(),
    updateWord: vi.fn(),
  }
})

const wordbookCardFixture: WordbookCardDto = {
  id: 'wordbook-id',
  code: 'toefl-core',
  name: 'TOEFL 核心词本',
  titleEn: 'TOEFL Core Words',
  coverPresetKey: 'arch-book',
  cover: getWordbookCoverPreset('arch-book'),
  description: '计划词条',
  purposeCode: 'purpose-f63e4eb21b5509133c38c93b',
  purposeName: '托福',
  themeId: 'theme',
  themeName: '综合语境',
  scenes: ['校园'],
  accessTier: 'free',
  archivedAt: null,
  createdAt: new Date('2026-08-23T00:00:00.000Z'),
  updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  memberCount: 1000,
  publishedVersion: null,
  archiveBlock: null,
  lastRunAt: null,
  statusCounts: {
    notStarted: 10,
    running: 0,
    failed: 0,
    draft: 30,
    inReview: 60,
    approved: 900,
  },
}

const publishSummaryFixture = { publishedMembers: 120, pending: 3 }

const wordbookMemberFixture: WordbookMemberDto = {
  id: 'membership-id',
  wordId: 'word-id',
  lemma: 'context',
  position: 1,
  archivedAt: null,
  latestRevision: {
    id: '11111111-1111-4111-8111-111111111111',
    revisionNumber: 2,
    status: 'draft',
    hasGeneratedContent: true,
  },
  reviewBlockReason: null,
  createdAt: new Date('2026-09-09T00:00:00.000Z'),
  updatedAt: new Date('2026-09-09T00:00:00.000Z'),
}

describe('wordbook admin URL and presentation', () => {
  it('keeps the saved cover as the initial form value without opening the library', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookCoverPicker, {
        defaultValue: 'lamp-mug',
        pending: false,
      }),
    )
    expect(html).toContain('name="coverPresetKey" value="lamp-mug"')
    expect(html).toContain('name="expectedCoverPresetKey" value="lamp-mug"')
    expect(html).toContain('夜灯书桌')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('type="radio"')
  })
  it('keeps directory metadata out of wordbook membership eligibility', () => {
    expect(
      buildWordbookAssociationItems([
        {
          id: 'toefl-wordbook',
          name: '目录 A',
          themeId: 'theme',
          purposeCode: 'purpose-a',
          purposeName: '托福',
        },
        {
          id: 'ielts-wordbook',
          name: '目录 B',
          themeId: 'theme',
          purposeCode: 'purpose-b',
          purposeName: '雅思',
        },
      ]),
    ).toEqual([
      { value: 'toefl-wordbook', label: '目录 A · 托福' },
      { value: 'ielts-wordbook', label: '目录 B · 雅思' },
    ])
  })

  it('normalizes URL-owned filters', () => {
    expect(
      parseWordbookListSearchParams({
        q: 'core',
        purpose: 'purpose-f63e4eb21b5509133c38c93b',
        archived: 'all',
      }),
    ).toEqual({
      query: 'core',
      purpose: 'purpose-f63e4eb21b5509133c38c93b',
      archived: 'all',
      access: undefined,
    })
    expect(
      parseWordbookListSearchParams({
        q: ['ignored'],
        purpose: 'toefl',
        archived: 'bad',
      }),
    ).toEqual({ query: '', purpose: undefined, archived: 'active', access: undefined })
    expect(parseWordbookListSearchParams({ access: 'paid' }).access).toBe('paid')
    expect(parseWordbookListSearchParams({ access: 'gold' }).access).toBeUndefined()
    expect(parseWordbookListSearchParams({ from: '2026-12-01', to: '2026-02-31' })).toMatchObject({
      from: '2026-12-01',
      to: undefined,
    })
  })

  it('renders the book card with its cover and real counts', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: publishSummaryFixture,
        wordbook: wordbookCardFixture,
      }),
    )
    expect(html).toContain('data-wordbook-cover="true"')
    expect(html).toContain('data-slot="wordbook-card"')
    expect(html).toContain('/wordbook-covers/arch-book-card.webp')
    expect(html).toContain('--wordbook-book-thickness:9px')
    expect(html).not.toContain('data-archived')
    expect(html).toContain('data-wordbook-summary="true"')
    expect(html).toContain('data-wordbook-metric="members"')
    expect(html).not.toContain('data-wordbook-metric="tracks"')
    expect(html).toContain('lang="en"')
    expect(html).toContain('TOEFL Core Words')
    expect(html).not.toContain('内容方案在独立运营页面中管理')
    expect(html).toContain('href="/dashboard/wordbooks/wordbook-id"')
    const summary = html.match(/<p data-wordbook-summary="true"[^>]*>(.*?)<\/p>/)?.[1]
    expect(summary?.replace(/<[^>]*>/g, '')).toBe('已发布 120 / 1,000 个词条')
    expect(html).toContain('data-tone="accent"')
    expect(html).toContain('aria-valuetext="120 / 1000 个词条已发布"')
    expect(html).toContain('3 待发布')
    expect(html).toContain('60 待审核')
    expect(html).not.toContain('待准备')
    expect(html).not.toContain('已审核')
    expect(html).not.toContain('生成中')
    expect(html).not.toContain('生成失败')
    expect(html).not.toContain('打开词本')
    expect(html).toContain('group-hover/card-link:shadow-md')
    expect(html).toContain('group-hover/card-link:text-accent')
    expect(html).not.toContain('更新于')
    expect(html).not.toContain('主轨道')
    expect(html).not.toContain('管理词条')
    expect(html).not.toContain('已发布 v')
    expect(html).not.toContain('Prompt')
    expect(html).not.toContain('错误栈')
  })

  it('shows an inline edit action when the operator can update wordbooks', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: publishSummaryFixture,
        wordbook: wordbookCardFixture,
        canEdit: true,
      }),
    )

    expect(html).toContain('aria-label="编辑TOEFL 核心词本"')
    expect(html).toContain('>编辑</button>')
    expect(html).toContain('href="/dashboard/wordbooks/wordbook-id"')
  })

  it('shows real generation counts in the same status row and colors only failures', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: publishSummaryFixture,
        wordbook: {
          ...wordbookCardFixture,
          statusCounts: { ...wordbookCardFixture.statusCounts, running: 18, failed: 4 },
        },
      }),
    )
    const row = html.match(/<div data-wordbook-readiness="attention"[^>]*>(.*?)<\/div>/)?.[1]
    expect(row).toContain('3 待发布')
    expect(row).toContain('60 待审核')
    expect(row).toContain('<span class="whitespace-nowrap">18 生成中</span>')
    expect(row).toContain('<span class="whitespace-nowrap text-destructive">4 生成失败</span>')
    expect(row?.match(/text-destructive/g)).toHaveLength(1)
    expect(html).toContain('aria-valuetext="120 / 1000 个词条已发布"')
  })

  it('omits redundant readiness copy for completed and empty wordbooks', () => {
    const completedHtml = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: { publishedMembers: 1000, pending: 0 },
        wordbook: {
          ...wordbookCardFixture,
          statusCounts: {
            notStarted: 0,
            running: 0,
            failed: 0,
            draft: 0,
            inReview: 0,
            approved: 1000,
          },
        },
      }),
    )
    const emptyHtml = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: { publishedMembers: 0, pending: 0 },
        wordbook: {
          ...wordbookCardFixture,
          memberCount: 0,
          statusCounts: {
            notStarted: 0,
            running: 0,
            failed: 0,
            draft: 0,
            inReview: 0,
            approved: 0,
          },
        },
      }),
    )

    expect(completedHtml.replace(/<[^>]*>/g, '')).toContain('已发布 1,000 / 1,000 个词条')
    expect(completedHtml).not.toContain('data-wordbook-readiness')
    expect(completedHtml).not.toContain('全部内容已审核')
    expect(emptyHtml).toContain('等待添加词条')
    expect(emptyHtml).not.toContain('0 / 0 已审核')
    expect(emptyHtml).not.toContain('data-wordbook-readiness')
    expect(emptyHtml).not.toContain('尚未添加词条')
    expect(emptyHtml).not.toContain('data-slot="progress"')
    expect(emptyHtml).toContain('--wordbook-book-thickness:1px')
  })

  it('marks archived wordbooks and scales book thickness on a bounded log scale', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookCoverCard, {
        publishSummary: publishSummaryFixture,
        wordbook: { ...wordbookCardFixture, titleEn: null, archivedAt: new Date() },
      }),
    )
    expect(html).toContain('data-archived=""')
    expect(html).toContain('已归档')
    expect([0, 1, 40, 80, 240, 100_000].map(getWordbookBookThickness)).toEqual([1, 3, 4, 5, 7, 9])
  })

  it('renders one member toolbar with status segments, search and the add entry', () => {
    const html = renderToStaticMarkup(
      createElement(WordbookMemberTable, {
        wordbookId: '22222222-2222-4222-8222-222222222222',
        purposeId: 'purpose-1',
        themeId: 'theme-1',
        wordbookArchived: false,
        members: [
          {
            ...wordbookMemberFixture,
            audio: 'missing',
            audioGaps: 2,
            audioGapAccents: ['american'],
            audioSlots: [{ slotKey: 'word.pronunciation.us', accent: 'american' }],
            publish: { state: 'published', revisionNumber: 1 },
          },
        ],
        memberPage: 2,
        memberPageSize: 50,
        memberTotal: 51,
        segment: 'audio',
        query: 'con',
        counts: { members: 51, inReview: 6, add: 3, update: 4, published: 9, audioGaps: 12 },
        canSubmitReview: true,
        canApprove: false,
        canManageMembers: true,
        ttsExecution: { mode: 'fake' },
        activeWork: false,
        generationPreview: emptyGenerationPreview,
      }),
    )

    expect(html).toContain('全部 51')
    expect(html).toContain('待审核 6')
    expect(html).toContain('待发布 7')
    expect(html).toContain('已发布 9')
    // The latest revision sits on the word and the published one in the publish column.
    expect(html).toContain('aria-label="v2"')
    expect(html).toContain('v1 已发布')
    expect(html).toContain('音频不齐 12')
    expect(html).toContain('href="?q=con&amp;segment=review"')
    expect(html).toContain('href="?q=con&amp;segment=audio&amp;add=1"')
    expect(html).toContain('缺 2 段')
    // A word opens this wordbook's own content line, not whichever theme changed last.
    expect(html).toContain(
      'href="/dashboard/words/word-id?purpose=purpose-1&amp;theme=theme-1&amp;revision=11111111-1111-4111-8111-111111111111"',
    )
    // ADR 0113: the member table shows no content source column.
    expect(html).not.toContain('内容来源')
    expect(html).toContain('补全音频')
    expect(html).toContain('选择当前页全部可操作词条')
    expect(html).toContain('第 2 / 2 页 · 共 51 个词条 · 每页 50 个词条')
    expect(html).toContain('?q=con&amp;segment=audio&amp;page=1#wordbook-members')
    // Bulk actions join the fixed toolbar only after a selection; refresh is always there.
    expect(html).toContain('>刷新<')
    expect(html).not.toContain('提交审核')
    expect(html).not.toContain('成员状态')
    expect(html).not.toContain('恢复')
    expect(html).not.toContain('上移')
  })

  it('separates an empty wordbook from a filter without matches in the member empty state', () => {
    const render = (segment: 'all' | 'review', members: number, wordbookArchived = false) =>
      renderToStaticMarkup(
        createElement(WordbookMemberTable, {
          wordbookId: '22222222-2222-4222-8222-222222222222',
          purposeId: 'purpose-1',
          themeId: 'theme-1',
          wordbookArchived,
          members: [],
          memberPage: 1,
          memberPageSize: 50,
          memberTotal: 0,
          segment,
          query: '',
          counts: { members, inReview: 0, add: 0, update: 0, published: 0, audioGaps: 0 },
          canSubmitReview: true,
          canApprove: false,
          canManageMembers: true,
          ttsExecution: { mode: 'fake' },
          activeWork: false,
          generationPreview: emptyGenerationPreview,
        }),
      )
    const empty = render('all', 0)
    expect(empty).toContain('词本中还没有词条')
    expect(empty).toContain('点击“添加词条”搜索并加入词条。')
    expect(empty).toContain('href="?add=1"')
    expect(empty).not.toContain('待审核')
    const archived = render('all', 0, true)
    expect(archived).toContain('词本已归档，恢复后才能添加词条。')
    expect(archived).not.toContain('href="?add=1"')
    const filtered = render('review', 12)
    expect(filtered).toContain('没有符合条件的词条')
    expect(filtered).toContain('换一个状态或搜索词后重试。')
  })

  it.each([
    { pending: false, archived: false, canManage: true, selectable: true, label: '未生成' },
    { pending: true, archived: false, canManage: true, selectable: false, label: '生成中' },
    { pending: false, archived: true, canManage: true, selectable: false, label: '未生成' },
    { pending: false, archived: false, canManage: false, selectable: false, label: '未生成' },
  ])(
    'exposes unready generation with state $label (pending=$pending, archived=$archived, write=$canManage)',
    ({ pending, archived, canManage, selectable, label }) => {
      const html = renderToStaticMarkup(
        createElement(WordbookMemberTable, {
          wordbookId: 'book',
          purposeId: 'purpose',
          themeId: 'theme',
          wordbookArchived: archived,
          members: [
            {
              ...wordbookMemberFixture,
              latestRevision: null,
              reviewBlockReason: 'no_revision',
              generationPending: pending,
              audio: 'not_required',
              audioGaps: 0,
              audioGapAccents: [],
              audioSlots: [],
              publish: null,
            },
          ],
          memberPage: 1,
          memberPageSize: 50,
          memberTotal: 1,
          segment: 'unready',
          query: '',
          counts: { members: 1, inReview: 0, add: 0, update: 0, published: 0, audioGaps: 0 },
          canSubmitReview: false,
          canApprove: false,
          canManageMembers: canManage,
          ttsExecution: { mode: 'unavailable' },
          activeWork: pending,
          generationPreview: {
            unreadyWordIds: ['word-id'],
            generatingWordIds: pending ? ['word-id'] : [],
            eligibleCount: selectable ? 1 : 0,
            words: selectable ? [{ wordId: 'word-id', lemma: 'context' }] : [],
          },
        }),
      )
      expect(html).toContain('未生成 1')
      expect(html).toContain(label)
      const checkbox = html.match(/<[^>]*aria-label="选择 context"[^>]*>/u)?.[0]
      if (selectable) {
        expect(checkbox).toBeDefined()
        expect(checkbox).not.toMatch(/aria-disabled="true"|data-disabled=""| disabled(?:=|>)/u)
      } else if (canManage && !archived) {
        expect(checkbox).toMatch(/aria-disabled="true"|data-disabled=""| disabled(?:=|>)/u)
      }
      expect((html.match(/>生成内容</gu) ?? []).length).toBe(canManage ? 1 : 0)
      // A disabled generation action explains itself; no status line pushes the table down.
      expect(html).not.toContain('没有可发起生成的未生成词条。')
      expect(html).not.toContain('词本已归档，恢复后才能生成内容。')
    },
  )
})

describe('wordbook Server Actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    actionMocks.requireAdminPermission.mockResolvedValue({
      user: { id: 'admin-user', name: 'Editor', role: 'editor' },
    })
    actionMocks.createWordbook.mockResolvedValue({ wordbookId: 'wordbook-id' })
    actionMocks.addWordbookMembers.mockResolvedValue({
      createdMembershipIds: ['membership-id'],
      restoredMembershipIds: [],
      reusedMembershipIds: [],
    })
    actionMocks.submitWordbookRevisions.mockResolvedValue({
      submittedCount: 2,
      wordIds: ['word-a', 'word-b'],
    })
  })

  it('authenticates, maps FormData to the domain service and revalidates the index', async () => {
    const { createWordbookAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.set('themeId', 'theme-id')
    formData.set('name', 'TOEFL 核心词本')
    formData.set('titleEn', 'TOEFL Core Words')
    formData.set('purposeId', '0b8f4f8e-2f6b-4c64-9a53-6b8a8a6b0e11')
    formData.set('description', '计划成员')

    await expect(createWordbookAction({}, formData)).resolves.toEqual({ success: '词本已创建' })
    expect(actionMocks.requireAdminPermission).toHaveBeenCalledWith({ content: ['create'] })
    expect(actionMocks.createWordbook).toHaveBeenCalledWith(
      {
        themeId: 'theme-id',
        name: 'TOEFL 核心词本',
        titleEn: 'TOEFL Core Words',
        purposeId: '0b8f4f8e-2f6b-4c64-9a53-6b8a8a6b0e11',
        description: '计划成员',
      },
      expect.objectContaining({
        adminUserId: 'admin-user',
        role: 'editor',
        requestId: 'req_wordbook_action_test',
      }),
    )
    expect(actionMocks.revalidatePath).toHaveBeenCalledWith('/dashboard/wordbooks')
  })

  it('passes an explicitly confirmed new purpose name instead of a purpose id', async () => {
    const { createWordbookAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.set('themeId', 'theme-id')
    formData.set('name', '日常英语词本')
    formData.set('titleEn', 'Everyday English')
    formData.set('purposeId', 'new')
    formData.set('newPurposeName', '日常英语')

    await createWordbookAction({}, formData)
    expect(actionMocks.createWordbook).toHaveBeenLastCalledWith(
      {
        themeId: 'theme-id',
        name: '日常英语词本',
        titleEn: 'Everyday English',
        description: '',
        newPurposeName: '日常英语',
      },
      expect.anything(),
    )
  })

  it('returns stable domain field errors to the CRUD form', async () => {
    const { ContentServiceError } = await import('@/modules/content/service')
    actionMocks.createWordbook.mockRejectedValueOnce(
      new ContentServiceError('请检查表单输入', 'VALIDATION_FAILED', {
        name: ['请输入词本名称'],
      }),
    )
    const { createWordbookAction } = await import('@/app/dashboard/actions/content')
    const result = await createWordbookAction({}, new FormData())
    expect(result).toEqual({
      error: '请检查表单输入',
      fieldErrors: { name: ['请输入词本名称'] },
    })
  })

  it('passes the selected and expected cover to the service and refreshes both surfaces', async () => {
    const { updateWordbookAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.set('name', '词本')
    formData.set('titleEn', 'Wordbook')
    formData.set('coverPresetKey', 'lamp-mug')
    formData.set('expectedCoverPresetKey', 'arch-book')
    await expect(updateWordbookAction('wordbook-id', {}, formData)).resolves.toEqual({
      success: '词本信息已更新',
    })
    expect(actionMocks.updateWordbook).toHaveBeenCalledWith(
      'wordbook-id',
      {
        name: '词本',
        titleEn: 'Wordbook',
        description: '',
        coverPresetKey: 'lamp-mug',
        expectedCoverPresetKey: 'arch-book',
      },
      expect.objectContaining({ role: 'editor' }),
      undefined,
    )
    expect(actionMocks.revalidatePath.mock.calls).toEqual([
      ['/dashboard/wordbooks'],
      ['/dashboard/wordbooks/wordbook-id'],
    ])
    expect(actionMocks.setWordbookAccessTier).not.toHaveBeenCalled()
  })

  it('submits access and pricing together to the transactional wordbook service', async () => {
    const { updateWordbookAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.set('name', '词本')
    formData.set('accessTier', 'paid')
    formData.set('tierId', 'chosen-tier')
    formData.set('storeRevision', '7')
    await expect(updateWordbookAction('wordbook-id', {}, formData)).resolves.toEqual({
      success: '词本信息已更新',
    })
    expect(actionMocks.updateWordbook).toHaveBeenCalledWith(
      'wordbook-id',
      expect.any(Object),
      expect.objectContaining({ role: 'editor' }),
      { tier: 'paid', pricing: { tierId: 'chosen-tier', revision: 7 } },
    )
  })

  it('returns a pricing conflict without refreshing the unchanged detail', async () => {
    const { SystemParameterError } = await import('@/modules/system-parameters/service')
    actionMocks.updateWordbook.mockRejectedValueOnce(
      new SystemParameterError('商品配置已更新，请重新打开编辑'),
    )
    const { updateWordbookAction } = await import('@/app/dashboard/actions/content')
    expect(await updateWordbookAction('wordbook-id', {}, new FormData())).toEqual({
      error: '商品配置已更新，请重新打开编辑',
    })
    expect(actionMocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('adds the selected global words to one target wordbook', async () => {
    const { addSelectedWordsToWordbookAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.set('wordbookId', 'wordbook-id')
    formData.append('wordIds', 'word-a')
    formData.append('wordIds', 'word-b')

    await expect(addSelectedWordsToWordbookAction({}, formData)).resolves.toEqual({
      success: '已将 1 个词条加入词本',
    })
    expect(actionMocks.addWordbookMembers).toHaveBeenCalledWith(
      'wordbook-id',
      { wordIds: ['word-a', 'word-b'] },
      expect.objectContaining({ adminUserId: 'admin-user', role: 'editor' }),
    )
    expect(actionMocks.revalidatePath).toHaveBeenCalledWith('/dashboard/words')
    expect(actionMocks.revalidatePath).toHaveBeenCalledWith('/dashboard/wordbooks/wordbook-id')
  })

  it('submits selected wordbook revisions and revalidates every affected review view', async () => {
    const { submitWordbookRevisionsAction } = await import('@/app/dashboard/actions/content')
    const formData = new FormData()
    formData.append('revisionIds', '11111111-1111-4111-8111-111111111111')
    formData.append('revisionIds', '22222222-2222-4222-8222-222222222222')

    await expect(
      submitWordbookRevisionsAction('33333333-3333-4333-8333-333333333333', {}, formData),
    ).resolves.toEqual({ success: '已提交 2 个内容版本审核' })
    expect(actionMocks.requireAdminPermission).toHaveBeenCalledWith({
      content: ['submit_review'],
    })
    expect(actionMocks.submitWordbookRevisions).toHaveBeenCalledWith(
      {
        wordbookId: '33333333-3333-4333-8333-333333333333',
        revisionIds: [
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
        ],
      },
      expect.objectContaining({ adminUserId: 'admin-user', role: 'editor' }),
    )
    expect(actionMocks.revalidatePath.mock.calls).toEqual(
      expect.arrayContaining([
        ['/dashboard/words'],
        ['/dashboard/review'],
        ['/dashboard/wordbooks'],
        ['/dashboard/wordbooks/33333333-3333-4333-8333-333333333333'],
      ]),
    )
  })
})
