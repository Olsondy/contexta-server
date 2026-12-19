import { z } from 'zod'
import type { AgentTurnModelOutput } from './agent-turn-prompt'
import { ALL_PURPOSES, purposeScopeKey } from './learning-purpose'

const lemmasSchema = z
  .array(z.string().trim().min(1).max(120))
  .min(1)
  .max(500)
  .refine(
    (words) => new Set(words.map((word) => word.toLowerCase())).size === words.length,
    '推荐词不能重复',
  )

export const wordRecommendationSchema = z.strictObject({
  schemaVersion: z.literal('word-recommendation.v1'),
  /** Learning purpose the list was recommended for; each purpose confirms its own list. */
  purpose: z.string().trim().min(1).max(80),
  words: lemmasSchema,
  /** Recommended lemmas not yet registered when recommended; registered on scheme approval. */
  unregisteredWords: z.array(z.string().trim().min(1).max(120)).max(500).default([]),
})

export function recommendedWords(
  output: AgentTurnModelOutput | undefined,
  purposeName: string,
): string[] | undefined {
  const scopeKey = purposeScopeKey(purposeName)
  const observations =
    output?.factObservations.filter(
      (item) =>
        item.factId === 'targetWords' &&
        item.kind === 'suggestion' &&
        typeof item.purpose === 'string' &&
        (item.purpose === ALL_PURPOSES || purposeScopeKey(item.purpose) === scopeKey),
    ) ?? []
  // Multiple alternative lists cannot be silently merged into one selection.
  if (observations.length !== 1) return undefined
  const parsed = lemmasSchema.safeParse(observations[0]?.value)
  return parsed.success ? parsed.data : undefined
}

export function recommendationIsConfirmed(words: readonly string[], targetWords: unknown): boolean {
  if (!Array.isArray(targetWords) || targetWords.length !== words.length) return false
  const confirmed = new Set(
    targetWords.flatMap((item: unknown) => {
      if (!item || typeof item !== 'object' || !('normalizedValue' in item)) return []
      return typeof item.normalizedValue === 'string' ? [item.normalizedValue.toLowerCase()] : []
    }),
  )
  return words.every((word) => confirmed.has(word.toLowerCase()))
}

/**
 * The last recommended list still waiting for a decision. A word list the operator confirmed after
 * the recommendation replaces it; otherwise the proposal would wait for an adoption that will never
 * come.
 */
export function outstandingRecommendedWords(
  recommendation: { words: string[]; recommendedAt: Date } | undefined,
  wordsConfirmedAt: Date | undefined,
): string[] | undefined {
  if (!recommendation) return undefined
  return wordsConfirmedAt && wordsConfirmedAt > recommendation.recommendedAt
    ? undefined
    : recommendation.words
}
