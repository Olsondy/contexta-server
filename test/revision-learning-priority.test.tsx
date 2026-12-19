import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/dashboard/actions/content', () => ({ setWordLearningPriorityAction: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const { RevisionLearningPriority } = await import('@/components/revision-learning-priority')

const scope = { purposeId: 'p', purposeName: '雅思语境', themeId: 't', themeName: '综合语境' }
const value = {
  ...scope,
  wordbookNames: ['雅思词汇·综合语境'],
  level: 'high' as const,
  reasonZh: '通用高频',
  updatedByName: '林老师',
  updatedAt: new Date('2026-11-16T07:40:00Z'),
}

describe('content detail learning priority (ADR 0096)', () => {
  it('shows the scope value with its reason, editor and an edit entry', () => {
    const html = renderToStaticMarkup(
      <RevisionLearningPriority wordId="w" lemma="abandon" scope={scope} value={value} canEdit />,
    )
    expect(html).toContain('学习优先级')
    expect(html).toContain('高')
    expect(html).toContain('通用高频')
    expect(html).toContain('林老师')
    expect(html).toContain('编辑学习优先级')
  })

  it('is read-only without permission or membership', () => {
    const readOnly = renderToStaticMarkup(
      <RevisionLearningPriority
        wordId="w"
        lemma="abandon"
        scope={scope}
        value={value}
        canEdit={false}
      />,
    )
    expect(readOnly).not.toContain('编辑学习优先级')
    const outside = renderToStaticMarkup(
      <RevisionLearningPriority wordId="w" lemma="abandon" scope={scope} value={null} canEdit />,
    )
    expect(outside).toContain('未设置')
    expect(outside).not.toContain('编辑学习优先级')
  })
})
