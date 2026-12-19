import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FilterChips, FilterForm, filterHref, useFilterNavigation } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'

const navigation = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => '/dashboard/words',
  useSearchParams: () => new URLSearchParams('q=word&archived=active&page=3'),
}))
const options = [
  { value: 'active', label: '未归档' },
  { value: 'archived', label: '已归档' },
]

describe('filter form serialization', () => {
  it.each(['all', 'active', 'archived'])(
    'submits the exact archived value %s without the UI sentinel',
    (value) => {
      const html = renderToStaticMarkup(
        <form method="get">
          <FilterSelect
            name="archived"
            value={value}
            allValue="all"
            allLabel="全部状态"
            ariaLabel="归档状态"
            options={options}
          />
        </form>,
      )
      const input = html.match(/<input[^>]*name="archived"[^>]*>/u)?.[0]
      expect(input).toBeDefined()
      expect(input).toContain(`value="${value}"`)
      expect(input).not.toContain('__empty__')
    },
  )

  it('serializes an unrestricted optional filter as an empty value', () => {
    const html = renderToStaticMarkup(
      <FilterSelect name="source" value="" allLabel="全部来源" ariaLabel="内容来源" options={[]} />,
    )
    expect(html.match(/<input[^>]*name="source"[^>]*>/u)?.[0]).toContain('value=""')
  })

  it('associates the visible field name and correction message with an invalid filter', () => {
    const html = renderToStaticMarkup(
      <FilterSelect
        name="source"
        value="invalid"
        allLabel="全部来源"
        ariaLabel="内容来源"
        options={[]}
        error="内容来源无效，请重新选择。"
      />,
    )
    expect(html).toContain('for="filter-source"')
    const trigger = html.match(/<button[^>]*id="filter-source"[^>]*>/u)?.[0]
    expect(trigger).toContain('aria-label="内容来源"')
    expect(trigger).toContain('aria-invalid="true"')
    expect(trigger).toContain('aria-describedby="filter-source-error"')
    expect(html).toContain('id="filter-source-error"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('内容来源无效，请重新选择。')
  })

  it('preserves another filter and clears pagination when applying a change', () => {
    expect(
      filterHref(
        '/dashboard/words',
        new URLSearchParams('q=word&source=source-1&archived=active&page=3'),
        { archived: 'all' },
      ),
    ).toBe('/dashboard/words?q=word&source=source-1&archived=all')
  })
})

beforeEach(() => navigation.push.mockClear())

describe('audit-style filter navigation', () => {
  it('merges rapid edits before either navigation finishes without dropping conditions', () => {
    const callbacks: { apply?: NonNullable<ReturnType<typeof useFilterNavigation>> } = {}
    function Probe() {
      const apply = useFilterNavigation()
      if (apply) callbacks.apply = apply
      return null
    }
    const html = renderToStaticMarkup(
      <FilterForm action="/dashboard/words">
        <Probe />
        <input name="q" defaultValue="word" />
      </FilterForm>,
    )
    expect(html).not.toContain('应用筛选')
    expect(html).not.toContain('重置筛选')
    expect(html).toContain('type="submit" hidden=""')
    callbacks.apply?.({ source: 'source-1' })
    callbacks.apply?.({ archived: 'all' })
    expect(navigation.push).toHaveBeenLastCalledWith(
      '/dashboard/words?q=word&archived=all&source=source-1',
      { scroll: false },
    )
  })

  it('limits batch-internal searches to their own pagination and keeps the batch view', () => {
    expect(
      filterHref(
        '/dashboard/tasks',
        new URLSearchParams(
          'batch=batch-1&status=running&search=plan&page=3&view=attention&runPage=4',
        ),
        { q: 'word' },
        ['runPage'],
      ),
    ).toBe('/dashboard/tasks?batch=batch-1&status=running&search=plan&page=3&view=attention&q=word')
  })

  it('removes a member condition while retaining candidate search and restores the default scope', () => {
    const html = renderToStaticMarkup(
      <FilterChips
        resetHref="/dashboard/wordbooks/book-1?candidate=other"
        searchParams={{ memberStatus: 'archived', candidate: 'other', q: 'word', page: '3' }}
        filters={[
          {
            name: 'memberStatus',
            value: 'archived',
            defaultValue: 'active',
            label: '成员状态：已移除',
          },
        ]}
      />,
    )
    expect(html).toContain('href="/dashboard/wordbooks/book-1?candidate=other&amp;q=word"')
    expect(html).toContain('aria-label="移除 成员状态：已移除"')
    expect(html).toContain('清除全部')
    expect(html).toContain('href="/dashboard/wordbooks/book-1?candidate=other"')
  })

  it('clears a date pair together while preserving the turn and model scope', () => {
    const html = renderToStaticMarkup(
      <FilterChips
        resetHref="/dashboard/settings/generation?section=calls"
        searchParams={{
          section: 'calls',
          from: '2026-10-01',
          to: '2026-10-02',
          turnId: 'turn-1',
          model: 'model-1',
          page: '4',
        }}
        filters={[{ name: ['from', 'to'], value: '2026-10-01', label: '日期区间' }]}
      />,
    )
    expect(html).toContain(
      'href="/dashboard/settings/generation?section=calls&amp;turnId=turn-1&amp;model=model-1"',
    )
  })

  it('does not present the default archive scope as an active removable condition', () => {
    expect(
      renderToStaticMarkup(
        <FilterChips
          resetHref="/dashboard/words"
          searchParams={{ archived: 'active' }}
          filters={[{ name: 'archived', value: 'active', defaultValue: 'active', label: '未归档' }]}
        />,
      ),
    ).toBe('')
  })
})
