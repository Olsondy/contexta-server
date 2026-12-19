import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OverviewDashboard } from '@/components/overview/dashboard'
import { overviewRange } from '@/modules/operational-overview/range'
import type { DashboardResult } from '@/modules/operational-overview/service'

vi.mock('@/components/overview/controls', () => ({
  OverviewNumber: ({ value }: { value: number }) => <>{value}</>,
  OverviewPresets: () => <span>快捷日期</span>,
  OverviewRange: () => <span>日期筛选</span>,
  RefreshOverview: () => <button type="button">刷新</button>,
}))
vi.mock('@/components/overview/charts', () => ({ TrendChart: () => <div>学习趋势图</div> }))
const asOf = '2026-10-14T04:00:00Z'
function render(
  learn: boolean,
  fail = false,
  overrides: Partial<Pick<DashboardResult, 'quality' | 'feedback'>> = {},
) {
  const data: DashboardResult = {
    access: { learn, model: learn },
    stock: {
      status: 'ready',
      asOf,
      data: {
        words: 10,
        drafts: 5,
        review: 3,
        published: 1,
        ...(learn ? { accounts: 2 } : {}),
      },
    },
    totals: { status: 'ready', asOf, data: { tasks: 8, ...(learn ? { modelVersions: 7 } : {}) } },
    tasks: { status: 'ready', asOf, data: { pending: 1, running: 2, failed: 0, items: [] } },
    quality: {
      status: 'ready',
      asOf,
      data: { grades: { A: 320, B: 141, C: 47, D: 9, F: 3 }, unrated: 3, low: 12, total: 523 },
    },
    feedback: { status: 'ready', asOf, data: { open: 5, recent: 8 } },
    publishing: { status: 'ready', asOf, data: { total: 0, items: [] } },
    ...(learn
      ? {
          learning: fail
            ? { status: 'error' as const }
            : {
                status: 'ready' as const,
                asOf,
                data: { learners: 2, registrations: 1, points: [] },
              },
          usage: null,
        }
      : {}),
    ...overrides,
  }
  return renderToStaticMarkup(
    <OverviewDashboard
      data={data}
      range={overviewRange({ period: '7d' }, new Date('2026-10-14T04:00Z'), 'UTC')}
      today="2026-10-14"
      books={{ query: '', page: 1, sort: 'people' }}
      query={{}}
    />,
  )
}
describe('operational overview rendering', () => {
  it('renders the approved hierarchy and real destinations without a fake draft filter', () => {
    const html = render(true)
    expect(html.indexOf('综合运营数据')).toBeLessThan(html.indexOf('学习与注册趋势'))
    expect(html.indexOf('id="overview-learning"')).toBeLessThan(html.indexOf('id="overview-tasks"'))
    expect(html).toContain('期间学习人数')
    expect(html).toContain('/dashboard/settings/generation?section=overview')
    expect(html).not.toContain('?status=draft')
    expect(html).not.toContain('演示')
    expect(html).toContain('累计数量更新于')
  })
  it('omits unauthorized regions and keeps tasks visible on learning failure', () => {
    const editor = render(false)
    expect(editor).not.toContain('学习与注册趋势')
    expect(editor).not.toContain('学习用户数')
    expect(editor).not.toContain('模型生产')
    const failed = render(true, true)
    expect(failed).toContain('暂时无法读取，请重试')
    expect(failed).toContain('生成任务')
    expect(failed).not.toContain('期间学习人数')
  })
  it('places content quality between tasks and content, linking each number to its filter', () => {
    const html = render(false)
    expect(html.indexOf('id="overview-tasks"')).toBeLessThan(html.indexOf('id="overview-quality"'))
    expect(html.indexOf('id="overview-quality"')).toBeLessThan(
      html.indexOf('id="overview-content"'),
    )
    expect(html).toContain('/dashboard/words?grade=low')
    expect(html).toContain('/dashboard/words?grade=unrated')
    expect(html).toContain('/dashboard/words?feedback=open')
    expect(html).toContain('/dashboard/words?grade=F')
    expect(html).toContain('近 7 天新增 8')
    expect(html).toContain('共 523 条内容')
    expect(html).toMatch(/text-destructive[^"]*">12</)
  })
  it('shows calm zero states and an isolated quality error', () => {
    const empty = render(false, false, {
      quality: {
        status: 'ready',
        asOf,
        data: { grades: { A: 0, B: 0, C: 0, D: 0, F: 0 }, unrated: 0, low: 0, total: 0 },
      },
      feedback: { status: 'ready', asOf, data: { open: 0, recent: 0 } },
    })
    expect(empty).toContain('暂无已生成的内容')
    expect(empty).toContain('学习者报告的题目问题')
    expect(empty).not.toMatch(/text-destructive[^"]*">0</)
    const failed = render(false, false, { quality: { status: 'error' } })
    expect(failed).toContain('内容质量')
    expect(failed).toContain('暂时无法读取，请重试')
    expect(failed).toContain('生成任务')
  })
})
