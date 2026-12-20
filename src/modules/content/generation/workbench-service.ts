import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  agentConversationFacts,
  agentConversationObjectives,
  agentConversations,
  agentMessages,
  agentProposals,
  approvedGenerationSchemes,
  contentThemes,
  generationProviderCalls,
  learningPurposes,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { agentClarificationQuestionSetSchema } from '@/modules/content/generation/agent-contracts'
import {
  type ApprovedGenerationScheme,
  approvedGenerationSchemeSchema,
} from '@/modules/content/generation/approved-scheme-contracts'
import {
  type ConversationTraceStepDto,
  type ConversationTraceTurnDto,
  listConversationTurnTraces,
} from '@/modules/content/generation/conversation-trace'
import {
  type SchemeAgentToolActivity,
  type SchemeAgentTrace,
  type SchemeAgentTurnTrace,
  schemeAgentToolActivitySchema,
  schemeAgentTraceSchema,
  schemeAgentTurnTraceSchema,
} from '@/modules/content/generation/scheme-chat-contracts'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import type { BatchAudioOptions } from '@/modules/content/tts/batch-audio-selection'
import { loadBatchAudioOptions } from '@/modules/content/tts/governance-service'
import type { ConversationTaskSummary } from './conversation-task-contracts'
import { chosenConversationTitle, conversationDisplayTitle } from './conversation-title'
import { listSelectableContentModels, type SelectableContentModel } from './execution-model-service'
import { listProductionCandidates, type ProductionCandidateDto } from './production-query'
import type { ExplicitSchemeTurnModelSelection } from './scheme-turn-model-contracts'
import {
  listSelectableSchemeTurnModels,
  type SelectableSchemeTurnModel,
} from './scheme-turn-model-service'
import { getConversationTaskSummary } from './task-center-service'
import {
  buildTurnDecisionView,
  type TurnDecisionView,
  type TurnFactRevision,
  traceStepDisplayTitle,
} from './turn-decision-view'

const readInputSchema = z.strictObject({
  schemeId: z.uuid().optional(),
  conversationId: z.uuid().optional(),
  newConversation: z.boolean().optional(),
})

export type SchemeWorkbenchApprovedSchemeDto = {
  id: string
  title: string
  intentKey: string
  schemeHash: string
  conversationId: string
  objectiveId: string
  proposalId: string
  approvedAt: string
  configuration: ApprovedGenerationScheme
  /** Today's names by purpose code and theme id; the frozen configuration keeps the names at approval. */
  currentNames: { purposes: Record<string, string>; themes: Record<string, string> }
}

export type SchemeWorkbenchConversationDto = {
  id: string
  title: string
  /** The title the operator chose; null while the conversation is named after its first message. */
  customTitle: string | null
  targetId: string | null
  configurationHash: string
  updatedAt: string
}

export type SchemeWorkbenchMessageDto = {
  id: string
  objectiveId: string
  idempotencyKey?: string
  sequence: number
  role: 'user' | 'assistant' | 'tool'
  kind: 'text' | 'activity' | 'clarification' | 'proposal_reference'
  status: 'completed' | 'interrupted'
  content: string | null
  structuredContent: Record<string, unknown> | null
  modelSelection: ExplicitSchemeTurnModelSelection | null
  modelSelectionHash: string | null
  createdAt: string
}

export type SchemeWorkbenchFactDto = {
  id: string
  objectiveId: string
  factId: string
  /** Purpose scope key for purpose-level Facts; '' for scheme-level Facts. */
  scopeKey: string
  revision: number
  state: 'suggestion' | 'confirmed' | 'rejected' | 'superseded'
  value: unknown
  confidenceBasisPoints: number | null
  createdAt: string
}

export type SchemeProviderCallDto = {
  id: string
  provider: string
  model: string
  status: 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled'
  callKind: string
  inputTokens: number | null
  outputTokens: number | null
  costMicros: number | null
  costCurrency: string | null
  latencyMs: number | null
  errorCode: string | null
  errorCategory?: string | null
  finishReason?: string | null
  responseHeadersMs?: number | null
  firstContentMs?: number | null
  startedAt?: string
}

export type SchemeWorkbenchProposalDto = {
  id: string
  objectiveId: string
  kind: 'scheme_draft' | 'clarification'
  status: 'pending' | 'applied' | 'rejected' | 'expired' | 'conflicted'
  contentHash: string
  expectedTargetVersion: string | null
  inputSummary: Record<string, unknown>
  body: Record<string, unknown>
  createdAt: string
  resolvedAt: string | null
}

export type SchemeWorkbenchObjectiveDto = {
  id: string
  sequence: number
  intentKey: string | null
  recipeKey: string | null
  status:
    | 'understanding'
    | 'clarifying'
    | 'awaiting_confirmation'
    | 'paused'
    | 'completed'
    | 'rejected'
    | 'failed'
  outcomeType: 'direct_answer' | 'approved_scheme' | 'action_proposal' | 'guidance' | null
  outcomeRef: string | null
  createdAt: string
  resolvedAt: string | null
}

export type SchemeAgentTurnDto = {
  id: string
  assistantMessageId?: string | null
  providerTurnId?: string
  sequence: number
  userText: string
  assistantText: string | null
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'trace_incomplete'
  startedAt: string
  activities: SchemeAgentToolActivity[]
  trace: SchemeAgentTurnTrace | null
  legacyProviderTrace: SchemeAgentTrace | null
  knownFacts: Record<string, unknown>
  missingFactIds: string[]
  modelSelection: ExplicitSchemeTurnModelSelection | null
  providerCalls?: SchemeProviderCallDto[]
  traceVersion?: 'persistent' | 'legacy'
  completeness?: 'complete' | 'truncated' | 'purged' | 'legacy_incomplete'
  contextSummary?: string
  steps?: Array<ConversationTraceStepDto & { displayTitle: string }>
  /** The stored user message of a persistent Turn, for jumping back to the conversation. */
  userMessageId?: string
  /** Decision view of a persistent Turn, derived on the server from persisted facts. */
  decision?: TurnDecisionView
}

export type SchemeWorkbenchDto = {
  mode: 'content_operations'
  tasks: ConversationTaskSummary
  canWrite: boolean
  canApprove: boolean
  canViewModelCalls: boolean
  models: SelectableSchemeTurnModel[]
  /** Model of the actor's most recent Turn in any conversation, for a new conversation's default. */
  lastUsedModelVersionId: string | null
  executionModels: SelectableContentModel[]
  audioOptions: BatchAudioOptions | null
  productionCandidates: ProductionCandidateDto[]
  schemes: SchemeWorkbenchApprovedSchemeDto[]
  conversations: SchemeWorkbenchConversationDto[]
  selectedScheme: SchemeWorkbenchApprovedSchemeDto | null
  selectedConversation: SchemeWorkbenchConversationDto | null
  objectives: SchemeWorkbenchObjectiveDto[]
  facts: SchemeWorkbenchFactDto[]
  messages: SchemeWorkbenchMessageDto[]
  agentTurns: SchemeAgentTurnDto[]
  proposals: SchemeWorkbenchProposalDto[]
}

export function agentTurnsFromMessages(
  messages: SchemeWorkbenchMessageDto[],
  providerCallsByTurnId = new Map<string, SchemeProviderCallDto[]>(),
): SchemeAgentTurnDto[] {
  const turns: SchemeAgentTurnDto[] = []
  let current: SchemeAgentTurnDto | null = null
  for (const message of messages) {
    if (message.role === 'user' && message.kind === 'text' && message.content) {
      current = {
        id: message.id,
        providerTurnId: message.idempotencyKey,
        sequence: turns.length + 1,
        userText: message.content,
        assistantText: null,
        status: 'completed',
        startedAt: message.createdAt,
        activities: [],
        trace: null,
        legacyProviderTrace: null,
        knownFacts: {},
        missingFactIds: [],
        modelSelection: message.modelSelection,
        providerCalls: message.idempotencyKey
          ? (providerCallsByTurnId.get(message.idempotencyKey) ?? [])
          : [],
      }
      turns.push(current)
      continue
    }
    if (!current) continue
    if (message.kind === 'activity') {
      const activity = schemeAgentToolActivitySchema.safeParse(message.structuredContent)
      if (activity.success) current.activities.push(activity.data)
      continue
    }
    if (message.kind === 'clarification' && message.role === 'assistant') {
      const questionSet = agentClarificationQuestionSetSchema.safeParse(message.structuredContent)
      if (questionSet.success) {
        current.knownFacts = questionSet.data.knownFacts ?? {}
        current.missingFactIds = questionSet.data.questions.map((question) => question.id)
      }
      continue
    }
    if (message.kind !== 'text' || message.role !== 'assistant') continue
    current.assistantMessageId = message.id
    current.assistantText = message.content
    current.status = message.status
    const trace = schemeAgentTurnTraceSchema.safeParse(message.structuredContent)
    if (trace.success) {
      current.trace = trace.data
      current.activities = trace.data.activities
      current.knownFacts = trace.data.outcome.facts
      current.missingFactIds = trace.data.outcome.missingFactIds
      continue
    }
    const legacyTrace = schemeAgentTraceSchema.safeParse(message.structuredContent)
    if (legacyTrace.success) current.legacyProviderTrace = legacyTrace.data
  }
  return turns
}

/** Provider calls grouped by the Turn they served; persistent Turns use their trace ID. */
function providerCallsByTurn(rows: ReadonlyArray<typeof generationProviderCalls.$inferSelect>) {
  const byTurn = new Map<string, SchemeProviderCallDto[]>()
  for (const call of rows) {
    if (!call.turnId) continue
    const values = byTurn.get(call.turnId) ?? []
    values.push({
      id: call.id,
      provider: call.provider,
      model: call.model,
      status: call.status,
      callKind: call.callKind,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      costMicros: call.costMicros,
      costCurrency: call.costCurrency,
      latencyMs: call.latencyMs,
      errorCode: call.errorCode,
      errorCategory: call.errorCategory,
      finishReason: call.finishReason,
      responseHeadersMs: call.responseHeadersMs,
      firstContentMs: call.firstContentMs,
      startedAt: call.startedAt.toISOString(),
    })
    byTurn.set(call.turnId, values)
  }
  return byTurn
}

type FactRevisionRow = {
  factId: string
  scopeKey: string
  revision: number
  state: TurnFactRevision['state']
  value: unknown
  sourceMessageId: string
}

/** Fact revisions each Turn wrote, with the value each one replaced. */
function factRevisionsByUserMessage(rows: readonly FactRevisionRow[]) {
  const byRevision = new Map(
    rows.map((row) => [`${row.scopeKey}:${row.factId}:${row.revision}`, row]),
  )
  const byMessage = new Map<string, TurnFactRevision[]>()
  for (const row of rows) {
    const previous = `${row.scopeKey}:${row.factId}:${row.revision - 1}`
    const values = byMessage.get(row.sourceMessageId) ?? []
    values.push({
      factId: row.factId,
      scopeKey: row.scopeKey,
      state: row.state,
      value: row.value,
      ...(byRevision.has(previous)
        ? {
            previousValue: byRevision.get(previous)?.value,
            previousState: byRevision.get(previous)?.state,
          }
        : {}),
    })
    byMessage.set(row.sourceMessageId, values)
  }
  return byMessage
}

function mergePersistentTurns(
  legacyTurns: SchemeAgentTurnDto[],
  persistentTurns: ConversationTraceTurnDto[],
  providerCallsByTurnId: Map<string, SchemeProviderCallDto[]>,
  messages: SchemeWorkbenchMessageDto[],
  factRows: readonly FactRevisionRow[] = [],
  canViewModelCalls = false,
): SchemeAgentTurnDto[] {
  const factsByMessage = factRevisionsByUserMessage(factRows)
  const persistentUserIds = new Set(persistentTurns.map((turn) => turn.userMessageId))
  const modelSelections = new Map(messages.map((message) => [message.id, message.modelSelection]))
  const structured = new Map(messages.map((message) => [message.id, message.structuredContent]))
  const merged: SchemeAgentTurnDto[] = [
    ...legacyTurns
      .filter((turn) => !persistentUserIds.has(turn.id))
      .map((turn) => ({
        ...turn,
        traceVersion: 'legacy' as const,
        completeness: 'legacy_incomplete' as const,
      })),
    ...persistentTurns.map((turn): SchemeAgentTurnDto => {
      const assistantTrace = turn.assistantMessageId
        ? schemeAgentTurnTraceSchema.safeParse(structured.get(turn.assistantMessageId))
        : null
      const failureStep = [...turn.steps]
        .reverse()
        .find((step) => step.kind === 'failure' || step.status === 'failed')
      let generationIndex = 0
      return {
        id: turn.id,
        assistantMessageId: turn.assistantMessageId,
        providerTurnId: turn.id,
        sequence: turn.sequence,
        userText: turn.userText,
        assistantText: turn.assistantText,
        status: turn.status,
        startedAt: turn.startedAt,
        activities: [],
        trace: null,
        legacyProviderTrace: null,
        knownFacts: {},
        missingFactIds: [],
        modelSelection: modelSelections.get(turn.userMessageId) ?? null,
        providerCalls: providerCallsByTurnId.get(turn.id) ?? [],
        traceVersion: 'persistent',
        completeness: turn.completeness,
        contextSummary: turn.contextSummary,
        steps: turn.steps.map((step) => ({
          ...step,
          displayTitle: traceStepDisplayTitle(
            step,
            step.kind === 'assistant_generation' ? ++generationIndex : null,
          ),
        })),
        userMessageId: turn.userMessageId,
        decision: buildTurnDecisionView({
          status: turn.status,
          outcome: assistantTrace?.success ? assistantTrace.data.outcome : null,
          presentation: assistantTrace?.success ? (assistantTrace.data.presentation ?? null) : null,
          failureSummary: failureStep?.summary ?? null,
          toolSteps: turn.toolSteps,
          factRevisions: factsByMessage.get(turn.userMessageId) ?? [],
          repairSummaries: turn.steps
            .filter((step) => step.kind === 'repair')
            .map((step) => step.summary),
          providerCalls: canViewModelCalls
            ? (providerCallsByTurnId.get(turn.id) ?? []).map((call) => ({
                ...call,
                stepId: turn.steps.find((step) => step.providerCallId === call.id)?.id ?? null,
              }))
            : undefined,
        }),
      }
    }),
  ].sort((left, right) => left.startedAt.localeCompare(right.startedAt))
  return merged.map((turn, index) => ({ ...turn, sequence: index + 1 }))
}

function assertRead(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容方案', 'INSUFFICIENT_PERMISSION')
  }
}

export async function getSchemeWorkbench(
  rawInput: unknown,
  actor: ContentActor,
): Promise<SchemeWorkbenchDto> {
  assertRead(actor)
  const parsed = readInputSchema.safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('工作台目标参数不正确', 'VALIDATION_FAILED')
  const environment = getServerEnvironment()
  const canViewModelCalls = hasAdminPermission(actor.role, { generationConfig: ['read'] })
  const canApprove = hasAdminPermission(actor.role, { content: ['approve'] })
  const [executionModels, candidateResult, audioOptions] = await Promise.all([
    listSelectableContentModels(actor),
    listProductionCandidates({ query: '', revisionStatus: 'all', runStatus: 'all' }, actor),
    canApprove ? loadBatchAudioOptions(environment.APP_ENV, actor) : Promise.resolve(null),
  ])
  // Base words have no source. Ownership and reuse are decided by the proposal's exact theme.
  const productionCandidates = candidateResult.items.filter((item) => !item.archivedAt)
  const workbench: SchemeWorkbenchDto = await db.transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read`)
    const [conversationRows, approvedRows, models, [lastUsedModel]] = await Promise.all([
      tx
        .select()
        .from(agentConversations)
        .where(
          and(
            eq(agentConversations.mode, 'content_operations'),
            isNull(agentConversations.archivedAt),
          ),
        )
        .orderBy(desc(agentConversations.updatedAt))
        .limit(50),
      tx
        .select()
        .from(approvedGenerationSchemes)
        .orderBy(desc(approvedGenerationSchemes.approvedAt))
        .limit(100),
      listSelectableSchemeTurnModels(environment.APP_ENV, actor, tx),
      tx
        .select({ modelVersionId: agentMessages.modelVersionId })
        .from(agentMessages)
        .innerJoin(agentConversations, eq(agentConversations.id, agentMessages.conversationId))
        .where(
          and(
            eq(agentConversations.createdByAdminUserId, actor.adminUserId),
            isNotNull(agentMessages.modelVersionId),
          ),
        )
        .orderBy(desc(agentMessages.createdAt))
        .limit(1),
    ])
    const untitledIds = conversationRows.flatMap((conversation) =>
      chosenConversationTitle(conversation.title) ? [] : [conversation.id],
    )
    const firstMessageRows = untitledIds.length
      ? await tx
          .selectDistinctOn([agentMessages.conversationId], {
            conversationId: agentMessages.conversationId,
            content: agentMessages.content,
          })
          .from(agentMessages)
          .where(
            and(
              inArray(agentMessages.conversationId, untitledIds),
              eq(agentMessages.role, 'user'),
              eq(agentMessages.kind, 'text'),
            ),
          )
          .orderBy(agentMessages.conversationId, asc(agentMessages.sequence))
      : []
    const firstMessages = new Map(firstMessageRows.map((row) => [row.conversationId, row.content]))
    const allConversations = conversationRows.map(
      (conversation): SchemeWorkbenchConversationDto => ({
        id: conversation.id,
        title: conversationDisplayTitle(conversation.title, firstMessages.get(conversation.id)),
        customTitle: chosenConversationTitle(conversation.title),
        targetId: conversation.targetId,
        configurationHash: conversation.agentConfigurationHash,
        updatedAt: conversation.updatedAt.toISOString(),
      }),
    )
    const configurations = approvedRows.flatMap((row) => {
      const configuration = approvedGenerationSchemeSchema.safeParse(row.configuration)
      if (!configuration.success || configuration.data.compilation.schemeHash !== row.schemeHash) {
        return []
      }
      return [{ row, configuration }]
    })
    const frozenPurposes = configurations.flatMap(
      ({ configuration }) => configuration.data.contentSpec.purposes,
    )
    const purposeCodes = [...new Set(frozenPurposes.map((purpose) => purpose.code))]
    const themeIds = [
      ...new Set(
        frozenPurposes.flatMap((purpose) => (purpose.theme ? [purpose.theme.themeId] : [])),
      ),
    ]
    const [purposeNameRows, themeNameRows] = await Promise.all([
      purposeCodes.length
        ? tx
            .select({ code: learningPurposes.code, name: learningPurposes.name })
            .from(learningPurposes)
            .where(inArray(learningPurposes.code, purposeCodes))
        : [],
      themeIds.length
        ? tx
            .select({ id: contentThemes.id, name: contentThemes.name })
            .from(contentThemes)
            .where(inArray(contentThemes.id, themeIds))
        : [],
    ])
    const purposeNames = new Map(purposeNameRows.map((row) => [row.code, row.name]))
    const themeNames = new Map(themeNameRows.map((row) => [row.id, row.name]))
    const schemes = configurations.map(
      ({ row, configuration }): SchemeWorkbenchApprovedSchemeDto => {
        const purposes = configuration.data.contentSpec.purposes
        return {
          id: row.id,
          title: row.title,
          intentKey: row.intentKey,
          schemeHash: row.schemeHash,
          conversationId: row.conversationId,
          objectiveId: row.objectiveId,
          proposalId: row.proposalId,
          approvedAt: row.approvedAt.toISOString(),
          configuration: configuration.data,
          currentNames: {
            purposes: Object.fromEntries(
              purposes.flatMap(({ code }) => {
                const name = purposeNames.get(code)
                return name ? [[code, name]] : []
              }),
            ),
            themes: Object.fromEntries(
              purposes.flatMap(({ theme }) => {
                const name = theme && themeNames.get(theme.themeId)
                return theme && name ? [[theme.themeId, name]] : []
              }),
            ),
          },
        }
      },
    )
    const conversations = allConversations
    const requestedScheme = parsed.data.schemeId
      ? (schemes.find((item) => item.id === parsed.data.schemeId) ?? null)
      : null
    if (parsed.data.schemeId && !requestedScheme) {
      throw new ContentServiceError('Approved Scheme 不存在', 'NOT_FOUND')
    }
    const selectedConversation = parsed.data.newConversation
      ? null
      : parsed.data.conversationId
        ? (allConversations.find((item) => item.id === parsed.data.conversationId) ?? null)
        : requestedScheme
          ? (allConversations.find((item) => item.id === requestedScheme.conversationId) ?? null)
          : (conversations[0] ??
            allConversations.find((item) => item.id === schemes[0]?.conversationId) ??
            null)
    if (parsed.data.conversationId && !selectedConversation) {
      throw new ContentServiceError('会话不存在或已归档，请重新选择', 'NOT_FOUND')
    }
    const selectedScheme =
      requestedScheme ??
      schemes.find((item) => item.conversationId === selectedConversation?.id) ??
      null
    const [objectiveRows, messageRows, proposalRows, factRows, providerCallRows] =
      selectedConversation
        ? await Promise.all([
            tx
              .select()
              .from(agentConversationObjectives)
              .where(eq(agentConversationObjectives.conversationId, selectedConversation.id))
              .orderBy(asc(agentConversationObjectives.sequence)),
            tx
              .select()
              .from(agentMessages)
              .where(eq(agentMessages.conversationId, selectedConversation.id))
              .orderBy(asc(agentMessages.sequence)),
            tx
              .select()
              .from(agentProposals)
              .where(eq(agentProposals.conversationId, selectedConversation.id))
              .orderBy(asc(agentProposals.createdAt)),
            tx
              .select()
              .from(agentConversationFacts)
              .where(eq(agentConversationFacts.conversationId, selectedConversation.id))
              .orderBy(asc(agentConversationFacts.createdAt)),
            canViewModelCalls
              ? tx
                  .select()
                  .from(generationProviderCalls)
                  .where(eq(generationProviderCalls.conversationId, selectedConversation.id))
                  .orderBy(asc(generationProviderCalls.startedAt))
              : Promise.resolve([]),
          ])
        : [[], [], [], [], []]
    const messages = messageRows.map(
      (message): SchemeWorkbenchMessageDto => ({
        id: message.id,
        objectiveId: message.objectiveId,
        idempotencyKey: message.idempotencyKey,
        sequence: message.sequence,
        role: message.role,
        kind: message.kind,
        status: message.status,
        content: message.content,
        structuredContent: message.structuredContent,
        modelSelection: message.modelSelection,
        modelSelectionHash: message.modelSelectionHash,
        createdAt: message.createdAt.toISOString(),
      }),
    )
    const providerCallsByTurnId = providerCallsByTurn(providerCallRows)
    const latestFacts = new Map<string, (typeof factRows)[number]>()
    for (const fact of factRows) {
      latestFacts.set(`${fact.objectiveId}:${fact.scopeKey}:${fact.factId}`, fact)
    }
    return {
      mode: 'content_operations',
      tasks: { total: 0, batches: [] },
      canWrite: hasAdminPermission(actor.role, { content: ['update'] }),
      canApprove,
      canViewModelCalls,
      models,
      lastUsedModelVersionId: lastUsedModel?.modelVersionId ?? null,
      executionModels,
      audioOptions,
      productionCandidates,
      schemes,
      conversations,
      selectedScheme,
      selectedConversation,
      objectives: objectiveRows.map((objective) => ({
        id: objective.id,
        sequence: objective.sequence,
        intentKey: objective.intentKey,
        recipeKey: objective.recipeKey,
        status: objective.status,
        outcomeType: objective.outcomeType,
        outcomeRef: objective.outcomeRef,
        createdAt: objective.createdAt.toISOString(),
        resolvedAt: objective.resolvedAt?.toISOString() ?? null,
      })),
      facts: [...latestFacts.values()].map((fact) => ({
        id: fact.id,
        objectiveId: fact.objectiveId,
        factId: fact.factId,
        scopeKey: fact.scopeKey,
        revision: fact.revision,
        state: fact.state,
        value: fact.value,
        confidenceBasisPoints: fact.confidenceBasisPoints,
        createdAt: fact.createdAt.toISOString(),
      })),
      messages,
      agentTurns: agentTurnsFromMessages(messages, providerCallsByTurnId),
      proposals: proposalRows.map((proposal) => ({
        id: proposal.id,
        objectiveId: proposal.objectiveId,
        kind: proposal.kind,
        status: proposal.status,
        contentHash: proposal.contentHash,
        expectedTargetVersion: proposal.expectedTargetVersion,
        inputSummary: proposal.inputSummary,
        body: proposal.body,
        createdAt: proposal.createdAt.toISOString(),
        resolvedAt: proposal.resolvedAt?.toISOString() ?? null,
      })),
    }
  })
  if (!workbench.selectedConversation) return workbench
  const persistentTurns = await listConversationTurnTraces(workbench.selectedConversation.id, actor)
  const factRows = await db
    .select({
      factId: agentConversationFacts.factId,
      scopeKey: agentConversationFacts.scopeKey,
      revision: agentConversationFacts.revision,
      state: agentConversationFacts.state,
      value: agentConversationFacts.value,
      sourceMessageId: agentConversationFacts.sourceMessageId,
    })
    .from(agentConversationFacts)
    .where(eq(agentConversationFacts.conversationId, workbench.selectedConversation.id))
  const providerCallRows = workbench.canViewModelCalls
    ? await db
        .select()
        .from(generationProviderCalls)
        .where(eq(generationProviderCalls.conversationId, workbench.selectedConversation.id))
        .orderBy(asc(generationProviderCalls.startedAt))
    : []
  return {
    ...workbench,
    tasks: await getConversationTaskSummary(workbench.selectedConversation.id, actor),
    agentTurns: mergePersistentTurns(
      workbench.agentTurns,
      persistentTurns,
      providerCallsByTurn(providerCallRows),
      workbench.messages,
      factRows,
      workbench.canViewModelCalls,
    ),
  }
}
