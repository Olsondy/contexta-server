import type { LanguageModelUsage } from 'ai'
import { z } from 'zod'

const reportedDetailsSchema = z.object({ reasoning_tokens: z.number() })
const rawUsageSchema = z.object({
  completion_tokens_details: z.unknown().optional(),
  output_tokens_details: z.unknown().optional(),
})

/**
 * Tokens spent on thinking, already part of the output tokens. The OpenAI SDK reports 0 when the
 * supplier left the figure out, so a 0 counts only if the raw usage carries it.
 */
export function reportedReasoningTokens(
  usage: Partial<Pick<LanguageModelUsage, 'outputTokenDetails' | 'raw'>>,
): number | null {
  const tokens = usage.outputTokenDetails?.reasoningTokens
  if (tokens) return tokens
  const raw = rawUsageSchema.safeParse(usage.raw).data
  const reported = [raw?.completion_tokens_details, raw?.output_tokens_details].some(
    (details) => reportedDetailsSchema.safeParse(details).success,
  )
  return reported ? 0 : null
}
