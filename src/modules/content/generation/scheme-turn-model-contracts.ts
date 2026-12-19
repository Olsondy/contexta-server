import { z } from 'zod'

const identifierSchema = z.string().trim().min(1).max(160)

export const explicitSchemeTurnModelSelectionSchema = z.strictObject({
  schemaVersion: z.literal('scheme-turn-model-selection.v2'),
  environment: z.enum(['local', 'test', 'staging', 'production']),
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
  agentConfigurationHash: z.string().regex(/^[a-f0-9]{64}$/i),
  provider: identifierSchema,
  model: identifierSchema,
  protocol: z.enum(['openai-compatible', 'openai-responses', 'anthropic', 'mock']),
  temperatureBasisPoints: z.number().int().min(0).max(20_000).nullable(),
  timeoutMs: z.number().int().min(1_000).max(120_000),
  maxOutputTokens: z.number().int().positive(),
  maxRequests: z.number().int().min(1).max(8),
})

export type ExplicitSchemeTurnModelSelection = z.infer<
  typeof explicitSchemeTurnModelSelectionSchema
>
