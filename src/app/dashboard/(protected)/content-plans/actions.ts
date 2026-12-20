'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  renameAgentConversation,
  resolveAgentProposal,
  setAgentConversationArchived,
} from '@/modules/content/generation/agent-facts'
import { approveGenerationSchemeProposal } from '@/modules/content/generation/approved-scheme-service'
import { submitConfigurableClarificationAnswers } from '@/modules/content/generation/configurable-scheme-agent-service'
import {
  type ConversationTraceStepDetailDto,
  getConversationTraceStepDetail,
  getConversationTurnSettlement,
} from '@/modules/content/generation/conversation-trace'
import { contentOperationsErrorMessage } from '@/modules/content/generation/operator-presentation'
import { resolveExplicitSchemeTurnModel } from '@/modules/content/generation/scheme-turn-model-service'
import { getConversationArtifactBatch } from '@/modules/content/generation/task-center-service'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'

export type ContentPlanActionState = {
  success?: string
  error?: string
  fieldErrors?: Record<string, string[]>
  schemeId?: string
  conversationId?: string
  proposalId?: string
  batchId?: string
  clearConversation?: boolean
  /** Set when the answers left the scheme incomplete: the assistant continues from this message. */
  continueFromMessageId?: string
}

async function actor(): Promise<ContentActor> {
  const session = await requireAdminPermission({ content: ['update'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

async function readActor(): Promise<ContentActor> {
  const session = await requireAdminPermission({ content: ['read'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

export type TraceStepDetailActionState = {
  detail?: ConversationTraceStepDetailDto
  error?: string
}

export async function getTraceStepDetailAction(input: {
  conversationId: string
  stepId: string
}): Promise<TraceStepDetailActionState> {
  try {
    return { detail: await getConversationTraceStepDetail(input, await readActor()) }
  } catch (error) {
    return actionError(error)
  }
}

function actionError(error: unknown): ContentPlanActionState {
  unstable_rethrow(error)
  if (error instanceof ContentServiceError) {
    if (
      error.message === '该对话模型当前不能用于内容生成，请切换到支持内容生成的模型并重新生成方案'
    ) {
      return { error: error.message }
    }
    return { error: contentOperationsErrorMessage(error.code), fieldErrors: error.fieldErrors }
  }
  return { error: '操作暂时不可用，请刷新后重试。' }
}

function refreshContentPlans() {
  revalidatePath('/dashboard/content-plans')
  revalidatePath('/dashboard/tasks')
}

export async function submitClarificationAnswersAction(input: {
  conversationId: string
  questionSetId: string
  idempotencyKey: string
  answers: Record<string, string>
  modelVersionId: string
}): Promise<ContentPlanActionState> {
  try {
    const currentActor = await actor()
    const { modelVersionId, ...answers } = input
    const model = await resolveExplicitSchemeTurnModel({
      environment: getServerEnvironment().APP_ENV,
      conversationId: input.conversationId,
      modelVersionId,
    })
    const result = await submitConfigurableClarificationAnswers(
      { ...answers, modelSelection: model.selection },
      currentActor,
    )
    refreshContentPlans()
    return result.proposal
      ? {
          success: '内容要求已补齐，请核对方案后决定是否创建任务',
          proposalId: result.proposal.id,
        }
      : { continueFromMessageId: result.answerMessageId }
  } catch (error) {
    return actionError(error)
  }
}

export async function applySchemeProposalAction(input: {
  proposalId: string
  expectedContentHash: string
  expectedTargetVersion?: string
  contentModelVersionId?: string
  title: string
  purposes: Array<{
    purposeCode: string
    createPurpose: boolean
    existingWordbookId?: string
    declineExistingWordbook?: true
    name: string
    titleEn: string
    selection:
      | { mode: 'explicit_words'; lemmas: string[] }
      | { mode: 'select_by_criteria'; wordIds: string[] }
    theme?:
      | { mode: 'existing'; themeId: string; expectedScopeRevisionId: string }
      | { mode: 'new'; name: string }
    regenerateWordIds: string[]
  }>
  audioSelection: import('@/modules/content/tts/batch-audio-selection').BatchAudioSelection
}): Promise<ContentPlanActionState> {
  try {
    const approved = await approveGenerationSchemeProposal(input, await actor())
    refreshContentPlans()
    return {
      success: approved.result.execution.runs.length
        ? `已创建 ${approved.result.execution.runs.length} 个生成任务，可前往任务中心查看进度`
        : '方案已确认，词条均复用已批准内容，没有新的生成任务',
      proposalId: approved.proposal.id,
      schemeId: approved.result.id,
      batchId: approved.result.execution.batch.id,
    }
  } catch (error) {
    refreshContentPlans()
    return actionError(error)
  }
}

export async function rejectSchemeProposalAction(
  proposalId: string,
): Promise<ContentPlanActionState> {
  try {
    await resolveAgentProposal(proposalId, 'rejected', await actor())
    refreshContentPlans()
    return { success: '已放弃此方案，之前确认的内容要求仍然保留', proposalId }
  } catch (error) {
    refreshContentPlans()
    return actionError(error)
  }
}

export async function archiveSchemeConversationAction(
  conversationId: string,
): Promise<ContentPlanActionState> {
  try {
    await setAgentConversationArchived(conversationId, true, await actor())
    refreshContentPlans()
    return { success: '会话已归档', clearConversation: true }
  } catch (error) {
    return actionError(error)
  }
}

export async function renameSchemeConversationAction(input: {
  conversationId: string
  title: string
}): Promise<ContentPlanActionState> {
  try {
    await renameAgentConversation(input, await actor())
    revalidatePath('/dashboard/content-plans')
    return { conversationId: input.conversationId }
  } catch (error) {
    return actionError(error)
  }
}

export async function getConversationArtifactBatchAction(schemeId: string) {
  try {
    return { batch: await getConversationArtifactBatch(schemeId, await readActor()) }
  } catch (error) {
    return { error: actionError(error).error ?? '产物状态更新失败，请重试。' }
  }
}

export async function getConversationTurnSettlementAction(input: {
  turnId: string
  conversationId?: string
}) {
  try {
    return await getConversationTurnSettlement(input, await readActor())
  } catch (error) {
    return { state: 'unavailable' as const, error: actionError(error).error }
  }
}
