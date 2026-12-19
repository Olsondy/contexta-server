import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WordLibraryTabs } from '@/components/word-library-tabs'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/words',
  useSearchParams: () => new URLSearchParams(),
}))
describe('word library triggers', () => {
  it.each([0, 3])('announces review count %i without a visible numeric badge', (count) => {
    const html = renderToStaticMarkup(
      <WordLibraryTabs tab="all" reviewCount={count}>
        {null}
      </WordLibraryTabs>,
    )
    const reviewTab = html.match(
      /<button\b[^>]*role="tab"[^>]*>[\s\S]*?审核队列[\s\S]*?<\/button>/,
    )?.[0]
    expect(reviewTab).toBeDefined()
    if (count > 0) {
      expect(reviewTab).toContain('data-slot="badge-dot"')
      expect(reviewTab).toContain('bg-warning/70')
      expect(reviewTab).toContain(`class="sr-only">（${count} 项待审核）</span>`)
    } else {
      expect(reviewTab).not.toContain('data-slot="badge-dot"')
      expect(reviewTab).not.toContain('项待审核')
    }
    expect(reviewTab).not.toContain('tabular-nums')
  })
})
