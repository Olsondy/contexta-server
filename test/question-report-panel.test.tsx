import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { QuestionReportPanel } from '@/components/question-report-panel'
import type { AdminQuestionReport } from '@/modules/question-reports/admin-service'

vi.mock('@/app/dashboard/actions/question-reports', () => ({
  disposeQuestionReportAction: vi.fn(),
}))
vi.mock('@/components/action-buttons', () => ({
  AlertConfirmButton: ({ triggerLabel }: { triggerLabel: string }) => (
    <button type="button">{triggerLabel}</button>
  ),
}))

function report(overrides: Partial<AdminQuestionReport> = {}): AdminQuestionReport {
  return {
    reportId: 'report-1',
    questionKey: 'q2',
    wordRevisionId: 'revision-2',
    revisionNumber: 2,
    category: 'answer_wrong',
    note: 'B 也对',
    accountId: '4f1c0000-0000-4000-8000-000000009a02',
    createdAt: new Date('2026-11-13T13:04:00Z'),
    status: 'open',
    disposedByName: null,
    disposedAt: null,
    dispositionNote: null,
    ...overrides,
  }
}

function render(reports: AdminQuestionReport[], viewed = 'revision-2', canDispose = true) {
  return renderToStaticMarkup(
    <QuestionReportPanel
      reports={reports}
      wordId="word-1"
      viewedRevisionId={viewed}
      viewedRevisionNumber={viewed === 'revision-2' ? 2 : 3}
      canDispose={canDispose}
      revisionHref={(revision) => `/dashboard/words/word-1?revision=${revision}`}
    />,
  )
}

describe('question report panel', () => {
  it('summarizes open reports and offers disposition to approvers only', () => {
    const html = render([
      report(),
      report({ reportId: 'report-2', note: null, accountId: null }),
      report({ reportId: 'report-3', category: 'question_problem' }),
    ])
    expect(html).toContain('3 条待处理 · 答案有误 2 · 原文、题目或选项有问题 1')
    expect(html).toContain('未填写说明')
    expect(html).toContain('学员 4f1c…9a02')
    expect(html).toContain('已注销学员')
    expect(html).toContain('针对 v2')
    expect(html).toContain('属实')
    expect(html).toContain('无效')
    expect(html).not.toContain('当前查看的是')
    const readOnly = render([report()], 'revision-2', false)
    expect(readOnly).not.toContain('<button')
  })

  it('points to the reported revision and collapses handled reports', () => {
    const html = render(
      [
        report(),
        report({
          reportId: 'handled',
          status: 'confirmed',
          disposedByName: '运营 李青',
          disposedAt: new Date('2026-11-14T01:20:00Z'),
          dispositionNote: '已修正翻译',
        }),
      ],
      'revision-3',
    )
    expect(html).toContain('这些反馈针对 v2，当前查看的是 v3。')
    expect(html).toContain('/dashboard/words/word-1?revision=revision-2')
    expect(html).toContain('已处理 1 条')
    expect(html).toContain('运营 李青')
    expect(html).toContain('已修正翻译')
    expect(render([report({ status: 'dismissed', disposedAt: new Date() })])).toContain(
      '没有待处理的反馈',
    )
    expect(render([])).toBe('')
  })
})
