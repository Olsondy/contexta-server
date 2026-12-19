import { describe, expect, it } from 'vitest'
import { clarificationAnswerRecords } from '@/components/agent/agent-clarification-history'

const questionSetId = '6ce88091-f900-4b2a-9995-5388144142c0'

describe('clarification answer history', () => {
  it('uses the saved question label and answer after a conversation reload', () => {
    const records = clarificationAnswerRecords([
      {
        id: 'question',
        role: 'assistant',
        kind: 'clarification',
        structuredContent: {
          schemaVersion: 'scheme-clarification.v5',
          questionSetId,
          questions: [
            {
              id: 'difficulty@雅思',
              factId: 'difficulty',
              purpose: '雅思',
              label: '雅思 · 语言难度',
              prompt: '请确认“雅思”的语言难度。',
              guidance: '控制阅读的语言复杂度。',
              required: true,
              answerOptions: [{ id: 'b2', value: 'B2', explanation: '中等复杂度。' }],
              allowCustomAnswer: true,
              customAnswerLabel: '自行填写',
            },
          ],
        },
      },
      {
        id: 'answer',
        role: 'user',
        kind: 'clarification',
        structuredContent: {
          schemaVersion: 'scheme-clarification-answer.v1',
          questionSetId,
          answers: { 'difficulty@雅思': 'B2' },
        },
      },
    ])

    expect(records.get('answer')).toEqual([
      { questionId: 'difficulty@雅思', question: '请确认“雅思”的语言难度。', value: 'B2' },
    ])
    expect(records.has('question')).toBe(false)
  })

  it('keeps custom answers readable and ignores malformed records', () => {
    const records = clarificationAnswerRecords([
      {
        id: 'custom',
        role: 'user',
        kind: 'clarification',
        structuredContent: {
          schemaVersion: 'scheme-clarification-answer.v1',
          questionSetId,
          answers: { learningGoal: '能够辨认学术文章里的论证关系' },
        },
      },
      {
        id: 'invalid',
        role: 'user',
        kind: 'clarification',
        structuredContent: { answers: { difficulty: 'C1' } },
      },
    ])

    expect(records.get('custom')).toEqual([
      { questionId: 'learningGoal', question: '学习目标', value: '能够辨认学术文章里的论证关系' },
    ])
    expect(records.has('invalid')).toBe(false)
  })
})
