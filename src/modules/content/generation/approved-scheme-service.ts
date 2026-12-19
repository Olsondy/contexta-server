import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversationFacts,
  agentConversationObjectives,
  agentConversations,
  agentMessages,
  approvedGenerationSchemes,
  words,
} from '@/db/schema'
import type { DbHandle, DbTransaction } from '@/modules/audit/service'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  appendAgentMessage,
  applyAgentProposal,
  createAgentProposal,
} from '@/modules/content/generation/agent-facts'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import {
  createContentTheme,
  getContentTheme,
  lockThemeForNewUse,
} from '@/modules/content/theme-service'
import { normalizeLemma } from '@/modules/content/word-rules'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'
import {
  type WordbookReference,
  wordbookReferenceSchema,
  wordReferenceSchema,
} from './agent-configuration-contracts'
import { agentConfigurationPromptVersionId } from './agent-configuration-resolver'
import {
  approvedSchemeProposalBodySchema,
  compileApprovedGenerationScheme,
  purposeContextCollision,
} from './approved-scheme'
import {
  createGenerationBatchFromSchemeApproval,
  type SchemeApprovalPurposePlan,
} from './batch-service'
import {
  nestConfirmedFacts,
  purposeScopeKey,
  scopedFacts,
  withScopedFacts,
} from './clarification-strategy-runtime'
import { conversationRecipe, readObjectiveConfiguration } from './conversation-configuration'
import { getConversationFactState } from './conversation-fact-service'
import { DEFAULT_GENERATION_MAX_TOTAL_TOKENS } from './execution-limits'
import { resolveExplicitContentModelSelection } from './execution-model-service'
import { resolveLearningPurpose } from './learning-purpose-resolver'
import {
  findActiveMemberWordIds,
  findLearningPurpose,
  findReusableWordIds,
  findWordbookForJoining,
  findWordbookHoldingWords,
} from './learning-purpose-service'
import {
  type approvedSelectionSchema,
  approveGenerationSchemeSchema,
} from './scheme-approval-contracts'
import { resolveSchemeProposalTitle } from './scheme-title'
import { stableGenerationHash } from './stable-hash'
import { recommendationIsConfirmed, wordRecommendationSchema } from './word-recommendation'
import { registerSchemeWords, type SelectionProvenance } from './word-registration'

/** Returns whether a purpose's confirmed words are the operator-adopted Agent recommendation. */
async function assertWordRecommendationConfirmed(
  conversationId: string,
  objectiveId: string,
  purposeName: string,
  targetWords: unknown,
  handle: DbHandle = db,
): Promise<boolean> {
  const messages = await handle
    .select({ content: agentMessages.structuredContent })
    .from(agentMessages)
    .where(
      and(
        eq(agentMessages.conversationId, conversationId),
        eq(agentMessages.objectiveId, objectiveId),
        eq(agentMessages.role, 'assistant'),
        eq(agentMessages.kind, 'clarification'),
      ),
    )
    .orderBy(desc(agentMessages.sequence))
  const scopeKey = purposeScopeKey(purposeName)
  for (const message of messages) {
    const recommendation = wordRecommendationSchema.safeParse(message.content)
    if (!recommendation.success || purposeScopeKey(recommendation.data.purpose) !== scopeKey) {
      continue
    }
    if (!recommendationIsConfirmed(recommendation.data.words, targetWords)) {
      throw new ContentServiceError(
        `请先确认“${purposeName}”的完整推荐词表，再确认生成方案`,
        'INVALID_STATE',
      )
    }
    return true
  }
  return false
}

/** Registration state of confirmed lemmas when the proposal is compiled; approval re-checks it. */
async function currentWordRegistration(normalizedLemmas: readonly string[]) {
  if (normalizedLemmas.length === 0) {
    return { registeredWordIds: [], newLemmas: [], archivedLemmas: [] }
  }
  const existing = await db
    .select({
      id: words.id,
      lemma: words.lemma,
      normalizedLemma: words.normalizedLemma,
      archivedAt: words.archivedAt,
    })
    .from(words)
    .where(inArray(words.normalizedLemma, [...normalizedLemmas]))
  const byNormalized = new Map(existing.map((word) => [word.normalizedLemma, word]))
  return {
    registeredWordIds: existing.filter((word) => !word.archivedAt).map((word) => word.id),
    newLemmas: normalizedLemmas.filter((lemma) => !byNormalized.has(lemma)),
    archivedLemmas: existing.filter((word) => word.archivedAt).map((word) => word.lemma),
  }
}

/** Confirmed Facts of one purpose that the proposal and approval read to plan its wordbook. */
const proposalPurposeFactsSchema = z.union([
  z.object({
    targetWordbook: wordbookReferenceSchema,
    learningScenes: z.array(z.string().trim().min(1).max(120)).min(1),
    targetWords: z.array(wordReferenceSchema).optional(),
    targetTheme: z
      .object({
        entityType: z.literal('content_theme'),
        entityId: z.uuid(),
        displayValue: z.string(),
      })
      .optional(),
  }),
  z.object({
    wordbookName: z.string().trim().min(1).max(120),
    wordbookTitleEn: z.string().trim().min(1).max(120),
    learningScenes: z.array(z.string().trim().min(1).max(120)).min(1),
    targetWords: z.array(wordReferenceSchema).optional(),
    targetTheme: z
      .object({
        entityType: z.literal('content_theme'),
        entityId: z.uuid(),
        displayValue: z.string(),
      })
      .optional(),
  }),
])

type ConfirmedPurpose = {
  name: string
  scopeKey: string
  facts: Record<string, unknown>
  plan: z.infer<typeof proposalPurposeFactsSchema>
}

/**
 * Reads every confirmed purpose with its own Facts. No purpose name may also be a content
 * context of any purpose, otherwise a context would silently become a wordbook.
 */
function confirmedPurposes(confirmedFacts: Record<string, unknown>): ConfirmedPurpose[] {
  const names = z
    .array(z.string().trim().min(1).max(80))
    .min(1)
    .max(8)
    .safeParse(confirmedFacts.learningPurposes)
  if (!names.success) {
    throw new ContentServiceError('学习用途尚未确认', 'VALIDATION_FAILED')
  }
  const purposes = names.data.map((name) => {
    const scopeKey = purposeScopeKey(name)
    const facts = scopedFacts(confirmedFacts, scopeKey)
    const plan = proposalPurposeFactsSchema.safeParse(facts)
    if (!plan.success) {
      throw new ContentServiceError(
        `学习用途“${name}”的词本名称或内容场景不完整`,
        'VALIDATION_FAILED',
      )
    }
    return { name, scopeKey, facts, plan: plan.data }
  })
  const scenes = purposes.flatMap((purpose) => purpose.plan.learningScenes)
  for (const purpose of purposes) {
    const collision = purposeContextCollision(purpose.name, scenes)
    if (collision) {
      throw new ContentServiceError(
        `学习用途“${purpose.name}”与内容场景“${collision}”同名，请先确认它是用途还是场景`,
        'VALIDATION_FAILED',
      )
    }
  }
  return purposes
}

/**
 * The wordbook the operator named for a purpose (ADR 0078). It must still be an active wordbook of
 * this purpose; its own name and English title seed the form if the operator creates one instead.
 */
async function namedWordbookDestination(
  purposeName: string,
  reference: WordbookReference,
  purposeId: string | undefined,
  registeredWordIds: readonly string[],
) {
  const wordbook = await findWordbookForJoining(reference.entityId)
  if (!wordbook || wordbook.archivedAt || !purposeId || wordbook.purposeId !== purposeId) {
    throw new ContentServiceError(
      `“${purposeName}”要加入的词本“${reference.displayValue}”已归档、已删除或不属于该学习用途`,
      'CONFLICT',
    )
  }
  return {
    joined: {
      wordbookId: wordbook.id,
      name: wordbook.name,
      memberWordIds: await findActiveMemberWordIds(wordbook.id, registeredWordIds),
      themeId: wordbook.themeId,
    },
    suggestedName: wordbook.name,
    suggestedTitleEn: wordbook.titleEn ?? wordbook.name,
  }
}

/** A stated third-party list wins; otherwise an adopted recommendation, else the operator's list. */
function selectionProvenance(
  purposeFacts: Record<string, unknown>,
  fromRecommendation: boolean,
): SelectionProvenance {
  const listSource = purposeFacts.wordListSource
  if (typeof listSource === 'string' && listSource.trim()) {
    return { kind: 'third_party_list', listSource: listSource.trim() }
  }
  return fromRecommendation ? { kind: 'agent_recommendation' } : { kind: 'operator_list' }
}

async function proposedThemeFor(
  scenes: string[],
  name: string,
  actor: ContentActor,
  wordbookThemeId?: string,
) {
  // Matching scene labels never establishes theme identity. Only an explicit destination does.
  const theme = wordbookThemeId ? await getContentTheme(wordbookThemeId, actor) : null
  if (wordbookThemeId && (!theme || !scenes.every((scene) => theme.scope.scenes.includes(scene))))
    throw new ContentServiceError(
      '目标词本或主题的场景与本次要求不一致，请调整要求或新建主题',
      'CONFLICT',
    )
  if (!theme)
    return {
      mode: 'new' as const,
      name: name.slice(0, 80),
      scenes,
    }
  if (theme.archivedAt) throw new ContentServiceError('内容归属不可用', 'CONFLICT')
  return {
    mode: 'existing' as const,
    themeId: theme.id,
    themeScopeRevisionId: theme.scope.id,
    name: theme.name,
    scenes: theme.scope.scenes,
  }
}

/**
 * Turns one purpose's operator-confirmed selection into registered word ids. Explicit lists must
 * match the purpose's confirmed Fact exactly; their missing lemmas are registered in this
 * transaction, so the frozen scheme always refers to real words.
 */
async function resolveApprovedSelection(
  input: {
    purpose: ConfirmedPurpose
    selection: z.infer<typeof approvedSelectionSchema>
    schemeTitle: string
    approvalId: string
    fromRecommendation: boolean
  },
  actor: ContentActor,
  tx: DbTransaction,
) {
  const { purpose } = input
  if (purpose.facts.targetWords === undefined) {
    if (input.selection.mode !== 'select_by_criteria') {
      throw new ContentServiceError(
        `“${purpose.name}”需要从候选词条中选择最终词条`,
        'VALIDATION_FAILED',
      )
    }
    return { facts: purpose.facts, wordIds: input.selection.wordIds }
  }
  const references = z
    .array(wordReferenceSchema)
    .min(1)
    .max(500)
    .safeParse(purpose.facts.targetWords)
  if (!references.success) {
    throw new ContentServiceError(`“${purpose.name}”的指定单词格式不正确`, 'INVALID_STATE')
  }
  if (
    input.selection.mode !== 'explicit_words' ||
    stableGenerationHash(input.selection.lemmas.map(normalizeLemma)) !==
      stableGenerationHash(references.data.map((word) => word.normalizedValue))
  ) {
    throw new ContentServiceError(`“${purpose.name}”确认的词表与方案中的指定单词不一致`, 'CONFLICT')
  }
  const registration = await registerSchemeWords(
    {
      references: references.data,
      schemeTitle: input.schemeTitle,
      purposeName: purpose.name,
      approvalId: input.approvalId,
      provenance: selectionProvenance(purpose.facts, input.fromRecommendation),
    },
    actor,
    tx,
  )
  return {
    facts: { ...purpose.facts, targetWords: registration.words },
    wordIds: registration.words.map((word) => word.entityId),
  }
}

async function proposalConversationModel(
  proposal: { conversationId: string; objectiveId: string; createdAt: Date },
  handle: DbHandle = db,
) {
  const [message] = await handle
    .select({
      modelVersionId: agentMessages.modelVersionId,
      modelSelection: agentMessages.modelSelection,
      modelSelectionHash: agentMessages.modelSelectionHash,
    })
    .from(agentMessages)
    .where(
      and(
        eq(agentMessages.conversationId, proposal.conversationId),
        eq(agentMessages.objectiveId, proposal.objectiveId),
        eq(agentMessages.role, 'user'),
        eq(agentMessages.kind, 'text'),
        isNotNull(agentMessages.modelVersionId),
        lte(agentMessages.createdAt, proposal.createdAt),
      ),
    )
    .orderBy(desc(agentMessages.sequence))
    .limit(1)
  if (!message) return null
  if (
    !message.modelSelection ||
    message.modelSelection.modelVersionId !== message.modelVersionId ||
    stableGenerationHash(message.modelSelection) !== message.modelSelectionHash
  ) {
    throw new ContentServiceError('方案对话模型来源记录不完整', 'INVALID_STATE')
  }
  return message.modelVersionId
}

export async function createApprovedGenerationSchemeProposal(
  input: {
    conversationId: string
    objectiveId: string
    title: string
    idempotencyKey: string
    descriptionSuggestions?: Record<string, string>
  },
  actor: ContentActor,
) {
  const parsed = z
    .strictObject({
      conversationId: z.uuid(),
      objectiveId: z.uuid(),
      title: z.string().trim().min(1).max(160),
      descriptionSuggestions: z.record(z.string(), wordbookDescriptionSchema).optional(),
      idempotencyKey: z.string().trim().min(1).max(160),
    })
    .safeParse(input)
  if (!parsed.success) {
    throw new ContentServiceError('Scheme Proposal 参数不正确', 'VALIDATION_FAILED')
  }
  const factState = await getConversationFactState(parsed.data.conversationId, actor)
  if (!factState.evaluation.complete) {
    throw new ContentServiceError('Facts 尚未满足 Clarification Strategy', 'INVALID_STATE')
  }
  const [frozenConversation] = await db
    .select({
      conversation: agentConversations,
      objective: agentConversationObjectives,
    })
    .from(agentConversations)
    .innerJoin(
      agentConversationObjectives,
      and(
        eq(agentConversationObjectives.id, parsed.data.objectiveId),
        eq(agentConversationObjectives.conversationId, agentConversations.id),
      ),
    )
    .where(eq(agentConversations.id, parsed.data.conversationId))
    .limit(1)
  if (!frozenConversation) {
    throw new ContentServiceError('Conversation 或对话目标不存在', 'NOT_FOUND')
  }
  const { configuration, configurationHash } = readObjectiveConfiguration(
    frozenConversation.objective,
    frozenConversation.conversation,
  )
  const recipe = conversationRecipe(configuration, frozenConversation.objective.recipeKey)
  const proposalTitle = resolveSchemeProposalTitle(
    parsed.data.title,
    frozenConversation.objective.sequence,
  )
  const [operationKey] = recipe.promptOperationKeys
  const generationPrompt = operationKey ? configuration.promptOperations[operationKey] : undefined
  if (
    !operationKey ||
    generationPrompt?.kind !== 'execution' ||
    generationPrompt.stage !== 'content'
  ) {
    throw new ContentServiceError('助手配置缺少完整内容生成 Prompt', 'INVALID_STATE')
  }
  const promptVersionId = `${agentConfigurationPromptVersionId(configurationHash)}:${operationKey}`
  const promptArtifacts = [
    {
      stage: 'content',
      taskPromptVersionId: promptVersionId,
      taskPromptTemplate: generationPrompt.taskPromptTemplate,
      taskPromptHash: stableGenerationHash(generationPrompt.taskPromptTemplate),
      repairPromptVersionId: promptVersionId,
      repairPromptTemplate: generationPrompt.repairPromptTemplate,
      repairPromptHash: stableGenerationHash(generationPrompt.repairPromptTemplate),
    },
  ]
  const factsHash = stableGenerationHash(factState.confirmedFacts)
  const purposePlans = []
  for (const confirmed of confirmedPurposes(factState.confirmedFacts)) {
    const fromRecommendation = await assertWordRecommendationConfirmed(
      parsed.data.conversationId,
      parsed.data.objectiveId,
      confirmed.name,
      confirmed.plan.targetWords,
    )
    const purpose = resolveLearningPurpose(confirmed.name)
    const registeredPurpose = await findLearningPurpose(purpose.name)
    // A proposal is new use; an archived purpose would only fail later at approval (ADR 0113).
    if (registeredPurpose?.archivedAt)
      throw new ContentServiceError(`学习用途“${registeredPurpose.name}”已归档`, 'INVALID_STATE')
    const wordRegistration = await currentWordRegistration(
      confirmed.plan.targetWords?.map((word) => word.normalizedValue) ?? [],
    )
    const provenance = selectionProvenance(confirmed.facts, fromRecommendation)
    const targetWordCount = confirmed.plan.targetWords?.length ?? 0
    const destination =
      'targetWordbook' in confirmed.plan
        ? await namedWordbookDestination(
            confirmed.name,
            confirmed.plan.targetWordbook,
            registeredPurpose?.id,
            wordRegistration.registeredWordIds,
          )
        : {
            joined: registeredPurpose
              ? await findWordbookHoldingWords(
                  registeredPurpose.id,
                  wordRegistration.registeredWordIds,
                )
              : null,
            suggestedName: confirmed.plan.wordbookName,
            suggestedTitleEn: confirmed.plan.wordbookTitleEn,
          }
    let holdingWordbook = destination.joined
    const theme = await proposedThemeFor(
      confirmed.plan.learningScenes,
      destination.suggestedName,
      actor,
      holdingWordbook && 'themeId' in holdingWordbook
        ? String(holdingWordbook.themeId)
        : confirmed.plan.targetTheme?.entityId,
    )
    if (
      confirmed.plan.targetTheme &&
      theme.mode === 'existing' &&
      confirmed.plan.targetTheme.entityId !== theme.themeId
    )
      throw new ContentServiceError('目标词本与指定主题不一致', 'CONFLICT')
    if (!holdingWordbook && registeredPurpose && theme.mode === 'existing') {
      holdingWordbook = await findWordbookHoldingWords(
        registeredPurpose.id,
        wordRegistration.registeredWordIds,
        db,
        theme.themeId,
      )
    }
    const descriptionRegistered = recipe.strategy.factDefinitions.some((definition) =>
      definition.consumers.includes('wordbook.description'),
    )
    const lastSuggestion = [...factState.history]
      .reverse()
      .find(
        (fact) =>
          fact.objectiveId === parsed.data.objectiveId &&
          fact.scopeKey === confirmed.scopeKey &&
          fact.factId === 'wordbookDescription' &&
          fact.state === 'suggestion',
      )
    const description = wordbookDescriptionSchema.safeParse(
      confirmed.facts.wordbookDescription ??
        parsed.data.descriptionSuggestions?.[confirmed.name] ??
        lastSuggestion?.value,
    )
    purposePlans.push({
      ...(descriptionRegistered && description.success
        ? { suggestedDescription: description.data }
        : {}),
      purposeCode: purpose.code,
      theme,
      purposeName: registeredPurpose?.name ?? purpose.name,
      purposeIsNew: !registeredPurpose,
      suggestedName: destination.suggestedName,
      suggestedTitleEn: destination.suggestedTitleEn,
      reusableWordIds: registeredPurpose
        ? await findReusableWordIds(
            registeredPurpose.id,
            wordRegistration.registeredWordIds,
            db,
            theme.mode === 'existing' ? theme.themeId : undefined,
          )
        : [],
      ...(holdingWordbook
        ? {
            existingWordbook: {
              wordbookId: holdingWordbook.wordbookId,
              name: holdingWordbook.name,
              addedWordCount: targetWordCount - holdingWordbook.memberWordIds.length,
            },
          }
        : {}),
      wordRegistration: {
        newLemmas: wordRegistration.newLemmas,
        archivedLemmas: wordRegistration.archivedLemmas,
        provenance: provenance.kind,
      },
    })
  }
  const [latestModelTurn] = await db
    .select({ modelVersionId: agentMessages.modelVersionId })
    .from(agentMessages)
    .where(
      and(
        eq(agentMessages.conversationId, parsed.data.conversationId),
        eq(agentMessages.objectiveId, parsed.data.objectiveId),
        eq(agentMessages.role, 'user'),
        eq(agentMessages.kind, 'text'),
        isNotNull(agentMessages.modelVersionId),
      ),
    )
    .orderBy(desc(agentMessages.sequence))
    .limit(1)
  const proposal = await createAgentProposal(
    {
      conversationId: parsed.data.conversationId,
      objectiveId: parsed.data.objectiveId,
      kind: 'scheme_draft',
      targetType: 'approved_generation_scheme',
      schemaVersion: 'approved-scheme-proposal.v2',
      inputSummary: {
        title: proposalTitle,
        summary: '请核对内容要求和生成范围，确认后将创建生成任务。',
        targetVersion: '待确认方案',
        impact: ['确认方案名称、内容要求和最终词条'],
        sourceModelVersionId: latestModelTurn?.modelVersionId ?? null,
        factsHash,
        factCount: Object.keys(factState.confirmedFacts).length,
      },
      body: {
        schemaVersion: 'approved-scheme-proposal.v2',
        title: proposalTitle,
        confirmedFacts: factState.confirmedFacts,
        purposePlans,
        contentStandardRef: 'short-training.v2',
        workflowRef: 'short-training-workflow.v2',
        promptArtifacts,
        outputContract: {
          schemaVersion: 'content-package.v2',
          moduleVersions: [
            'lexical.v1',
            'pronunciation.v1',
            'related-vocabulary.v1',
            'anchor-reading.v1',
            'practice-set.v1',
            'deep-analysis.v1',
          ],
        },
        validationPolicy: {
          rulesVersion: 'approved-scheme-rules.v1',
          requiredChecks: [
            'schema',
            'question-allocation',
            'reading-length',
            'original-content',
            'source-policy',
          ],
        },
        evaluationPolicy: {
          suiteVersion: 'approved-content-scheme-evaluation.v1',
          minimumPassRate: 1,
        },
        executionPolicy: {
          maxRepairAttemptsPerStage: 1,
          maxCalls: 2,
          maxTotalTokens: DEFAULT_GENERATION_MAX_TOTAL_TOKENS,
        },
      },
      expectedTargetVersion: factsHash,
    },
    actor,
  )
  await db
    .update(agentConversationObjectives)
    .set({ status: 'awaiting_confirmation', updatedAt: new Date() })
    .where(eq(agentConversationObjectives.id, parsed.data.objectiveId))
  await appendAgentMessage(
    {
      conversationId: parsed.data.conversationId,
      objectiveId: parsed.data.objectiveId,
      idempotencyKey: `proposal-reference:${parsed.data.idempotencyKey}`,
      role: 'assistant',
      kind: 'proposal_reference',
      content: '已根据全部已确认要求编译内容方案草案，等待运营人员最终确认。',
      structuredContent: { proposalId: proposal.id, kind: proposal.kind },
    },
    actor,
  )
  return proposal
}

export async function approveGenerationSchemeProposal(rawInput: unknown, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['approve'] })) {
    throw new ContentServiceError('当前角色无权确认并执行内容方案', 'INSUFFICIENT_PERMISSION')
  }
  const approval = approveGenerationSchemeSchema.safeParse(rawInput)
  if (!approval.success) {
    throw new ContentServiceError('Scheme 批准信息格式不正确', 'VALIDATION_FAILED')
  }
  return applyAgentProposal(
    {
      proposalId: approval.data.proposalId,
      expectedContentHash: approval.data.expectedContentHash,
      expectedTargetVersion: approval.data.expectedTargetVersion,
    },
    actor,
    async (proposal, tx) => {
      if (
        proposal.kind !== 'scheme_draft' ||
        proposal.targetType !== 'approved_generation_scheme'
      ) {
        throw new ContentServiceError('该提案不是不可变 Generation Scheme', 'INVALID_STATE')
      }
      const body = approvedSchemeProposalBodySchema.safeParse(proposal.body)
      if (!body.success) {
        throw new ContentServiceError('Scheme Proposal 不符合已注册编译输入', 'INVALID_STATE')
      }
      if (body.data.purposePlans.some((plan) => !plan.theme))
        throw new ContentServiceError(
          '历史方案未确认内容主题，请在新需求中重新澄清并生成方案',
          'INVALID_STATE',
        )
      const conversationModelVersionId = await proposalConversationModel(proposal, tx)
      if (!conversationModelVersionId) {
        throw new ContentServiceError('方案缺少可追溯的对话模型，请重新生成方案', 'INVALID_STATE')
      }
      const frozenModelVersionId = proposal.inputSummary.sourceModelVersionId
      if (frozenModelVersionId && frozenModelVersionId !== conversationModelVersionId) {
        throw new ContentServiceError('方案对话模型与来源记录不一致', 'CONFLICT')
      }
      const contentModelVersionId =
        approval.data.contentModelVersionId ?? conversationModelVersionId
      try {
        await resolveExplicitContentModelSelection(contentModelVersionId, tx)
      } catch (error) {
        if (
          approval.data.contentModelVersionId === undefined &&
          error instanceof ContentServiceError &&
          error.code === 'INVALID_STATE'
        ) {
          throw new ContentServiceError(
            '该对话模型当前不能用于内容生成，请切换到支持内容生成的模型并重新生成方案',
            'INVALID_STATE',
          )
        }
        throw error
      }
      const [conversation] = await tx
        .select()
        .from(agentConversations)
        .where(eq(agentConversations.id, proposal.conversationId))
        .limit(1)
        .for('update')
      if (!conversation || conversation.archivedAt || conversation.mode !== 'content_operations') {
        throw new ContentServiceError('Proposal 所属会话没有有效的 Agent 配置快照', 'INVALID_STATE')
      }
      const [objective] = await tx
        .select()
        .from(agentConversationObjectives)
        .where(
          and(
            eq(agentConversationObjectives.id, proposal.objectiveId),
            eq(agentConversationObjectives.conversationId, conversation.id),
          ),
        )
        .limit(1)
      if (!objective?.recipeKey) {
        throw new ContentServiceError('Proposal 没有冻结生成内容类型', 'INVALID_STATE')
      }
      const { configuration, configurationHash } = readObjectiveConfiguration(
        objective,
        conversation,
      )
      const purposes = confirmedPurposes(body.data.confirmedFacts)
      const approvedPurposes = approval.data.purposes
      const purposeCodes = purposes.map((purpose) => resolveLearningPurpose(purpose.name).code)
      if (
        approvedPurposes.length !== purposes.length ||
        new Set(approvedPurposes.map((entry) => entry.purposeCode)).size !==
          approvedPurposes.length ||
        approvedPurposes.some((entry) => !purposeCodes.includes(entry.purposeCode))
      ) {
        throw new ContentServiceError('确认的词本与方案中的学习用途不一致', 'CONFLICT')
      }
      const approvedAt = new Date()
      const approvalId = randomUUID()
      // Each purpose resolves its own words; resolved references replace that purpose's Facts.
      let confirmedFacts: Record<string, unknown> = body.data.confirmedFacts
      const purposeSelections = new Map<string, string[]>()
      const themes: Record<
        string,
        NonNullable<import('./approved-scheme-contracts').ApprovedSchemePurpose['theme']>
      > = {}
      for (const [index, purpose] of purposes.entries()) {
        const purposeCode = purposeCodes[index] as string
        const entry = approvedPurposes.find((candidate) => candidate.purposeCode === purposeCode)
        if (!entry) throw new ContentServiceError('确认的词本与方案中的学习用途不一致', 'CONFLICT')
        const plan = body.data.purposePlans.find(
          (candidate) => candidate.purposeCode === purposeCode,
        )
        // A suggested wordbook is joined or declined explicitly, never dropped by omission (ADR 0065).
        if (plan?.existingWordbook && !entry.existingWordbookId && !entry.declineExistingWordbook)
          throw new ContentServiceError(
            `请确认是否加入已有词本“${plan.existingWordbook.name}”`,
            'VALIDATION_FAILED',
          )
        if (!plan?.existingWordbook && entry.declineExistingWordbook)
          throw new ContentServiceError('方案没有建议加入已有词本', 'VALIDATION_FAILED')
        const proposed = plan?.theme
        if (!entry.theme || !proposed)
          throw new ContentServiceError('方案缺少已确认的内容主题，请重新生成方案', 'INVALID_STATE')
        let theme: NonNullable<Awaited<ReturnType<typeof getContentTheme>>>
        if (entry.theme.mode === 'existing') {
          if (
            proposed.mode !== 'existing' ||
            entry.theme.themeId !== proposed.themeId ||
            entry.theme.expectedScopeRevisionId !== proposed.themeScopeRevisionId
          )
            throw new ContentServiceError('主题选择与方案不一致', 'CONFLICT')
          const existingTheme = await lockThemeForNewUse(entry.theme.themeId, actor, tx)
          if (!existingTheme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
          theme = existingTheme
          if (theme.scope.id !== entry.theme.expectedScopeRevisionId)
            throw new ContentServiceError('主题范围已变化，请重新确认', 'CONFLICT')
        } else {
          if (proposed.mode !== 'new')
            throw new ContentServiceError('主题创建方式与方案不一致', 'CONFLICT')
          theme = await createContentTheme(
            { name: entry.theme.name, scenes: proposed.scenes },
            actor,
            tx,
          )
        }
        if (!purpose.plan.learningScenes.every((scene) => theme.scope.scenes.includes(scene)))
          throw new ContentServiceError('内容场景不属于已确认主题', 'CONFLICT')
        if (entry.existingWordbookId) {
          const book = await findWordbookForJoining(entry.existingWordbookId, tx)
          if (!book || book.themeId !== theme.id)
            throw new ContentServiceError('词本与内容主题不一致', 'CONFLICT')
        }
        themes[purposeCode] = {
          themeId: theme.id,
          themeScopeRevisionId: theme.scope.id,
          name: theme.name,
          scenes: theme.scope.scenes,
        }
        const fromRecommendation = await assertWordRecommendationConfirmed(
          proposal.conversationId,
          proposal.objectiveId,
          purpose.name,
          purpose.facts.targetWords,
          tx,
        )
        const resolved = await resolveApprovedSelection(
          {
            purpose,
            selection: entry.selection,
            schemeTitle: approval.data.title,
            approvalId,
            fromRecommendation,
          },
          actor,
          tx,
        )
        confirmedFacts = withScopedFacts(confirmedFacts, purpose.scopeKey, resolved.facts)
        purposeSelections.set(purposeCode, resolved.wordIds)
      }
      const scheme = compileApprovedGenerationScheme({
        schemeId: randomUUID(),
        title: approval.data.title,
        conversationId: conversation.id,
        proposalId: proposal.id,
        approvalId,
        approvedAt: approvedAt.toISOString(),
        approvedByAdminUserId: actor.adminUserId,
        agentConfiguration: configuration,
        agentConfigurationHash: configurationHash,
        recipeKey: objective.recipeKey,
        confirmedFacts,
        themes,
        contentStandardRef: body.data.contentStandardRef,
        workflowRef: body.data.workflowRef,
        promptArtifacts: body.data.promptArtifacts,
        outputContract: body.data.outputContract,
        validationPolicy: body.data.validationPolicy,
        evaluationPolicy: body.data.evaluationPolicy,
        executionPolicy: body.data.executionPolicy,
      })
      const purposePlans: SchemeApprovalPurposePlan[] = []
      for (const schemePurpose of scheme.contentSpec.purposes) {
        const entry = approvedPurposes.find(
          (candidate) => candidate.purposeCode === schemePurpose.code,
        )
        const wordIds = purposeSelections.get(schemePurpose.code)
        if (!entry || !wordIds) {
          throw new ContentServiceError('词本学习用途与已确认方案不一致', 'CONFLICT')
        }
        if (!entry.createPurpose && !(await findLearningPurpose(schemePurpose.name, tx))) {
          throw new ContentServiceError(
            `学习用途“${schemePurpose.name}”尚未登记，请在确认卡上确认新建用途`,
            'CONFLICT',
          )
        }
        const selectedWordIds = new Set(wordIds)
        if (entry.regenerateWordIds.some((wordId) => !selectedWordIds.has(wordId))) {
          throw new ContentServiceError(
            `“${schemePurpose.name}”重新生成的词条必须属于该用途确认的词条`,
            'VALIDATION_FAILED',
          )
        }
        purposePlans.push({
          purposeCode: schemePurpose.code,
          themeId: themes[schemePurpose.code]?.themeId ?? '',
          themeScopeRevisionId: themes[schemePurpose.code]?.themeScopeRevisionId ?? '',
          name: entry.name,
          titleEn: entry.titleEn,
          description: entry.existingWordbookId ? undefined : entry.description,
          existingWordbookId: entry.existingWordbookId,
          wordIds,
          regenerateWordIds: entry.regenerateWordIds,
        })
      }
      const [created] = await tx
        .insert(approvedGenerationSchemes)
        .values({
          id: scheme.id,
          schemaVersion: scheme.schemaVersion,
          intentKey: scheme.intentKey,
          title: scheme.title,
          conversationId: conversation.id,
          objectiveId: proposal.objectiveId,
          proposalId: proposal.id,
          approvalId,
          configuration: scheme,
          confirmedFactsHash: scheme.confirmedFactsSnapshot.factsHash,
          compilerInputHash: scheme.compilation.compilerInputHash,
          schemeHash: scheme.compilation.schemeHash,
          approvedByAdminUserId: actor.adminUserId,
          approvedAt,
        })
        .returning()
      if (!created) throw new ContentServiceError('创建不可变 Scheme 失败', 'INVALID_STATE')
      await tx
        .update(agentConversationObjectives)
        .set({
          status: 'completed',
          outcomeType: 'approved_scheme',
          outcomeRef: created.id,
          resolvedAt: approvedAt,
          updatedAt: approvedAt,
        })
        .where(eq(agentConversationObjectives.id, proposal.objectiveId))
      await appendAuditLog(
        actor,
        {
          action: 'approved_generation_scheme.created',
          targetType: 'approved_generation_scheme',
          targetId: created.id,
          metadata: {
            proposalId: proposal.id,
            conversationId: conversation.id,
            approvalId,
            title: created.title,
            schemeHash: created.schemeHash,
            conversationModelVersionId,
            contentModelVersionId,
            contentModelChanged: contentModelVersionId !== conversationModelVersionId,
          },
        },
        tx,
      )
      const execution = await createGenerationBatchFromSchemeApproval(
        {
          proposalId: proposal.id,
          approvedScheme: scheme,
          modelVersionId: contentModelVersionId,
          audioSelection: approval.data.audioSelection,
          automaticTts: approval.data.automaticTts,
          purposePlans,
        },
        actor,
        tx,
      )
      return { ...created, execution }
    },
    {
      staleStatus: 'expired',
      resolveCurrentTargetVersion: async (proposal, tx) => {
        if (
          proposal.kind !== 'scheme_draft' ||
          proposal.targetType !== 'approved_generation_scheme'
        ) {
          return proposal.expectedTargetVersion ?? undefined
        }
        const rows = await tx
          .select({
            factId: agentConversationFacts.factId,
            scopeKey: agentConversationFacts.scopeKey,
            value: agentConversationFacts.value,
          })
          .from(agentConversationFacts)
          .where(
            and(
              eq(agentConversationFacts.conversationId, proposal.conversationId),
              eq(agentConversationFacts.objectiveId, proposal.objectiveId),
              eq(agentConversationFacts.state, 'confirmed'),
            ),
          )
        return stableGenerationHash(nestConfirmedFacts(rows))
      },
    },
  )
}
