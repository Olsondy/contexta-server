import { z } from 'zod'

export const agentIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/)

export const agentDomainKeySchema = agentIdentifierSchema
export const agentIntentKeySchema = agentIdentifierSchema
export const agentRecipeKeySchema = agentIdentifierSchema
export const agentToolKeySchema = agentIdentifierSchema
export const agentPromptOperationKeySchema = agentIdentifierSchema

export const agentIntentModes = ['query', 'generation', 'command'] as const
export const agentIntentModeSchema = z.enum(agentIntentModes)
export type AgentIntentMode = z.infer<typeof agentIntentModeSchema>

export const agentOutcomePolicies = [
  'direct_answer',
  'approved_scheme',
  'action_proposal',
  'guidance',
] as const
export const agentOutcomePolicySchema = z.enum(agentOutcomePolicies)
export type AgentOutcomePolicy = z.infer<typeof agentOutcomePolicySchema>

export const agentObjectiveStatuses = [
  'understanding',
  'clarifying',
  'awaiting_confirmation',
  'paused',
  'completed',
  'rejected',
  'failed',
] as const
export const agentObjectiveStatusSchema = z.enum(agentObjectiveStatuses)
export type AgentObjectiveStatus = z.infer<typeof agentObjectiveStatusSchema>

/**
 * Kernel view of a Conversation's frozen configuration: only the intent bindings the
 * platform needs for objective routing. Domain-specific fields are ignored here.
 */
export const frozenAgentIntentsSchema = z.object({
  intents: z
    .array(
      z.object({
        intentKey: agentIntentKeySchema,
        mode: agentIntentModeSchema,
        outcomePolicy: agentOutcomePolicySchema,
        recipeKeys: z.array(agentRecipeKeySchema).max(30),
      }),
    )
    .min(1)
    .max(50),
})

export type FrozenAgentIntents = z.infer<typeof frozenAgentIntentsSchema>
