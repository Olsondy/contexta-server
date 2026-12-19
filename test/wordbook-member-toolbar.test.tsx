import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WordbookGenerationButton } from '@/components/wordbook-generation-button'
import { WordbookMemberTable } from '@/components/wordbook-member-table'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/wordbooks/book',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content', () => ({
  setWordbookMemberArchivedAction: vi.fn(),
  submitWordbookRevisionsAction: vi.fn(),
  approveWordbookRevisionsAction: vi.fn(),
  returnWordRevisionsAction: vi.fn(),
}))
vi.mock('@/app/dashboard/actions/tts', () => ({
  createManualTtsJobAction: vi.fn(),
  createBulkTtsJobsAction: vi.fn(),
  replaceTtsAudioAction: vi.fn(),
  replaceWordbookAudioAction: vi.fn(),
}))
vi.mock('@/app/dashboard/actions/wordbook-generation', () => ({
  prepareWordbookGenerationAction: vi.fn(),
}))

const preview = {
  unreadyWordIds: ['word-1'],
  generatingWordIds: [],
  eligibleCount: 1,
  words: [{ wordId: 'word-1', lemma: 'example' }],
}

function toolbar() {
  return renderToStaticMarkup(
    <WordbookMemberTable
      wordbookId="book"
      purposeId="purpose"
      themeId="theme"
      wordbookArchived={false}
      members={[]}
      memberPage={1}
      memberPageSize={50}
      memberTotal={500}
      segment="all"
      query=""
      counts={{ members: 500, inReview: 2, add: 3, update: 1, published: 4, audioGaps: 5 }}
      canSubmitReview
      canApprove={false}
      canManageMembers
      ttsExecution={{ mode: 'unavailable' }}
      activeWork={false}
      generationPreview={preview}
    />,
  )
}

function classes(tag: string) {
  return tag.match(/class="([^"]*)"/u)?.[1]?.split(/\s+/u) ?? []
}

describe('wordbook member toolbar', () => {
  it('renders all six status tabs with their labels, counts and filter links', () => {
    const html = toolbar()
    const tabs = [...html.matchAll(/<a\b[^>]*role="tab"[^>]*>(.*?)<\/a>/gu)]
    expect(tabs).toHaveLength(6)
    expect(tabs.map((tab) => tab[1])).toEqual([
      '全部 500',
      '未生成 1',
      '待审核 2',
      '待发布 4',
      '已发布 4',
      '音频不齐 5',
    ])
    for (const tab of tabs) {
      expect(classes(tab[0])).toContain('group-data-[variant=line]/tabs-list:flex-none')
    }
    for (const segment of ['unready', 'review', 'pending', 'published', 'audio']) {
      expect(html).toContain(`href="?segment=${segment}"`)
    }
    expect(html).toContain('aria-label="按状态筛选词条"')
  })

  it('keeps tabs unshrunk with narrow-screen scrolling and lets the action group wrap', () => {
    const html = toolbar()
    const containers = [...html.matchAll(/<div\b[^>]*>/gu)].map((match) => match[0])
    const scroller = containers.find((tag) => classes(tag).includes('overflow-x-auto')) ?? ''
    expect(classes(scroller)).toEqual(
      expect.arrayContaining(['shrink-0', 'max-w-full', 'overflow-x-auto', 'overscroll-x-contain']),
    )
    expect(classes(scroller)).not.toContain('min-w-0')
    expect(classes(scroller)).not.toContain('shrink')
    const row = containers.find((tag) => classes(tag).includes('gap-x-8')) ?? ''
    expect(classes(row)).toEqual(
      expect.arrayContaining(['flex', 'flex-wrap', 'items-center', 'gap-x-8', 'gap-y-5']),
    )
    const actions = containers.find((tag) => tag.includes('data-slot="action-group"')) ?? ''
    expect(classes(actions)).toEqual(
      expect.arrayContaining([
        'flex-wrap',
        'items-center',
        'justify-end',
        'ml-auto',
        'w-full',
        'md:w-auto',
      ]),
    )
  })

  it('renders the generation action with a decorative Sparkles icon and a text label', () => {
    const html = renderToStaticMarkup(
      <WordbookGenerationButton
        wordbookId="book"
        archived={false}
        preview={preview}
        selected={[]}
        onOpenChange={() => {}}
      />,
    )
    const icon = html.match(/<svg\b[^>]*class="[^"]*lucide-sparkles[^"]*"[^>]*>/u)?.[0] ?? ''
    expect(icon).toContain('aria-hidden="true"')
    expect(icon).toContain('data-icon="inline-start"')
    expect(html).toContain('生成内容')
    expect(html).not.toContain('lucide-clipboard-pen-line')
  })
})
