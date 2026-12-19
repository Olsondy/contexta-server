import { z } from 'zod'
import type { ContentActor } from '../service'
import { ContentServiceError } from '../service'
import type {
  agentClarificationAnswerSetSchema,
  agentClarificationQuestionSetSchema,
} from './agent-contracts'
import { createAgentConversation } from './agent-facts'
import { prepareConfigurableSchemeAgentTurn } from './configurable-scheme-agent-service'
import { resolveCurrentAgentConfiguration } from './conversation-configuration'
import type {
  SchemeAgentToolActivity,
  SchemeAgentTurnTrace,
  SchemeDesignAgentProvider,
} from './scheme-chat-contracts'

export type SchemeClarificationQuestionSet = z.infer<typeof agentClarificationQuestionSetSchema>
export type SchemeClarificationAnswerSet = z.infer<typeof agentClarificationAnswerSetSchema>

export type SchemeProposalDifference = {
  path: string
  label: string
  before: string
  after: string
}

export type SchemeProposalSummary = {
  title: string
  summary: string
  differences: SchemeProposalDifference[]
  validationIssues: Array<{ path: string; message: string }>
  impact: string[]
  targetVersion: string
}

const createConversationInputSchema = z.strictObject({})

export async function createSchemeAgentConversation(rawInput: unknown, actor: ContentActor) {
  const parsed = createConversationInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('新建方案会话的参数不正确', 'VALIDATION_FAILED')
  }
  const agentConfiguration = await resolveCurrentAgentConfiguration()
  return createAgentConversation(
    {
      mode: 'content_operations',
      title: '内容运营会话',
    },
    actor,
    { agentConfiguration },
  )
}

export async function prepareIntelligentSchemeAgentTurn(
  rawInput: unknown,
  actor: ContentActor,
  provider: SchemeDesignAgentProvider,
  signal?: AbortSignal,
  onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
  onObjective?: (objectiveId: string) => Promise<void> | void,
): Promise<{
  responseText: string
  activitySummary: string
  activities: SchemeAgentToolActivity[]
  objectiveId: string
  questionSetId?: string
  proposalId?: string
  trace?: SchemeAgentTurnTrace
}> {
  if (!provider.supportsConfigurableFacts) {
    throw new ContentServiceError('当前方案模型不支持 agent-turn-output.v1', 'INVALID_STATE')
  }
  return prepareConfigurableSchemeAgentTurn(
    rawInput,
    actor,
    provider,
    signal,
    onActivity,
    onObjective,
  )
}
