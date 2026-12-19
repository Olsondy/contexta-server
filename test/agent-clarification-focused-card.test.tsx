import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentClarificationFocusedCard } from '@/components/agent/agent-clarification-focused-card'

const question = (factId: string, label: string, options: string[]) => ({
  id: `${factId}@雅思`,
  factId,
  purpose: '雅思',
  label: `雅思 · ${label}`,
  prompt: `请确认“雅思”的${label}。`,
  guidance: `${label}说明。`,
  required: true as const,
  answerOptions: options.map((value) => ({ id: `${factId}-${value}`, value, explanation: '建议' })),
  allowCustomAnswer: true as const,
  customAnswerLabel: '自行填写',
})

describe('focused clarification card', () => {
  it('pages through a question group and waits for every answer', () => {
    const html = renderToStaticMarkup(
      <AgentClarificationFocusedCard
        questionSet={{
          schemaVersion: 'scheme-clarification.v5',
          questionSetId: '6ce88091-f900-4b2a-9995-5388144142c0',
          questions: [
            question('difficulty', '语言难度', ['B1', 'B2']),
            question('learningGoal', '学习目标', []),
          ],
        }}
        pending={false}
        onSubmit={vi.fn()}
      />,
    )

    expect(html).toContain('请确认“雅思”的语言难度。')
    expect(html).toContain('雅思 · 语言难度')
    expect(html).toContain('1/2')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?上一个<\/button>/)
    expect(html).toMatch(/<button[^>]*>下一个.*?<\/button>/)
    // Answers are one flat list inside the card, not a card per option.
    expect(html).toContain('divide-y')
    expect(html).not.toContain('border border-border bg-card')
    expect(html).toContain('还有 2 项未回答')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>确认回答/)
  })

  it('keeps a single question card without a pager', () => {
    const html = renderToStaticMarkup(
      <AgentClarificationFocusedCard
        questionSet={{
          schemaVersion: 'scheme-clarification.v5',
          questionSetId: '6ce88091-f900-4b2a-9995-5388144142c0',
          questions: [question('difficulty', '语言难度', ['B1', 'B2'])],
        }}
        pending={false}
        onSubmit={vi.fn()}
      />,
    )

    expect(html).not.toContain('切换问题')
    expect(html).toContain('需要补充信息')
  })
  it('keeps unsupported requests readable with a warning dot and the original copy', () => {
    const html = renderToStaticMarkup(
      <AgentClarificationFocusedCard
        questionSet={{
          schemaVersion: 'scheme-clarification.v5',
          questionSetId: '6ce88091-f900-4b2a-9995-5388144142c0',
          questions: [question('difficulty', '语言难度', ['B1', 'B2'])],
          unsupportedRequests: ['生成后直接发布'],
        }}
        pending={false}
        onSubmit={vi.fn()}
      />,
    )
    expect(html).toContain('role="note"')
    expect(html).toContain('rounded-full bg-warning')
    expect(html).toContain('rounded-lg bg-muted')
    expect(html).toContain('当前不能直接采用：生成后直接发布')
    expect(html).not.toContain('lucide-circle-alert')
    expect(html).not.toContain('border-l-2')
  })
})
