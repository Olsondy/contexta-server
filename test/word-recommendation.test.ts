import { describe, expect, it } from 'vitest'
import {
  outstandingRecommendedWords,
  recommendationIsConfirmed,
  recommendedWords,
  wordRecommendationSchema,
} from '@/modules/content/generation/word-recommendation'

describe('word recommendation confirmation', () => {
  it('keeps a complete hundred-word list rather than a ten-word preview', () => {
    const words = Array.from({ length: 100 }, (_, i) => `word-${i}`)
    expect(
      wordRecommendationSchema.parse({
        schemaVersion: 'word-recommendation.v1',
        purpose: '雅思',
        words,
      }).words,
    ).toHaveLength(100)
  })
  it('rejects duplicate and oversized lists', () => {
    for (const words of [['Word', 'word'], Array.from({ length: 501 }, (_, i) => `word-${i}`)]) {
      expect(
        wordRecommendationSchema.safeParse({
          schemaVersion: 'word-recommendation.v1',
          purpose: '雅思',
          words,
        }).success,
      ).toBe(false)
    }
  })
  it('does not treat explicit user choices as new recommendations', () => {
    expect(
      recommendedWords(
        {
          schemaVersion: 'agent-turn-output.v1',
          responseText: '已采用',
          unsupportedRequests: [],
          factObservations: [
            {
              factId: 'targetWords',
              purpose: '雅思',
              kind: 'explicit',
              value: ['hypothesis'],
              confidence: 1,
              sourceText: '采用',
            },
          ],
        },
        '雅思',
      ),
    ).toBeUndefined()
  })
  it('keeps each purpose recommendation to its own purpose', () => {
    const output = {
      schemaVersion: 'agent-turn-output.v1' as const,
      responseText: '推荐如下',
      unsupportedRequests: [],
      factObservations: [
        {
          factId: 'targetWords',
          purpose: '雅思',
          kind: 'suggestion' as const,
          value: ['hypothesis'],
          confidence: 0.8,
          sourceText: '学术高频',
        },
        {
          factId: 'targetWords',
          purpose: '日常英语',
          kind: 'suggestion' as const,
          value: ['grocery'],
          confidence: 0.8,
          sourceText: '日常高频',
        },
      ],
    }
    expect(recommendedWords(output, '雅思')).toEqual(['hypothesis'])
    expect(recommendedWords(output, '日常英语')).toEqual(['grocery'])
    expect(recommendedWords(output, '商务')).toBeUndefined()
  })
  it('requires confirmed entities for the entire list', () => {
    expect(recommendationIsConfirmed(['hypothesis'], undefined)).toBe(false)
    expect(recommendationIsConfirmed(['hypothesis'], ['hypothesis'])).toBe(false)
    expect(
      recommendationIsConfirmed(['hypothesis', 'empirical'], [{ normalizedValue: 'hypothesis' }]),
    ).toBe(false)
    expect(recommendationIsConfirmed(['hypothesis'], [{ normalizedValue: 'hypothesis' }])).toBe(
      true,
    )
  })

  it('lets a word list the operator confirmed later replace the pending recommendation', () => {
    const recommendation = {
      words: ['inquiry', 'document', 'replacement'],
      recommendedAt: new Date('2026-12-02T18:00:00Z'),
    }

    expect(outstandingRecommendedWords(recommendation, undefined)).toEqual(recommendation.words)
    expect(outstandingRecommendedWords(recommendation, new Date('2026-12-02T17:00:00Z'))).toEqual(
      recommendation.words,
    )
    expect(
      outstandingRecommendedWords(recommendation, new Date('2026-12-02T18:05:00Z')),
    ).toBeUndefined()
  })
})
