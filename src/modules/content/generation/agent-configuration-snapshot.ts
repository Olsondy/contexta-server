import { z } from 'zod'
import {
  agentIntentModeSchema,
  agentOutcomePolicySchema,
  agentPromptOperationKeySchema,
  agentRecipeKeySchema,
} from '@/modules/agent/platform-contracts'
import {
  agentProfileVersionBodySchema,
  agentPromptPackOperationsSchema,
  clarificationStrategyVersionBodySchema,
} from './agent-configuration-contracts'
import { agentToolNames } from './agent-contracts'
import {
  CONTENT_OPERATIONS_DEFINITION_VERSION,
  CONTENT_OPERATIONS_DOMAIN_KEY,
} from './content-operations-keys'
import { frozenVocabularyTrainingRecipeConfigurationSchema } from './tts-capabilities'

// Pure schemas shared with client components; keep hashing and resolution out of this module.

export const AGENT_RESOLVED_CONFIGURATION_SCHEMA_VERSION =
  'agent-resolved-configuration.v1' as const

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

const copyVersionRefSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  versionId: z.uuid().nullable(),
  version: z.number().int().positive().nullable(),
  contentHash: sha256Schema.nullable(),
})

export const agentResolvedConfigurationSchema = z.strictObject({
  schemaVersion: z.literal(AGENT_RESOLVED_CONFIGURATION_SCHEMA_VERSION),
  domainKey: z.literal(CONTENT_OPERATIONS_DOMAIN_KEY),
  definition: z.strictObject({
    version: z.literal(CONTENT_OPERATIONS_DEFINITION_VERSION),
    hash: sha256Schema,
  }),
  copyVersions: z.array(copyVersionRefSchema).min(1).max(50),
  policy: z.strictObject({
    platformPolicy: z.strictObject({ version: z.string().min(1), hash: sha256Schema }),
    domainPolicy: z.strictObject({ version: z.string().min(1), hash: sha256Schema }),
  }),
  profile: agentProfileVersionBodySchema,
  intents: z
    .array(
      z.strictObject({
        intentKey: z.string().min(1).max(120),
        mode: agentIntentModeSchema,
        outcomePolicy: agentOutcomePolicySchema,
        allowedToolKeys: z.array(z.enum(agentToolNames)).max(agentToolNames.length),
        promptOperationKeys: z.array(agentPromptOperationKeySchema).min(1).max(30),
        recipeKeys: z.array(agentRecipeKeySchema).max(30),
      }),
    )
    .min(1)
    .max(50),
  recipes: z
    .array(
      z.strictObject({
        recipeKey: agentRecipeKeySchema,
        intentKey: z.string().min(1).max(120),
        promptOperationKeys: z.array(agentPromptOperationKeySchema).min(1).max(30),
        strategy: clarificationStrategyVersionBodySchema,
        configuration: frozenVocabularyTrainingRecipeConfigurationSchema,
      }),
    )
    .min(1)
    .max(30),
  promptOperations: agentPromptPackOperationsSchema,
})

export type AgentResolvedConfiguration = z.infer<typeof agentResolvedConfigurationSchema>

/** Compact reference frozen into downstream artifacts such as the Approved Scheme. */
export const agentConfigurationRefSchema = z.strictObject({
  schemaVersion: z.literal('agent-configuration-ref.v1'),
  configurationHash: sha256Schema,
  definition: agentResolvedConfigurationSchema.shape.definition,
  copyVersions: agentResolvedConfigurationSchema.shape.copyVersions,
  platformPolicy: agentResolvedConfigurationSchema.shape.policy.shape.platformPolicy,
  domainPolicy: agentResolvedConfigurationSchema.shape.policy.shape.domainPolicy,
})

export type AgentConfigurationRef = z.infer<typeof agentConfigurationRefSchema>
