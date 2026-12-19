import { z } from 'zod'
import { agentQueryResultSchema } from './agent-query-result'
import { agentTurnPresentationSchema } from './agent-turn-presentation'
import type { AgentTurnModelOutput, CompiledAgentTurnRequest } from './agent-turn-prompt'

const optionalText = z.string().trim().min(1).max(2_000).optional()

export const schemeIntentFactsSchema = z.strictObject({
  targetWords: z.array(z.string().trim().min(1).max(240)).min(1).max(500).optional(),
  requestedWordCount: z.number().int().min(1).max(500).optional(),
  selectionCriteria: optionalText,
  schemeName: z.string().trim().min(1).max(120).optional(),
  schemeCode: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  goal: optionalText,
  questionsPerWord: z.number().int().min(1).max(100).optional(),
  examplesPerSense: z.number().int().min(1).max(10).optional(),
  readingMinWords: z.number().int().min(50).max(1_000).optional(),
  readingMaxWords: z.number().int().min(50).max(1_000).optional(),
  questionBlueprint: z
    .strictObject({
      readingSingleChoice: z.number().int().min(0).max(100),
      vocabularySingleChoice: z.number().int().min(0).max(100),
      readingTrueFalse: z.number().int().min(0).max(100),
      vocabularyTrueFalse: z.number().int().min(0).max(100),
    })
    .optional(),
  scenes: z.array(z.string().trim().min(1).max(120)).min(1).max(20).optional(),
  difficulty: z.enum(['B1', 'B2', 'C1']).optional(),
  analysisDepth: z.enum(['summary', 'standard', 'detailed']).optional(),
  optionalModules: z
    .array(z.enum(['morphology.v1', 'memory-strategy.v1']))
    .max(2)
    .optional(),
})

export const schemeClarificationFieldIdSchema = z.enum([
  'schemeName',
  'goal',
  'readingRange',
  'questionDistribution',
  'scenes',
  'difficulty',
  'optionalModules',
])

export const schemeClarificationSuggestionSchema = z.strictObject({
  fieldId: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/),
  value: z.string().trim().min(1).max(2_000),
  reason: z.string().trim().min(1).max(500),
})

export const schemeAgentIntentSchema = z.enum([
  'content_generate',
  'wordbook_inspect',
  'content_stats',
  'task_inspect',
  'capability_help',
  'out_of_scope',
  'unsafe_request',
  'unclear',
])

export const schemeAgentAnalysisSchema = z.strictObject({
  intent: schemeAgentIntentSchema,
  responseText: z.string().trim().min(1).max(2_000),
  facts: schemeIntentFactsSchema,
  suggestions: z.array(schemeClarificationSuggestionSchema).max(12).optional(),
  unsupportedRequests: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
})

export type SchemeIntentFacts = z.infer<typeof schemeIntentFactsSchema>
export type SchemeAgentAnalysis = z.infer<typeof schemeAgentAnalysisSchema>
export type SchemeClarificationSuggestion = z.infer<typeof schemeClarificationSuggestionSchema>

export const schemeAgentToolNames = [
  'get_content_standard',
  'list_content_capabilities',
  'get_scheme_context',
  'validate_scheme_draft',
  'create_scheme_proposal',
  'get_wordbook_summary',
  'get_content_statistics',
  'get_task_summary',
] as const
export type SchemeAgentToolName = (typeof schemeAgentToolNames)[number]

export const schemeAgentToolActivitySchema = z.strictObject({
  callId: z.string().trim().min(1).max(160).optional(),
  sequence: z.number().int().positive().optional(),
  tool: z.enum(schemeAgentToolNames),
  status: z.enum(['started', 'completed', 'failed']),
  summary: z.string().trim().min(1).max(500),
  result: z.string().trim().min(1).max(500).optional(),
  offsetMs: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})

export type SchemeAgentToolActivity = z.infer<typeof schemeAgentToolActivitySchema>

export interface SchemeAgentToolExecutor {
  execute(name: SchemeAgentToolName, input: unknown): Promise<Record<string, unknown>>
}

export type SchemeDesignAgentProviderInput = {
  message: string
  conversation: Array<{ role: 'user' | 'assistant'; content: string }>
  pendingClarification?: {
    questionSetId: string
    knownFacts: SchemeIntentFacts
    questions: Array<{
      id: z.infer<typeof schemeClarificationFieldIdSchema>
      label: string
      prompt: string
      suggestions: SchemeClarificationSuggestion[]
    }>
  }
  compiledRequest?: CompiledAgentTurnRequest
}

export const schemeAgentTraceSchema = z.strictObject({
  schemaVersion: z.literal('scheme-agent-trace.v1'),
  provider: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(160),
  requestIds: z.array(z.string().trim().min(1).max(240)).max(20),
  providerCallIds: z.array(z.uuid()).max(20).optional(),
  systemPolicyVersion: z.string().trim().min(1).max(120),
  taskPromptVersion: z.string().trim().min(1).max(120),
  repairPromptVersion: z.string().trim().min(1).max(120).optional(),
  outputSchemaVersion: z.string().trim().min(1).max(120),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/i),
  renderedPromptHash: z.string().regex(/^[a-f0-9]{64}$/i),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  costMicros: z.number().int().nonnegative().nullable(),
  latencyMs: z.number().int().nonnegative(),
})
export type SchemeAgentTrace = z.infer<typeof schemeAgentTraceSchema>

export const schemeAgentTurnTraceSchema = z.strictObject({
  schemaVersion: z.literal('scheme-agent-turn-trace.v1'),
  presentation: agentTurnPresentationSchema.optional(),
  queryResult: agentQueryResultSchema.optional(),
  providerTrace: schemeAgentTraceSchema,
  outcome: z.strictObject({
    intent: schemeAgentIntentSchema,
    result: z.enum(['clarification', 'proposal', 'response_only', 'failed']),
    facts: schemeIntentFactsSchema,
    missingFactIds: z.array(z.string().trim().min(1).max(80)).max(20),
    suggestions: z.array(schemeClarificationSuggestionSchema).max(12).optional(),
    unsupportedRequests: z.array(z.string().trim().min(1).max(500)).max(10),
  }),
  activities: z.array(schemeAgentToolActivitySchema).max(80),
})
export type SchemeAgentTurnTrace = z.infer<typeof schemeAgentTurnTraceSchema>

export type SchemeDesignAgentProviderResult = {
  analysis: SchemeAgentAnalysis
  agentTurnOutput?: AgentTurnModelOutput
  activities: SchemeAgentToolActivity[]
  provider: string
  model: string
  requestIds: string[]
  usage: {
    inputTokens: number | null
    outputTokens: number | null
    costMicros: number | null
  }
  trace: SchemeAgentTrace
}

export interface SchemeDesignAgentProvider {
  readonly kind: 'mock' | 'provider'
  readonly supportsConfigurableFacts?: true
  analyze(
    input: SchemeDesignAgentProviderInput,
    tools: SchemeAgentToolExecutor,
    signal?: AbortSignal,
    onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
  ): Promise<SchemeDesignAgentProviderResult>
}

// Compatibility aliases keep existing adapters and tests source-compatible while the
// public domain boundary moves to the explicit scheme-design role name.
export type SchemeAgentProviderInput = SchemeDesignAgentProviderInput
export type SchemeAgentProviderResult = SchemeDesignAgentProviderResult
export type SchemeAgentProvider = SchemeDesignAgentProvider
