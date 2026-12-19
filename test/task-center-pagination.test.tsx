import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PaginationBar, paginationPages } from '@/components/pagination-bar'
import {
  taskCenterHref,
  taskCenterQuerySchema,
} from '@/modules/content/generation/task-center-presentation'

describe('numbered task pagination', () => {
  it('keeps page windows bounded, ordered and within range', () => {
    expect(paginationPages(1, 3)).toEqual([1, 2, 3])
    expect(paginationPages(50, 100)).toEqual([1, 'before', 49, 50, 51, 'after', 100])
    expect(paginationPages(1, 100)).toEqual([1, 2, 3, 4, 'after', 100])
    expect(paginationPages(100, 100)).toEqual([1, 'before', 97, 98, 99, 100])
    for (let page = 1; page <= 100; page++) {
      const pages = paginationPages(page, 100)
      const numbers = pages.filter((item) => typeof item === 'number')
      expect(pages.length).toBeLessThanOrEqual(7)
      expect(numbers).toContain(page)
      expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b))
    }
  })

  it('retains full pagination announcements in the compact task footer', () => {
    const html = renderToStaticMarkup(
      <PaginationBar
        compact
        page={2}
        total={100}
        pageSize={20}
        label="执行记录分页"
        hrefForPage={(page) => `/dashboard/tasks?runPage=${page}`}
      />,
    )
    expect(html).toContain('2 / 5 页 · 100 条')
    expect(html).toContain('第 2 / 5 页 · 共 100 条 · 每页 20 条')
    expect(html).toContain('aria-label="上一页"')
    expect(html).toContain('aria-label="下一页"')
    expect(html).toContain('runPage=3')
    expect(html).toContain('aria-current="page"')
  })

  it('preserves both levels of URL context and marks the active page', () => {
    const query = taskCenterQuerySchema.parse({
      search: 'plan & %_',
      status: 'attention',
      q: 'long word',
      view: 'all',
      page: 2,
      runPage: 3,
      runStatus: 'failed',
      retryScope: 'latest',
      batch: '55555555-5555-4555-8555-555555555555',
    })
    const html = renderToStaticMarkup(
      <PaginationBar
        numbered
        page={3}
        total={1000}
        pageSize={20}
        searchParams={{}}
        label="执行记录分页"
        scroll={false}
        hrefForPage={(runPage) => taskCenterHref(query, { runPage })}
      />,
    )
    expect(html).toContain('aria-label="执行记录分页"')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('第 3 / 50 页 · 共 1000 条 · 每页 20 条')
    const target = new URL(taskCenterHref(query, { runPage: 4 }), 'http://127.0.0.1:3100')
      .searchParams
    expect(Object.fromEntries(target)).toMatchObject({
      search: 'plan & %_',
      status: 'attention',
      q: 'long word',
      view: 'all',
      page: '2',
      runPage: '4',
      runStatus: 'failed',
      retryScope: 'latest',
      batch: query.batch,
    })
    const closed = new URL(
      taskCenterHref(query, { batch: undefined, q: '', runPage: 1 }),
      'http://127.0.0.1:3100',
    ).searchParams
    expect(closed.has('batch')).toBe(false)
    expect(closed.get('page')).toBe('2')
    expect(closed.get('search')).toBe('plan & %_')
    expect(closed.has('runStatus')).toBe(false)
    expect(closed.has('retryScope')).toBe(false)
  })

  it('keeps status and retry scope within the batch and clears them when changing context', () => {
    const batchId = '55555555-5555-4555-8555-555555555555'
    const query = taskCenterQuerySchema.parse({
      batch: batchId,
      view: 'retries',
      runStatus: 'running',
      retryScope: 'latest',
      q: 'needle',
      runPage: 3,
    })
    const params = (changes: Parameters<typeof taskCenterHref>[1]) =>
      new URL(taskCenterHref(query, changes), 'http://127.0.0.1:3100').searchParams

    expect(Object.fromEntries(params({ runPage: 4 }))).toMatchObject({
      batch: batchId,
      view: 'retries',
      q: 'needle',
      runStatus: 'running',
      retryScope: 'latest',
      runPage: '4',
    })
    expect(params({ view: 'history', runStatus: 'failed' }).get('runStatus')).toBe('failed')
    expect(params({ view: 'attention', runStatus: 'attention' }).get('runStatus')).toBe('attention')
    expect(params({ view: 'all', runStatus: 'all' }).has('runStatus')).toBe(false)
    expect(params({ retryScope: 'all' }).has('retryScope')).toBe(false)
    expect(params({ batch: batchId }).get('runStatus')).toBe('running')
    const submitted = new URL(
      taskCenterHref(
        { ...query, batch: undefined },
        { batch: batchId, view: 'retries', retryScope: 'latest', runStatus: 'all' },
      ),
      'http://127.0.0.1:3100',
    ).searchParams
    expect(submitted.get('retryScope')).toBe('latest')
    expect(submitted.has('runStatus')).toBe(false)
    for (const changes of [
      { batch: '66666666-6666-4666-8666-666666666666' },
      { batch: undefined },
      { tab: 'audio' as const, batch: undefined },
      { ttsJob: '77777777-7777-4777-8777-777777777777', batch: undefined },
    ]) {
      const target = params(changes)
      expect(target.has('runStatus')).toBe(false)
      expect(target.has('retryScope')).toBe(false)
    }
    const audio = new URL(
      taskCenterHref({ ...query, batch: undefined, tab: 'audio' }),
      'http://127.0.0.1:3100',
    ).searchParams
    expect(audio.has('runStatus')).toBe(false)
    expect(audio.has('retryScope')).toBe(false)
  })

  it('preserves text filters across task tabs and opens batch links in the text tab', () => {
    expect(taskCenterQuerySchema.parse({}).tab).toBe('text')
    expect(taskCenterQuerySchema.parse({ tab: 'unknown' }).tab).toBe('text')
    const query = taskCenterQuerySchema.parse({
      tab: 'audio',
      search: 'plan',
      status: 'attention',
      page: 3,
    })
    const audio = new URL(taskCenterHref(query), 'http://127.0.0.1:3100').searchParams
    expect(Object.fromEntries(audio)).toMatchObject({
      tab: 'audio',
      search: 'plan',
      status: 'attention',
      page: '3',
    })
    const opened = new URL(
      taskCenterHref(query, { batch: '55555555-5555-4555-8555-555555555555' }),
      'http://127.0.0.1:3100',
    ).searchParams
    expect(opened.get('tab')).toBe('text')
    expect(opened.get('batch')).toBe('55555555-5555-4555-8555-555555555555')
    expect(opened.get('search')).toBe('plan')
  })

  it('disables boundaries on first, last or single page', () => {
    const first = renderToStaticMarkup(
      <PaginationBar numbered page={1} total={11} pageSize={10} searchParams={{}} />,
    )
    const last = renderToStaticMarkup(
      <PaginationBar numbered page={2} total={11} pageSize={10} searchParams={{}} />,
    )
    expect(first).toMatch(/<button[^>]*aria-label="上一页"[^>]*disabled/)
    expect(last).toMatch(/<button[^>]*aria-label="下一页"[^>]*disabled/)
    for (const total of [0, 5]) {
      const html = renderToStaticMarkup(
        <PaginationBar numbered page={1} total={total} pageSize={10} searchParams={{}} />,
      )
      expect(html).toContain(`第 1 / 1 页 · 共 ${total} 条`)
      expect(html).toMatch(/<button[^>]*aria-label="上一页"[^>]*disabled/)
      expect(html).toMatch(/<button[^>]*aria-label="下一页"[^>]*disabled/)
      expect(html).toContain('aria-label="第 1 页"')
    }
  })

  it('unifies modern numbered pagination contract across all admin pages', () => {
    const html = renderToStaticMarkup(
      <PaginationBar page={2} total={30} pageSize={10} searchParams={{ q: 'word' }} />,
    )
    expect(html).toContain('?q=word&amp;page=1')
    expect(html).toContain('?q=word&amp;page=3')
    expect(html).toContain('data-slot="pagination"')
    expect(html).toContain('aria-label="第 1 页"')
    expect(html).toContain('aria-label="第 2 页"')
    expect(html).toContain('aria-label="第 3 页"')

    const singlePageHtml = renderToStaticMarkup(
      <PaginationBar page={1} total={5} pageSize={10} searchParams={{}} />,
    )
    expect(singlePageHtml).toContain('第 1 / 1 页 · 共 5 条 · 每页 10 条')
    expect(singlePageHtml).toMatch(/<button[^>]*aria-label="上一页"[^>]*disabled/)
    expect(singlePageHtml).toMatch(/<button[^>]*aria-label="下一页"[^>]*disabled/)
    expect(singlePageHtml).toContain('aria-label="第 1 页"')
  })
})
