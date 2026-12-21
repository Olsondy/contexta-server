import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import WordbookDetailPage from '@/app/dashboard/(protected)/wordbooks/[wordbookId]/page'
import WordbooksPage from '@/app/dashboard/(protected)/wordbooks/page'

const serviceMocks = vi.hoisted(() => {
  const rendered: Record<string, Record<string, unknown>> = {}
  return {
    getWordbookDetail: vi.fn(async (..._args: unknown[]) => ({
      id: 'book-1',
      name: '词本',
      purposeName: '阅读训练',
      themeId: 'theme',
      themeName: '综合语境',
      scenes: ['校园'],
      members: [],
      memberPage: 3,
      memberPageSize: 20,
      memberTotal: 60,
    })),
    searchWordbookMemberCandidates: vi.fn(async (..._args: unknown[]) => ({
      items: [] as unknown[],
      total: 0,
      page: 1,
      pageSize: 20,
      inWordbookCount: 0,
    })),
    listWordbookReleaseHistory: vi.fn(async (..._args: unknown[]) => [] as unknown[]),
    getWordbookPublishOverview: vi.fn(async (..._args: unknown[]) => publishPlanFixture()),
    getWordbookPublishPlan: vi.fn(async (..._args: unknown[]) => publishPlanFixture()),
    listWordbooks: vi.fn(async (..._args: unknown[]) => ({
      items: [] as unknown[],
      total: 0,
      page: 1,
      pageSize: 0,
    })),
    rendered,
    capture: (name: string) => (props: Record<string, unknown>) => {
      rendered[name] = props
      return null
    },
  }
})

function publishPlanFixture() {
  return {
    wordbookId: 'book-1',
    activeRelease: null,
    publishedReleaseCount: 0,
    wordbookBlockers: [],
    entries: [
      entry('w-draft', 'draft', 0),
      entry('w-review', 'in_review', 2),
      entry('w-approved', 'approved', 0, 'add'),
      { ...entry('w-live', 'approved', 0, 'keep'), publishedRevisionNumber: 1 },
      {
        ...entry('w-audio', 'approved', 0, 'update'),
        publishedRevisionNumber: 1,
        audioChanged: true,
      },
    ],
    publishWordIds: [],
    counts: {
      members: 2,
      add: 0,
      update: 0,
      keep: 0,
      remove: 0,
      inReview: 1,
      audioGaps: 1,
      audioBlocked: 0,
    },
    hasChanges: false,
  }
}

function entry(wordId: string, revisionStatus: string, audioGaps: number, change = 'none') {
  return {
    wordId,
    lemma: wordId,
    change,
    blockers: [],
    inWordbook: true,
    revisionStatus,
    latestRevisionId: `${wordId}-revision`,
    latestRevisionNumber: 1,
    publishedRevisionNumber: null,
    audio: audioGaps ? 'missing' : 'ready',
    audioGaps,
    audioSlots: [],
  }
}

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/dashboard/wordbooks',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('@/modules/content/theme-service', () => ({ listContentThemeOptions: async () => [] }))
vi.mock('@/modules/content/generation/wordbook-generation-service', () => ({
  getWordbookGenerationPreview: async () => ({
    unreadyWordIds: ['w-unready', 'w-generating'],
    generatingWordIds: ['w-generating'],
    eligibleCount: 1,
    words: [{ wordId: 'w-unready', lemma: 'unready' }],
  }),
}))
vi.mock('@/modules/auth/service', () => ({
  requireAdminPermission: async () => ({ user: { id: 'operator', role: 'admin' } }),
}))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => ({ APP_ENV: 'local' }) }))
vi.mock('@/app/dashboard/actions/content', () => ({
  addWordbookMembersAction: vi.fn(),
  setWordbookArchivedAction: vi.fn(),
}))
vi.mock('@/modules/content/generation/wordbook-service', () => ({
  listWordbooks: serviceMocks.listWordbooks,
  listWordbookFilterPurposeOptions: async () => [
    { id: 'purpose-1', code: 'purpose-111111111111111111111111', name: '阅读训练' },
  ],
  listWordbookCreatePurposeOptions: async () => [
    { id: 'purpose-1', code: 'purpose-111111111111111111111111', name: '阅读训练' },
  ],
  getWordbookDetail: serviceMocks.getWordbookDetail,
  searchWordbookMemberCandidates: serviceMocks.searchWordbookMemberCandidates,
  hasActiveWordbookMemberAudioWork: async () => false,
}))
vi.mock('@/modules/content/release/wordbook-publishing', () => ({
  getWordbookPublishOverview: serviceMocks.getWordbookPublishOverview,
  getWordbookPublishPlan: serviceMocks.getWordbookPublishPlan,
  listWordbookReleaseHistory: serviceMocks.listWordbookReleaseHistory,
  getWordbookPublishSummaries: async () => new Map(),
}))
vi.mock('@/modules/content/tts/admin-query', () => ({
  listWordPronunciationAudio: async () => ({}),
}))
vi.mock('@/modules/content/tts/governance-service', () => ({
  getActiveTtsExecutionPreview: async () => ({ mode: 'unavailable' }),
}))
vi.mock('@/components/action-buttons', () => ({ AlertConfirmButton: () => null }))
vi.mock('@/components/wordbook-sheet', () => ({ WordbookSheet: () => null }))
vi.mock('@/components/wordbook-cover-card', () => ({
  WordbookCoverCard: ({
    wordbook,
    pricing,
  }: {
    wordbook: { id: string }
    pricing?: { tierId: string | null }
  }) => `[card:${wordbook.id}${pricing ? `:tier=${pricing.tierId ?? 'none'}` : ''}]`,
}))
const storeMocks = vi.hoisted(() => ({
  getWordbookPricingCatalog: vi.fn(async (): Promise<unknown> => null),
}))
vi.mock('@/modules/purchases/store-settings', () => ({
  getWordbookPricingCatalog: storeMocks.getWordbookPricingCatalog,
  getWordbookStoreDetails: async () => ({ item: null, reason: '无 Active Release' }),
}))
vi.mock('@/components/wordbook-cover-image', () => ({ WordbookCoverImage: () => null }))
vi.mock('@/components/wordbook-member-table', () => ({
  WordbookMemberTable: serviceMocks.capture('members'),
}))
vi.mock('@/components/wordbook-publishing', () => ({
  WordbookPublishing: serviceMocks.capture('publishing'),
}))
vi.mock('@/components/wordbook-add-members-dialog', () => ({
  WordbookAddMembersDialog: serviceMocks.capture('add'),
}))
vi.mock('@/components/wordbook-release-history', () => ({
  WordbookReleaseHistory: serviceMocks.capture('history'),
}))

function field(form: string, name: string) {
  return form.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`, 'u'))?.[0]
}

describe('wordbook detail URL state', () => {
  async function render(searchParams: Record<string, string>) {
    for (const name of Object.keys(serviceMocks.rendered)) delete serviceMocks.rendered[name]
    vi.clearAllMocks()
    renderToStaticMarkup(
      await WordbookDetailPage({
        params: Promise.resolve({ wordbookId: 'book-1' }),
        searchParams: Promise.resolve(searchParams),
      }),
    )
    return serviceMocks.rendered
  }

  it('narrows the member list to the chosen status and keeps one table on the page', async () => {
    const rendered = await render({ segment: 'review', q: 'word', page: '3' })
    expect(serviceMocks.getWordbookDetail).toHaveBeenLastCalledWith(
      'book-1',
      { memberQuery: 'word', memberArchived: 'active', memberPage: 3, memberWordIds: ['w-review'] },
      expect.anything(),
    )
    expect(rendered.members).toMatchObject({ segment: 'review', query: 'word' })
    expect(rendered.publishing).toMatchObject({
      historyHref: '/dashboard/wordbooks/book-1?q=word&segment=review&page=3&history=1',
    })
    // Candidates and release history are loaded only when their sheet is opened.
    expect(rendered.add).toBeUndefined()
    expect(rendered.history).toBeUndefined()
    expect(serviceMocks.searchWordbookMemberCandidates).not.toHaveBeenCalled()
    expect(serviceMocks.listWordbookReleaseHistory).not.toHaveBeenCalled()
  })

  it('narrows the member list to words the next release would add or update', async () => {
    const rendered = await render({ segment: 'pending' })
    expect(serviceMocks.getWordbookDetail).toHaveBeenLastCalledWith(
      'book-1',
      expect.objectContaining({ memberWordIds: ['w-approved', 'w-audio'] }),
      expect.anything(),
    )
    expect(rendered.members).toMatchObject({ segment: 'pending' })
  })

  it('lists the words learners can read with their published revision', async () => {
    const detail = await serviceMocks.getWordbookDetail()
    serviceMocks.getWordbookDetail.mockResolvedValueOnce({
      ...detail,
      members: ['w-approved', 'w-live', 'w-audio', 'w-draft'].map((wordId) => ({
        id: wordId,
        wordId,
      })) as never[],
    })
    const rendered = await render({ segment: 'published' })
    expect(serviceMocks.getWordbookDetail).toHaveBeenCalledWith(
      'book-1',
      expect.objectContaining({ memberWordIds: ['w-live', 'w-audio'] }),
      expect.anything(),
    )
    const members = rendered.members as {
      segment: string
      counts: { published: number }
      members: Array<{ wordId: string; publish: unknown }>
    }
    expect(members.segment).toBe('published')
    expect(members.counts.published).toBe(2)
    expect(
      Object.fromEntries(members.members.map((member) => [member.wordId, member.publish])),
    ).toEqual({
      'w-approved': { state: 'pending' },
      'w-live': { state: 'published', revisionNumber: 1 },
      'w-audio': { state: 'published', revisionNumber: 1 },
      'w-draft': null,
    })
  })

  it('filters unready members independently of the release candidates and exposes the overview link', async () => {
    const rendered = await render({ segment: 'unready', q: 'un', page: '2' })
    expect(serviceMocks.getWordbookDetail).toHaveBeenLastCalledWith(
      'book-1',
      {
        memberQuery: 'un',
        memberArchived: 'active',
        memberPage: 2,
        memberWordIds: ['w-unready', 'w-generating'],
      },
      expect.anything(),
    )
    expect(rendered.members).toMatchObject({
      segment: 'unready',
      generationPreview: { eligibleCount: 1 },
      activeWork: true,
    })
    expect(rendered.publishing).toMatchObject({
      unreadyCount: 2,
      unreadyHref: '/dashboard/wordbooks/book-1?segment=unready#wordbook-members',
    })
  })

  it('loads candidates when the add sheet is opened and returns to the same list on close', async () => {
    const rendered = await render({
      add: '1',
      candidate: 'acc',
      candidatePage: '2',
      segment: 'audio',
    })
    expect(serviceMocks.getWordbookDetail).toHaveBeenLastCalledWith(
      'book-1',
      expect.objectContaining({ memberWordIds: ['w-review'] }),
      expect.anything(),
    )
    expect(serviceMocks.searchWordbookMemberCandidates).toHaveBeenCalledWith(
      'book-1',
      { query: 'acc', page: 2 },
      expect.anything(),
    )
    expect(rendered.add).toMatchObject({
      query: 'acc',
      closeHref: '/dashboard/wordbooks/book-1?segment=audio&page=3',
    })
  })

  it('views the wordbook with the cheap overview and never runs the full publish checks', async () => {
    const rendered = await render({ segment: 'review' })
    expect(serviceMocks.getWordbookPublishOverview).toHaveBeenCalledWith(
      'book-1',
      expect.anything(),
    )
    expect(serviceMocks.getWordbookPublishPlan).not.toHaveBeenCalled()
    // Member details travel only with the open publish sheet.
    expect(rendered.publishing?.plan).not.toHaveProperty('entries')
    expect(rendered.publishing).toMatchObject({
      publishPlan: null,
      publishHref: '/dashboard/wordbooks/book-1?segment=review&page=3&publish=1',
      closeHref: '/dashboard/wordbooks/book-1?segment=review&page=3',
    })
  })

  it('runs the full publish checks only for the open publish sheet', async () => {
    const rendered = await render({ publish: '1' })
    expect(serviceMocks.getWordbookPublishPlan).toHaveBeenCalledWith('book-1', expect.anything())
    // The full plan feeds the page too, so the overview is not loaded a second time.
    expect(serviceMocks.getWordbookPublishOverview).not.toHaveBeenCalled()
    expect(rendered.publishing).toMatchObject({
      plan: { publishCount: 0, counts: { inReview: 1 } },
      publishPlan: { publishWordIds: [], counts: { inReview: 1 } },
    })
  })

  it('opens the release history from the URL', async () => {
    const rendered = await render({ history: '1' })
    expect(serviceMocks.listWordbookReleaseHistory).toHaveBeenCalledWith(
      'book-1',
      expect.anything(),
    )
    expect(rendered.history).toMatchObject({ closeHref: '/dashboard/wordbooks/book-1?page=3' })
  })
})

describe('wordbook immediate filters with Enter search', () => {
  it('makes the purpose scope visible and includes it with search and all archived states', async () => {
    const html = renderToStaticMarkup(
      await WordbooksPage({
        searchParams: Promise.resolve({
          purpose: 'purpose-111111111111111111111111',
          archived: 'all',
          q: '词本',
        }),
      }),
    )
    expect(html).not.toContain('应用筛选')
    expect(html).toContain('aria-label="已生效的筛选"')
    expect(html).toContain('阅读训练')
    expect(html).toContain('aria-label="学习用途"')
    expect(field(html, 'purpose')).toContain('value="purpose-111111111111111111111111"')
    expect(field(html, 'archived')).toContain('value="all"')
    expect(field(html, 'q')).toContain('value="词本"')
  })
})

describe('wordbook list grouping', () => {
  function book(id: string, purposeCode: string, purposeName: string, extra: object = {}) {
    return {
      id,
      purposeCode,
      purposeName,
      publishedVersion: null,
      statusCounts: { failed: 0 },
      ...extra,
    }
  }

  it('loads every wordbook at once and groups consecutive purposes in service order', async () => {
    serviceMocks.listWordbooks.mockResolvedValueOnce({
      items: [
        book('ielts-new', 'purpose-ielts', '雅思语境', { publishedVersion: 2 }),
        book('ielts-old', 'purpose-ielts', '雅思语境'),
        book('toefl', 'purpose-toefl', '托福语境', { statusCounts: { failed: 3 } }),
      ],
      total: 3,
      page: 1,
      pageSize: 3,
    })
    const html = renderToStaticMarkup(await WordbooksPage({ searchParams: Promise.resolve({}) }))

    expect(serviceMocks.listWordbooks).toHaveBeenLastCalledWith(
      expect.objectContaining({ all: true }),
      expect.anything(),
    )
    const groups = [...html.matchAll(/data-wordbook-group="([^"]+)"/g)].map((match) => match[1])
    expect(groups).toEqual(['purpose-ielts', 'purpose-toefl'])
    const text = html.replace(/<[^>]*>/g, '')
    expect(text).toContain('雅思语境2 本 · 已发布 1')
    expect(text.indexOf('[card:ielts-new]')).toBeLessThan(text.indexOf('[card:ielts-old]'))
    expect(text).toContain('托福语境1 本 · 已发布 0· 1 本生成失败')
    expect(html).not.toContain('aria-label="上一页"')
  })

  it('passes each unarchived card its tier choice for store writers', async () => {
    storeMocks.getWordbookPricingCatalog.mockResolvedValueOnce({
      revision: 7,
      tiers: [{ id: 'tier-a', name: '单本词本永久解锁·29.9元', priceFen: 2990 }],
      wordbookTiers: { assigned: 'tier-a' },
    })
    serviceMocks.listWordbooks.mockResolvedValueOnce({
      items: [
        book('assigned', 'purpose-ielts', '雅思语境'),
        book('unassigned', 'purpose-ielts', '雅思语境'),
        book('archived', 'purpose-ielts', '雅思语境', { archivedAt: new Date() }),
      ],
      total: 3,
      page: 1,
      pageSize: 3,
    })
    const html = renderToStaticMarkup(await WordbooksPage({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('[card:assigned:tier=tier-a]')
    expect(html).toContain('[card:unassigned:tier=none]')
    expect(html).toContain('[card:archived]')
  })

  it('drops the group headings once one purpose is chosen', async () => {
    serviceMocks.listWordbooks.mockResolvedValueOnce({
      items: [book('ielts', 'purpose-111111111111111111111111', '阅读训练')],
      total: 1,
      page: 1,
      pageSize: 1,
    })
    const html = renderToStaticMarkup(
      await WordbooksPage({
        searchParams: Promise.resolve({ purpose: 'purpose-111111111111111111111111' }),
      }),
    )
    expect(html).toContain('[card:ielts]')
    expect(html).not.toContain('data-wordbook-group')
  })
})
