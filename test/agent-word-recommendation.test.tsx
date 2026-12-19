import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentWordRecommendation } from '@/components/agent/agent-word-recommendation'

describe('recommendation card preview', () => {
  it('renders all three words for a small recommendation', () => {
    const html = renderToStaticMarkup(
      <AgentWordRecommendation
        purpose="雅思"
        words={['feasibility', 'methodology', 'variable']}
        active
        pending={false}
        onAdopt={() => {}}
        onAdjust={() => {}}
      />,
    )
    for (const word of ['feasibility', 'methodology', 'variable']) expect(html).toContain(word)
    expect(html).toContain('采用全部 3 个词')
  })

  it('previews only ten of a hundred words while keeping the full count', () => {
    const words = Array.from(
      { length: 100 },
      (_, i) => `candidate${String(i + 1).padStart(3, '0')}`,
    )
    const html = renderToStaticMarkup(
      <AgentWordRecommendation
        purpose="雅思"
        words={words}
        active
        pending={false}
        onAdopt={() => {}}
        onAdjust={() => {}}
      />,
    )
    expect(html).toContain('candidate010')
    expect(html).not.toContain('candidate011')
    expect(html).not.toContain('candidate100')
    expect(html).toContain('采用全部 100 个词')
    expect(html).toContain('查看全部 100 个词')
  })
})
