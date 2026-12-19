import { z } from 'zod'

export const agentTurnArtifactKinds = [
  'text',
  'query_result',
  'word_recommendation',
  'clarification',
  'scheme',
] as const

export const agentTurnInterventions = ['none', 'input_required', 'confirmation_required'] as const

export const agentTurnPresentationSchema = z.strictObject({
  schemaVersion: z.literal('agent-turn-presentation.v1'),
  artifactKind: z.enum(agentTurnArtifactKinds),
  intervention: z.enum(agentTurnInterventions),
})

export const agentTurnStageSchema = z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('understanding') }),
  z.strictObject({ phase: z.literal('acting') }),
  z.strictObject({ phase: z.literal('failed') }),
  z.strictObject({ phase: z.literal('interrupted') }),
  z.strictObject({
    phase: z.literal('composing'),
    artifactKind: z.enum(agentTurnArtifactKinds),
    intervention: z.enum(agentTurnInterventions),
  }),
  z.strictObject({
    phase: z.literal('completed'),
    artifactKind: z.enum(agentTurnArtifactKinds),
    intervention: z.enum(agentTurnInterventions),
  }),
])

export type AgentTurnArtifactKind = (typeof agentTurnArtifactKinds)[number]
export type AgentTurnIntervention = (typeof agentTurnInterventions)[number]
export type AgentTurnPresentation = z.infer<typeof agentTurnPresentationSchema>
export type AgentTurnStage = z.infer<typeof agentTurnStageSchema>

export const textTurnPresentation = {
  schemaVersion: 'agent-turn-presentation.v1',
  artifactKind: 'text',
  intervention: 'none',
} as const satisfies AgentTurnPresentation

export const queryTurnPresentation = {
  schemaVersion: 'agent-turn-presentation.v1',
  artifactKind: 'query_result',
  intervention: 'none',
} as const satisfies AgentTurnPresentation

export const wordRecommendationTurnPresentation = {
  schemaVersion: 'agent-turn-presentation.v1',
  artifactKind: 'word_recommendation',
  intervention: 'confirmation_required',
} as const satisfies AgentTurnPresentation

export const clarificationTurnPresentation = {
  schemaVersion: 'agent-turn-presentation.v1',
  artifactKind: 'clarification',
  intervention: 'input_required',
} as const satisfies AgentTurnPresentation

export const schemeTurnPresentation = {
  schemaVersion: 'agent-turn-presentation.v1',
  artifactKind: 'scheme',
  intervention: 'confirmation_required',
} as const satisfies AgentTurnPresentation

export function completedStageFromPresentation(
  presentation: AgentTurnPresentation,
): AgentTurnStage {
  return {
    phase: 'completed',
    artifactKind: presentation.artifactKind,
    intervention: presentation.intervention,
  }
}
