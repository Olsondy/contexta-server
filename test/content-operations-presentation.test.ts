import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  contentOperationsErrorMessage,
  contentOperationsFactLabel,
  presentContentOperationsFact,
  presentContentOperationsResponse,
  presentGenerationTaskStatus,
} from '@/modules/content/generation/operator-presentation'

describe('content operations presentation', () => {
  it('formats structured recipe facts without exposing JSON', () => {
    expect(
      presentContentOperationsFact('targetWords', [
        { entityId: 'internal-id', displayValue: 'abandon' },
        { entityId: 'internal-id-2', displayValue: 'benefit' },
      ]),
    ).toBe('abandon、benefit')
    expect(
      presentContentOperationsFact(
        'targetWords',
        Array.from({ length: 500 }, (_, index) => `word${index}`),
      ),
    ).toBe(`${Array.from({ length: 12 }, (_, index) => `word${index}`).join('、')} 等 500 个词`)
    expect(presentContentOperationsFact('readingLength', { min: 120, max: 160 })).toBe('120–160 词')
    expect(
      presentContentOperationsFact(
        'questionDistribution',
        JSON.stringify({
          readingSingleChoice: 2,
          vocabularySingleChoice: 3,
          readingTrueFalse: 1,
          vocabularyTrueFalse: 4,
        }),
      ),
    ).toBe('阅读单选 2 题 · 词汇单选 3 题 · 阅读判断 1 题 · 词汇判断 4 题')
  })

  it('does not fall back to internal field names or raw states', () => {
    expect(contentOperationsFactLabel('unknownFact')).toBeNull()
    expect(presentContentOperationsFact('unknownFact', { internalId: 'secret' })).toBeNull()
    expect(presentGenerationTaskStatus('partially_succeeded')).toBe('部分完成')
    expect(presentGenerationTaskStatus('new_internal_status')).toBe('状态待确认')
  })

  it('maps domain errors to actionable operator messages', () => {
    expect(contentOperationsErrorMessage('CONFLICT')).toBe(
      '内容状态已经发生变化，请刷新页面后重新确认。',
    )
    expect(contentOperationsErrorMessage('INVALID_STATE')).not.toContain('Scheme')
  })

  it('translates technical terms in persisted assistant replies', () => {
    const presented = presentContentOperationsResponse(
      '全部 confirmed Facts 已通过确定性编译，Scheme Proposal 已形成，等待人工批准。',
    )
    expect(presented).toBe('内容要求已补齐。我已整理成一份方案，请核对生成范围和模型后确认。')
    expect(presented).not.toMatch(/Scheme|Facts/u)
  })

  it('keeps internal implementation terms out of the content operations components', () => {
    const proposalFile = 'src/components/agent/agent-proposal-card.tsx'
    const clarificationFile = 'src/components/agent/agent-clarification-card.tsx'
    const traceFile = 'src/components/agent/agent-turn-trace-panel.tsx'
    const componentFiles = [
      'src/components/agent/agent-workbench.tsx',
      'src/components/agent/agent-composer.tsx',
      proposalFile,
      clarificationFile,
      traceFile,
    ]
    const source = componentFiles
      .map((file) => readFileSync(resolve(process.cwd(), file), 'utf8'))
      .join('\n')
    const forbiddenCopy = [
      '确定性 Scheme Compiler',
      '受控模式',
      '对话轨迹',
      '方案事实',
      '结构化结论',
      'Provider / 实际模型',
      'Schema Repair',
      '继续问 Agent',
      'Agent 正在',
    ]

    for (const phrase of forbiddenCopy) expect(source).not.toContain(phrase)
    expect(readFileSync(resolve(process.cwd(), proposalFile), 'utf8')).not.toContain(
      'JSON.stringify',
    )
    expect(readFileSync(resolve(process.cwd(), clarificationFile), 'utf8')).not.toContain(
      'JSON.stringify',
    )
    expect(readFileSync(resolve(process.cwd(), traceFile), 'utf8')).toContain('JSON.stringify')
  })
})
