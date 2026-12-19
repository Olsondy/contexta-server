import { describe, expect, it } from 'vitest'
import {
  generatedContentOutputSchema,
  generationInputSchema,
  lexicalOutputSchema,
} from '@/modules/content/generation/contracts'
import { validGenerationInput } from './fixtures/generation-input'

describe('content review release generation contract', () => {
  it('freezes exactly one learning purpose in the execution snapshot', () => {
    const input = validGenerationInput()
    const [purposeCode] = input.scheme.targetPurposes

    expect(input.scheme.targetPurposes).toEqual(['purpose-f63e4eb21b5509133c38c93b'])
    expect(
      generationInputSchema.safeParse({
        ...input,
        scheme: { ...input.scheme, targetPurposes: [] },
      }).success,
    ).toBe(false)
    expect(
      generationInputSchema.safeParse({
        ...input,
        scheme: { ...input.scheme, targetPurposes: [purposeCode, purposeCode] },
      }).success,
    ).toBe(false)
  })

  it('rejects the removed provider warning channel', () => {
    const lexical = lexicalOutputSchema.parse({
      schemaVersion: 'lexical-output.v1',
      pronunciationText: { ipa: '/x/', us: '/x/', uk: '/x/' },
      senses: [
        {
          senseKey: 'sense-1',
          position: 1,
          partOfSpeech: 'noun',
          definitionZh: '测试',
          definitionEn: 'test',
          usageNote: 'For tests.',
          examples: [
            {
              position: 1,
              sentence: 'A test works.',
              translationZh: '测试可用。',
              targetText: 'test',
            },
            {
              position: 2,
              sentence: 'The test passes.',
              translationZh: '测试通过。',
              targetText: 'test',
            },
          ],
        },
      ],
      relatedWords: [],
    })
    const parsed = generatedContentOutputSchema.safeParse({
      schemaVersion: 'generated-content.v1',
      lexical: { ...lexical, warnings: [] },
      exercise: { warnings: [] },
      editorialLearningPriority: null,
    })

    expect(parsed.success).toBe(false)
    if (parsed.success) return
    expect(
      parsed.error.issues.some(
        (issue) => issue.code === 'unrecognized_keys' && issue.keys.includes('warnings'),
      ),
    ).toBe(true)
  })
})
