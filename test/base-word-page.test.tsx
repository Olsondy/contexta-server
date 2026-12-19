import { Children, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import WordRegistryPage from '@/app/dashboard/(protected)/word-library/page'
import { BaseWordTable } from '@/components/base-word-table'
import { WordDetailActions } from '@/components/word-detail-actions'
import { formatDateTime } from '@/lib/format'
import type { LearningPriorityLevel } from '@/modules/content/learning-priority/domain'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  scopeOptions: vi.fn(),
  scopes: vi.fn(),
  detail: vi.fn(),
  fill: vi.fn(),
  pronunciation: vi.fn(),
  authorize: vi.fn(),
  readOnly: false,
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.authorize }))
vi.mock('@/modules/auth/roles', async (original) => {
  const actual = await original<typeof import('@/modules/auth/roles')>()
  return {
    ...actual,
    hasAdminPermission: (...args: Parameters<typeof actual.hasAdminPermission>) =>
      mocks.readOnly ? false : actual.hasAdminPermission(...args),
  }
})
vi.mock('@/modules/content/service', () => ({ listBaseWords: mocks.list }))
vi.mock('@/modules/content/learning-priority/service', () => ({
  listPriorityScopeOptions: mocks.scopeOptions,
  loadWordPriorityScopes: mocks.scopes,
  getWordPriorityDetail: mocks.detail,
  previewSuggestionFill: mocks.fill,
}))
vi.mock('@/modules/content/tts/admin-query', () => ({
  listWordPronunciationAudio: mocks.pronunciation,
}))
vi.mock('@/app/dashboard/actions/content', () => ({
  createWordAction: vi.fn(),
  createManualWordRevisionAction: vi.fn(),
  updateWordAction: vi.fn(),
  setWordArchivedAction: vi.fn(),
  archiveWordsAction: vi.fn(),
  setWordLearningPriorityAction: vi.fn(),
  setWordsLearningPriorityAction: vi.fn(),
  adoptLearningPrioritySuggestionsAction: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/word-library',
  useSearchParams: () => new URLSearchParams(),
}))

const active = {
  id: 'base-word-active',
  lemma: 'ubiquitous',
  registrationMethod: 'manual',
  archivedAt: null,
  createdByName: 'Operator',
  createdAt: new Date('2026-11-14T00:00:00.000Z'),
}
const archived = {
  ...active,
  id: 'base-word-archived',
  lemma: 'serendipity',
  registrationMethod: 'agent',
  archivedAt: new Date('2026-11-14T01:00:00.000Z'),
}
async function render(params: Record<string, string | string[]> = {}) {
  return renderToStaticMarkup(await WordRegistryPage({ searchParams: Promise.resolve(params) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readOnly = false
  mocks.authorize.mockResolvedValue({ user: { id: 'operator', role: 'editor' } })
  mocks.list.mockResolvedValue({ items: [active, archived], total: 42, page: 2, pageSize: 20 })
  mocks.scopeOptions.mockResolvedValue([])
  mocks.scopes.mockResolvedValue(new Map())
  mocks.detail.mockResolvedValue(null)
  mocks.pronunciation.mockResolvedValue({
    'base-word-active': [
      {
        slotKey: 'word.pronunciation.us',
        label: '单词美音',
        playbackPath: '/dashboard/audio-assets/asset-us/playback',
      },
      {
        slotKey: 'word.pronunciation.uk',
        label: '单词英音',
        playbackPath: '/dashboard/audio-assets/asset-uk/playback',
      },
    ],
  })
  mocks.fill.mockResolvedValue({
    pairCount: 0,
    wordCount: 0,
    byLevel: { high: 0, medium: 0, low: 0 },
    noSuggestionCount: 0,
  })
})

describe('base Word registry page', () => {
  it('preserves manual entry and audit in detail after removing base maintenance', () => {
    const html = renderToStaticMarkup(
      <WordDetailActions
        wordId="existing-word"
        canReadAudit
        importOptions={{ purposes: [], themes: [] }}
      />,
    )
    expect(html).toContain('人工录入')
    expect(html).toContain('审计记录')
    expect(html).toContain('id=existing-word')
    expect(html).not.toContain('编辑词条')
    expect(html).not.toContain('归档词条')
    expect(html).not.toContain('恢复词条')
    expect(html).not.toContain('word-library')
  })
  it('reads only base Word data with authorized URL filters and preserves filters in paging', async () => {
    const html = await render({ q: ' Ubi ', archived: 'all', page: '2' })
    expect(mocks.authorize).toHaveBeenCalledWith({ content: ['read'] })
    expect(mocks.list).toHaveBeenCalledWith(
      {
        query: 'Ubi',
        archived: 'all',
        page: 2,
        priorityRange: { purposeId: null, themeId: null },
        priority: 'all',
      },
      { adminUserId: 'operator', role: 'editor' },
    )
    expect(html).toContain('q=Ubi&amp;archived=all&amp;page=3')
    expect(html).toContain('placeholder="搜索单词，多个用逗号分隔"')
    expect(html).toContain('Operator')
    expect(html).toContain(formatDateTime(active.createdAt))
  })

  it('renders registration provenance, plain Word names, and direct state-appropriate actions', async () => {
    const html = await render({ archived: 'all' })
    const table = html.match(/<table\b[\s\S]*?<\/table>/)?.[0] ?? ''
    const headers = [...table.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map((match) => match[1])
    expect(headers.slice(1)).toEqual([
      '单词',
      '发音',
      '学习优先级',
      '登记方式',
      '登记人',
      '登记时间',
      '操作',
    ])
    expect(headers).toHaveLength(8)
    expect(table).toContain('Agent 生成')
    expect(table).toContain('手工录入')
    expect(table).toContain('>ubiquitous</span>')
    expect(table).not.toContain('<a ')
    expect(table).not.toContain('/dashboard/words')
    expect(table).not.toContain('查看内容')
    const rows = [...table.matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((match) => match[0])
    expect(mocks.pronunciation).toHaveBeenCalledWith(['base-word-active', 'base-word-archived'], {
      adminUserId: 'operator',
      role: 'editor',
    })
    expect(rows[1]).toContain('src="/dashboard/audio-assets/asset-us/playback"')
    expect(rows[1]).toContain('aria-label="播放 ubiquitous 的单词美音"')
    expect(rows[1]).toContain('aria-label="播放 ubiquitous 的单词英音"')
    expect(rows[2]).not.toContain('<audio')
    expect(rows[1]).toContain('编辑')
    expect(rows[1]).toContain('归档')
    expect(rows[1]).not.toContain('恢复')
    expect(rows[2]).toContain('恢复')
    expect(rows[2]).not.toContain('编辑')
    expect(rows[1]).toContain('aria-label="选择 ubiquitous"')
    const archivedCheckbox = rows[2]?.match(
      /<[^>]*aria-label="选择 serendipity（已归档）"[^>]*>/u,
    )?.[0]
    expect(archivedCheckbox).toContain('aria-disabled="true"')
    expect(table).toContain('aria-label="选择本页全部未归档词条"')
    expect(html).not.toContain('aria-label="批量操作"')
    expect(html).not.toContain('归档所选词条')
    expect(table).not.toContain('更多')
  })

  it('allows read-only browsing without mutation controls', async () => {
    mocks.readOnly = true
    const html = await render()
    expect(html).toContain('ubiquitous')
    expect(html).toContain('归档状态')
    expect(html).not.toContain('新建词条')
    expect(html).not.toContain('>编辑<')
    expect(html).not.toContain('>归档<')
    expect(html).not.toContain('>恢复<')
    expect(html).toContain('只读')
    expect(html).not.toContain('role="checkbox"')
    expect(html).not.toContain('归档所选词条')
  })

  it('resets the table selection boundary after paging, filtering or archive changes', async () => {
    async function tableKey(params: Record<string, string> = {}) {
      const tree = await WordRegistryPage({ searchParams: Promise.resolve(params) })
      const table = Children.toArray(tree.props.children).find(
        (child) => isValidElement(child) && child.type === BaseWordTable,
      )
      if (!isValidElement(table)) throw new Error('Missing base Word table')
      return table.key
    }
    const initial = await tableKey()
    expect(await tableKey()).toBe(initial)
    expect(await tableKey({ q: 'another' })).not.toBe(initial)
    expect(await tableKey({ archived: 'all' })).not.toBe(initial)
    mocks.list.mockResolvedValue({ items: [active, archived], total: 42, page: 3, pageSize: 20 })
    expect(await tableKey({ page: '3' })).not.toBe(initial)
    mocks.list.mockResolvedValue({
      items: [{ ...active, archivedAt: new Date() }, archived],
      total: 42,
      page: 2,
      pageSize: 20,
    })
    expect(await tableKey()).not.toBe(initial)
  })

  it('defaults invalid filters/page to the active first page', async () => {
    await render({ archived: 'invalid', page: ['2', '3'], q: ['ignored'] })
    expect(mocks.list).toHaveBeenCalledWith(
      {
        query: '',
        archived: 'active',
        page: 1,
        priorityRange: { purposeId: null, themeId: null },
        priority: 'all',
      },
      expect.anything(),
    )
  })

  it('distinguishes no matches from an empty page without hiding pagination', async () => {
    mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    expect(await render({ q: 'missing' })).toContain('没有符合条件的词条')
    mocks.list.mockResolvedValue({ items: [], total: 42, page: 8, pageSize: 20 })
    const html = await render({ page: '8' })
    expect(html).toContain('当前页没有词条')
    expect(html).toContain('第 1 页')
  })
})

describe('word registry learning priority (ADR 0096)', () => {
  const scopeOptions = [
    {
      purposeId: '11111111-1111-4111-8111-111111111111',
      purposeName: '雅思语境',
      themes: [
        {
          themeId: '22222222-2222-4222-8222-222222222222',
          themeName: '综合语境',
          wordbookNames: ['雅思词汇·综合语境'],
        },
        {
          themeId: '33333333-3333-4333-8333-333333333333',
          themeName: '留学生活',
          wordbookNames: ['雅思词汇·留学生活'],
        },
      ],
    },
  ]
  const scope = (themeId: string, themeName: string, level: LearningPriorityLevel | null) => ({
    purposeId: scopeOptions[0]?.purposeId,
    purposeName: '雅思语境',
    themeId,
    themeName,
    wordbookNames: [themeName],
    level,
    reasonZh: level ? '理由' : null,
    updatedByName: level ? 'Operator' : null,
    updatedAt: level ? new Date('2026-11-16T00:00:00Z') : null,
  })

  it('summarises several themes and links each row to the cross-scope sheet', async () => {
    mocks.scopeOptions.mockResolvedValue(scopeOptions)
    mocks.scopes.mockResolvedValue(
      new Map([
        [
          active.id,
          [
            scope('22222222-2222-4222-8222-222222222222', '综合语境', 'high'),
            scope('33333333-3333-4333-8333-333333333333', '留学生活', null),
          ],
        ],
      ]),
    )
    const html = await render({ purpose: scopeOptions[0]?.purposeId ?? '', priority: 'unset' })
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        priorityRange: { purposeId: scopeOptions[0]?.purposeId, themeId: null },
        // `unset` is a single-scope filter, so it falls back to all across several themes.
        priority: 'all',
      }),
      expect.anything(),
    )
    expect(html).toContain('aria-label="ubiquitous：2 个主题中已设置 1 个，查看全部"')
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('高 1 未设置 1')
    expect(html).not.toContain('已设置 1 / 2')
    expect(html).toContain(`priorityWord=${active.id}`)
    expect(html).toContain('未加入词本')
  })

  it.each([
    { levels: ['high'], text: '高', badges: 0 },
    { levels: ['low'], text: '低 与建议不同', badges: 0 },
    { levels: [null], text: '未设置', badges: 1 },
    { levels: [null, null, null], text: '未设置 3', badges: 1 },
    {
      levels: ['low', null, 'high', 'medium', 'high'],
      text: '高 2 中 1 低 1 未设置 1 2 处与建议不同',
      badges: 4,
    },
  ])('summarises $levels without duplicate counts or a completion meter', async (scenario) => {
    mocks.list.mockResolvedValue({
      items: [{ ...active, lemma: 'absorb' }],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    mocks.scopes.mockResolvedValue(
      new Map([
        [
          active.id,
          scenario.levels.map((level, index) =>
            scope(`theme-${index}`, `主题 ${index}`, level as LearningPriorityLevel | null),
          ),
        ],
      ]),
    )
    const html = await render()
    const link = html.match(/<a\b[^>]*aria-label="absorb：[^"]*"[^>]*>[\s\S]*?<\/a>/)?.[0]
    expect(link).toBeDefined()
    if (!link) throw new Error('Missing priority Sheet link')
    expect(
      link
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    ).toBe(scenario.text)
    expect(link.match(/data-slot="badge"/g) ?? []).toHaveLength(scenario.badges)
    expect(link).toContain(`priorityWord=${active.id}`)
    expect(link).toContain('查看全部')
    expect(link).not.toContain('尚未设置')
    expect(link).not.toContain('style="width:')
    if (scenario.levels.includes(null)) expect(link).toContain('border-dashed')
    if (scenario.text.includes('与建议不同')) expect(link).toContain('bg-warning/70')
    else expect(link).not.toContain('bg-warning/70')
  })

  it('shows the exact scope value and its wordbook when a theme is selected', async () => {
    mocks.scopeOptions.mockResolvedValue(scopeOptions)
    mocks.scopes.mockResolvedValue(
      new Map([[active.id, [scope('22222222-2222-4222-8222-222222222222', '综合语境', 'high')]]]),
    )
    const html = await render({
      purpose: scopeOptions[0]?.purposeId ?? '',
      theme: '22222222-2222-4222-8222-222222222222',
      priority: 'high',
    })
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'high' }),
      expect.anything(),
    )
    expect(html).toContain('对应词本')
    expect(html).toContain('雅思词汇·综合语境')
    expect(html).toContain('设置 ubiquitous 的学习优先级')
    expect(html).toContain('理由')
  })

  it('shows the word-list suggestion and offers to fill unset scopes from it', async () => {
    mocks.scopeOptions.mockResolvedValue(scopeOptions)
    mocks.list.mockResolvedValue({
      items: [{ ...active, lemma: 'absorb' }],
      total: 1,
      page: 1,
      pageSize: 20,
    })
    mocks.scopes.mockResolvedValue(
      new Map([[active.id, [scope('22222222-2222-4222-8222-222222222222', '综合语境', null)]]]),
    )
    mocks.fill.mockResolvedValue({
      pairCount: 2,
      wordCount: 1,
      byLevel: { high: 2, medium: 0, low: 0 },
      noSuggestionCount: 0,
    })
    const html = await render({
      purpose: scopeOptions[0]?.purposeId ?? '',
      theme: '22222222-2222-4222-8222-222222222222',
    })
    expect(html).toContain('建议高 · NAWL 收录')
    expect(html).toContain('按建议填写未设置（2）')
    expect(mocks.fill).toHaveBeenCalledWith(
      expect.objectContaining({
        range: {
          purposeId: scopeOptions[0]?.purposeId,
          themeId: '22222222-2222-4222-8222-222222222222',
        },
      }),
      expect.anything(),
    )
  })

  it('ignores an unknown purpose or theme', async () => {
    mocks.scopeOptions.mockResolvedValue(scopeOptions)
    await render({ purpose: 'unknown', theme: '22222222-2222-4222-8222-222222222222' })
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ priorityRange: { purposeId: null, themeId: null } }),
      expect.anything(),
    )
  })
})
