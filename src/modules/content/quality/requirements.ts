import { z } from 'zod'
import type { QualityRequirements } from './contracts'

const contentRulesSchema = z
  .object({
    questionBlueprint: z.object({
      readingSingleChoice: z.number(),
      vocabularySingleChoice: z.number(),
      readingTrueFalse: z.number(),
      vocabularyTrueFalse: z.number(),
    }),
    anchorReading: z.object({ minWords: z.number(), maxWords: z.number() }),
    difficulty: z.enum(['B1', 'B2', 'C1']),
  })
  .partial()

const senseHintsSchema = z.array(z.object({ partOfSpeech: z.string().optional() }))
const partsOfSpeech = new Set([
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'pronoun',
  'interjection',
  'other',
])

/**
 * Requirements frozen in the Generation Run snapshot (`scheme.contentRules` and
 * `word.selectedSenseHints`). Content without a Run has no frozen requirements.
 */
export function qualityRequirementsFromRunSnapshot(
  contentRules: unknown,
  senseHints: unknown,
): QualityRequirements | null {
  if (!contentRules) return null
  const rules = contentRulesSchema.safeParse(contentRules)
  if (!rules.success) return null
  const hints = senseHintsSchema.safeParse(senseHints ?? [])
  return {
    questionDistribution: rules.data.questionBlueprint,
    readingLength: rules.data.anchorReading,
    difficulty: rules.data.difficulty,
    senseHintPartsOfSpeech: hints.success
      ? (hints.data
          .flatMap((hint) => (hint.partOfSpeech ? [hint.partOfSpeech] : []))
          .filter((value) =>
            partsOfSpeech.has(value),
          ) as QualityRequirements['senseHintPartsOfSpeech'])
      : undefined,
  }
}
