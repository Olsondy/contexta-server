import { z } from 'zod'

const identifierSchema = z.string().trim().min(1).max(160)

export const explicitContentModelSelectionSchema = z.strictObject({
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
  provider: identifierSchema,
  model: identifierSchema,
  protocol: z.enum(['openai-compatible', 'openai-responses', 'anthropic', 'cli-bridge', 'mock']),
  temperature: z.number().min(0).max(2),
  timeoutMs: z.number().int().positive().max(300_000),
  maxOutputTokens: z.number().int().positive(),
  /** Present only when the model version turns thinking off; frozen with the batch. */
  thinking: z.literal('disabled').optional(),
})

export type ExplicitContentModelSelection = z.infer<typeof explicitContentModelSelectionSchema>
