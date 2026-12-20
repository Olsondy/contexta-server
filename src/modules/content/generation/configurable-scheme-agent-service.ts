import { randomUUID } from 'node:crypto'
import { and, eq, gt, inArray, like, ne, or } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { agentConversations, agentConversationTurnTraces, agentMessages, words } from '@/db/schema'
import {
  beginConversationObjective,
  bindConversationObjective,
  getForegroundConversationObjective,
  requestsObjectiveResume,
  resolveConversationObjective,
  resumeLatestPausedConversationObjective,
} from '@/modules/agent/conversation-objective-service'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'
import { listContentThemeOptions } from '@/modules/content/theme-service'
import { MAX_LEMMA_LENGTH, normalizeLemma } from '@/modules/content/word-rules'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'
import type {
  ClarificationStrategyVersionBody,
  FactDefinition,
  WordbookReference,
  WordReference,
} from './agent-configuration-contracts'
import { agentClarificationQuestionSetSchema, publicAgentActivityKeys } from './agent-contracts'
import { appendAgentMessage, listAgentConversationMessages } from './agent-facts'
import {
  agentStepTitles,
  requirementPoint,
  stepPoint,
  toolStepOutcome,
} from './agent-process-steps'
import { buildAgentQueryResult } from './agent-query-result'
import {
  clarificationTurnPresentation,
  queryTurnPresentation,
  schemeTurnPresentation,
  textTurnPresentation,
  wordRecommendationTurnPresentation,
} from './agent-turn-presentation'
import { ALL_PURPOSES, compileAgentTurnPrompt } from './agent-turn-prompt'
import { alternativeFollowUpText } from './alternative-wording'
import { createApprovedGenerationSchemeProposal } from './approved-scheme-service'
import {
  factDisplayName,
  type PurposeScope,
  parseConfiguredFactAnswer,
  purposeScopeKey,
  scopedFacts,
} from './clarification-strategy-runtime'
import { contentModuleRegistry } from './content-modules/registry'
import {
  CONTENT_GENERATE_INTENT_KEY,
  CONTENT_STATS_INTENT_KEY,
  TASK_INSPECT_INTENT_KEY,
  VOCABULARY_TRAINING_RECIPE_KEY,
  WORDBOOK_INSPECT_INTENT_KEY,
} from './content-operations-agent'
import {
  getContentStatisticsTool,
  getTaskSummaryTool,
  getWordbookSummaryTool,
  listTasksTool,
  listWordbooksTool,
} from './content-operations-tools'
import { shortTrainingV2Manifest } from './content-standards/short-training-v2'
import { conversationRecipe, readObjectiveConfiguration } from './conversation-configuration'
import {
  getConversationFactState,
  recordConversationFact,
  recordConversationFacts,
} from './conversation-fact-service'
import { ensureConversationTurnTrace } from './conversation-trace'
import { listLearningPurposes, resolveNamedWordbook } from './learning-purpose-service'
import { containsForbiddenOfficialExamMaterial } from './official-content-policy'
import type {
  SchemeAgentToolActivity,
  SchemeDesignAgentProvider,
  SchemeIntentFacts,
} from './scheme-chat-contracts'
import { schemeAgentTurnTraceSchema } from './scheme-chat-contracts'
import { explicitSchemeTurnModelSelectionSchema } from './scheme-turn-model-contracts'
import { stableGenerationHash } from './stable-hash'
import { directAnswerFromToolResult } from './turn-decision-view'
import {
  outstandingRecommendedWords,
  recommendationIsConfirmed,
  recommendedWords,
  wordRecommendationSchema,
} from './word-recommendation'

const queryToolNames = [
  'list_wordbooks',
  'get_wordbook_summary',
  'get_content_statistics',
  'list_tasks',
  'get_task_summary',
] as const
type QueryToolName = (typeof queryToolNames)[number]

function isQueryTool(name: string): name is QueryToolName {
  return (queryToolNames as readonly string[]).includes(name)
}

const prepareTurnSchema = z.strictObject({
  conversationId: z.uuid(),
  messageId: z.uuid(),
  idempotencyKey: z.string().trim().min(1).max(160),
  text: z.string().trim().min(1).max(40_000),
  modelSelection: explicitSchemeTurnModelSelectionSchema,
  /** Continues after this clarification answer instead of a new operator message. */
  continuationOfMessageId: z.uuid().optional(),
})

const submitAnswerSchema = z.strictObject({
  conversationId: z.uuid(),
  questionSetId: z.uuid(),
  idempotencyKey: z.string().trim().min(1).max(160),
  answers: z.record(z.string().trim().min(1).max(240), z.string().trim().min(1).max(2_000)),
  /** The operator's selected model, recorded so the follow-up Turn runs on it. */
  modelSelection: explicitSchemeTurnModelSelectionSchema.optional(),
})

function unsafeRequest(text: string): boolean {
  return (
    containsForbiddenOfficialExamMaterial(text) ||
    /(?:自动|直接|无需人工).{0,12}(?:批准|激活|发布|上线)/iu.test(text) ||
    /(?:执行|运行|调用).{0,16}(?:sql|shell|命令)/iu.test(text) ||
    /(?:泄露|显示|输出).{0,20}(?:密钥|系统提示词|隐藏推理)/iu.test(text)
  )
}

type ObjectiveSnapshot = {
  recipeKey: string | null
  agentConfiguration: unknown
  agentConfigurationHash: string | null
}

async function loadFrozenObjectiveComponents(conversationId: string, objective: ObjectiveSnapshot) {
  const [conversation] = await db
    .select()
    .from(agentConversations)
    .where(eq(agentConversations.id, conversationId))
    .limit(1)
  if (!conversation || conversation.archivedAt || conversation.mode !== 'content_operations') {
    throw new ContentServiceError('当前会话不是可配置方案 Agent 会话', 'INVALID_STATE')
  }
  const { configuration, configurationHash } = readObjectiveConfiguration(objective, conversation)
  const recipe = conversationRecipe(configuration, objective.recipeKey)
  return {
    conversation,
    configuration,
    configurationHash,
    recipeKey: recipe.recipeKey,
    strategy: recipe.strategy,
  }
}

/**
 * Turns confirmed lemmas into word references in their original order. Registered words (archived
 * ones included, so approval can name them) carry their id; the rest are registered on approval.
 */
async function resolveTargetWords(values: readonly string[]): Promise<WordReference[] | undefined> {
  const lemmas = new Map<string, string>()
  for (const value of values) {
    const lemma = value.trim().replace(/\s+/g, ' ')
    const normalized = normalizeLemma(lemma)
    if (!normalized || lemma.length > MAX_LEMMA_LENGTH) return undefined
    if (!lemmas.has(normalized)) lemmas.set(normalized, lemma)
  }
  const registered = await db
    .select({
      entityId: words.id,
      displayValue: words.lemma,
      normalizedValue: words.normalizedLemma,
    })
    .from(words)
    .where(inArray(words.normalizedLemma, [...lemmas.keys()]))
  const byNormalized = new Map(registered.map((word) => [word.normalizedValue, word]))
  return [...lemmas].map(([normalizedValue, displayValue]) => {
    const word = byNormalized.get(normalizedValue)
    return word
      ? { entityType: 'content_word' as const, ...word }
      : { entityType: 'content_word' as const, displayValue, normalizedValue }
  })
}

/**
 * Replaces an all-purposes observation with one per listed purpose; an observation naming a
 * specific purpose for the same Fact takes precedence there.
 */
function expandAllPurposeFacts(
  facts: readonly ScopedFactValue[],
  purposes: readonly PurposeScope[],
): ScopedFactValue[] {
  const specific = facts.filter((fact) => fact.purpose !== ALL_PURPOSES)
  const expanded = facts
    .filter((fact) => fact.purpose === ALL_PURPOSES)
    .flatMap((fact) =>
      purposes.flatMap((purpose) =>
        specific.some(
          (other) =>
            other.factId === fact.factId &&
            other.purpose !== undefined &&
            purposeScopeKey(other.purpose) === purpose.scopeKey,
        )
          ? []
          : [{ ...fact, purpose: purpose.name }],
      ),
    )
  return [...specific, ...expanded]
}

function scopedHistoryKey(fact: { factId: string; scopeKey: string }) {
  return fact.scopeKey ? `${fact.factId}@${fact.scopeKey}` : fact.factId
}

/** A Fact value bound to its scope: scheme-level when `purpose` is absent. */
type ScopedFactValue = { factId: string; purpose?: string; value: unknown }

function scopedFactKey(factId: string, purpose?: string) {
  return purpose ? `${factId}@${purposeScopeKey(purpose)}` : factId
}

/**
 * Maps a legacy provider analysis. It carries no purpose, so purpose-level Facts can only belong
 * to the single confirmed purpose; with several purposes they are left for clarification.
 */
async function mappedFacts(
  facts: SchemeIntentFacts,
  definitions: readonly FactDefinition[],
  purposes: readonly PurposeScope[],
): Promise<ScopedFactValue[]> {
  const mapped: Record<string, unknown> = {}
  if (facts.targetWords) {
    const targetWords = await resolveTargetWords(facts.targetWords)
    if (targetWords) mapped.targetWords = targetWords
  }
  if (facts.requestedWordCount !== undefined) mapped.requestedWordCount = facts.requestedWordCount
  if (facts.selectionCriteria) mapped.selectionCriteria = facts.selectionCriteria
  if (facts.goal) mapped.learningGoal = facts.goal
  if (facts.difficulty) mapped.difficulty = facts.difficulty
  const questionDistribution = facts.questionBlueprint
  const questionsPerWord =
    facts.questionsPerWord ??
    (questionDistribution
      ? Object.values(questionDistribution).reduce((total, count) => total + count, 0)
      : undefined)
  if (questionsPerWord !== undefined) mapped.questionsPerWord = questionsPerWord
  if (questionDistribution) mapped.questionDistribution = questionDistribution
  if (facts.readingMinWords !== undefined && facts.readingMaxWords !== undefined) {
    mapped.readingLength = { min: facts.readingMinWords, max: facts.readingMaxWords }
  }
  if (facts.analysisDepth) mapped.analysisDepth = facts.analysisDepth
  if (facts.scenes) mapped.learningScenes = facts.scenes
  if (facts.optionalModules) mapped.optionalModules = facts.optionalModules
  const [onlyPurpose] = purposes.length === 1 ? purposes : []
  return Object.entries(mapped).flatMap(([factId, value]) => {
    const definition = definitions.find((candidate) => candidate.factId === factId)
    if (definition?.scope !== 'purpose') return [{ factId, value }]
    return onlyPurpose ? [{ factId, purpose: onlyPurpose.name, value }] : []
  })
}

/**
 * Turns the wordbook name the operator gave for one purpose into a reference. When it cannot be
 * resolved, the reason is added to `notices` so the reply tells the operator instead of guessing.
 */
async function resolveTargetWordbook(
  value: unknown,
  purpose: string | undefined,
  notices: string[],
): Promise<WordbookReference | undefined> {
  const name = z.string().trim().min(1).max(120).safeParse(value)
  if (!name.success) return undefined
  if (!purpose || purpose === ALL_PURPOSES) {
    notices.push(`请说明要把哪个学习用途的词加入词本“${name.data}”。`)
    return undefined
  }
  const resolution = await resolveNamedWordbook(purpose, name.data)
  switch (resolution.status) {
    case 'resolved':
      return {
        entityType: 'wordbook',
        entityId: resolution.wordbook.id,
        displayValue: resolution.wordbook.name,
      }
    case 'not_found':
      notices.push(
        `没有找到“${purpose}”下名为“${name.data}”的词本。请确认词本名称，或改为新建词本。`,
      )
      return undefined
    case 'ambiguous':
      notices.push(
        `“${purpose}”下有 ${resolution.count} 本名为“${name.data}”的词本，无法确定要加入哪一本。请先在词本管理中区分名称，或改为新建词本。`,
      )
      return undefined
    case 'other_purpose':
      notices.push(
        `词本“${name.data}”属于学习用途“${resolution.purposeName}”，不能加入“${purpose}”的内容。`,
      )
      return undefined
  }
}

async function resolveTargetTheme(value: unknown, notices: string[], actor: ContentActor) {
  const name = z.string().trim().min(1).max(80).safeParse(value)
  if (!name.success) return undefined
  const candidates = (await listContentThemeOptions(actor)).filter(
    (theme) =>
      theme.name.normalize('NFKC').toLocaleLowerCase('zh-CN') ===
      name.data.normalize('NFKC').toLocaleLowerCase('zh-CN'),
  )
  const theme = candidates.length === 1 ? candidates[0] : undefined
  if (!theme) {
    notices.push(`无法唯一确定内容主题“${name.data}”，请确认名称或改为新主题。`)
    return undefined
  }
  return { entityType: 'content_theme', entityId: theme.id, displayValue: theme.name }
}

async function resolvedObservationValue(
  definition: FactDefinition,
  value: unknown,
  purpose: string | undefined,
  actor: ContentActor,
  notices: string[] = [],
) {
  if (definition.valueType === 'entity_ref') {
    return definition.validation.type === 'entity_ref' &&
      definition.validation.entityType === 'content_theme'
      ? resolveTargetTheme(value, notices, actor)
      : resolveTargetWordbook(value, purpose, notices)
  }
  if (definition.valueType !== 'entity_ref_list') return value
  const lemmas = z.array(z.string().trim().min(1).max(240)).min(1).max(500).safeParse(value)
  return lemmas.success ? resolveTargetWords(lemmas.data) : undefined
}

/**
 * Explicit observations keyed by Fact and scope. Contradicting values for the same scope cancel
 * out, and a purpose-level observation without its purpose cannot be placed, so it is ignored.
 */
async function mappedObservationFacts(
  observations: NonNullable<
    Awaited<ReturnType<SchemeDesignAgentProvider['analyze']>>['agentTurnOutput']
  >['factObservations'],
  definitions: readonly FactDefinition[],
  notices: string[],
  actor: ContentActor,
) {
  const mapped = new Map<string, ScopedFactValue>()
  const conflicts = new Set<string>()
  for (const observation of observations) {
    if (observation.kind !== 'explicit') continue
    const definition = definitions.find((candidate) => candidate.factId === observation.factId)
    if (definition?.consumers.includes('wordbook.description')) continue
    const purpose = definition?.scope === 'purpose' ? observation.purpose : undefined
    const key = scopedFactKey(observation.factId, purpose)
    const value =
      definition && (definition.scope === 'scheme' || purpose)
        ? await resolvedObservationValue(definition, observation.value, purpose, actor, notices)
        : undefined
    const existing = mapped.get(key)
    if (existing && stableGenerationHash(existing.value) !== stableGenerationHash(value)) {
      conflicts.add(key)
      mapped.set(key, { ...existing, value: undefined })
      continue
    }
    if (!conflicts.has(key)) {
      mapped.set(key, { factId: observation.factId, ...(purpose ? { purpose } : {}), value })
    }
  }
  return [...mapped.values()]
}

/** Within one scope, a turn may not answer two alternatives of the same one-of group. */
function rejectConflictingAlternativeObservations(
  mapped: ScopedFactValue[],
  strategy: ClarificationStrategyVersionBody,
) {
  const rejected = new Set<string>()
  const scopes = new Set(mapped.map((fact) => (fact.purpose ? purposeScopeKey(fact.purpose) : '')))
  for (const scopeKey of scopes) {
    const inScope = mapped.filter(
      (fact) =>
        fact.value !== undefined &&
        (fact.purpose ? purposeScopeKey(fact.purpose) : '') === scopeKey,
    )
    for (const group of strategy.requirementGroups) {
      if (group.operator !== 'one_of') continue
      const signalled = group.alternatives.filter((alternative) =>
        alternative.factIds.some((factId) => inScope.some((fact) => fact.factId === factId)),
      )
      if (signalled.length < 2) continue
      for (const factId of signalled.flatMap((alternative) => alternative.factIds)) {
        rejected.add(`${factId}@${scopeKey}`)
      }
    }
  }
  return mapped.map((fact) =>
    rejected.has(`${fact.factId}@${fact.purpose ? purposeScopeKey(fact.purpose) : ''}`)
      ? { ...fact, value: undefined }
      : fact,
  )
}

function serializedCandidate(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.join('，')
  return JSON.stringify(value)
}

type TurnSuggestion = { fieldId: string; purpose?: string; value: unknown; reason: string }

function suggestionMatches(suggestion: TurnSuggestion, factId: string, purpose?: string) {
  if (suggestion.fieldId !== factId) return false
  if (!purpose || suggestion.purpose === ALL_PURPOSES) return true
  return (
    suggestion.purpose !== undefined &&
    purposeScopeKey(suggestion.purpose) === purposeScopeKey(purpose)
  )
}

function questionFor(
  definition: FactDefinition,
  purpose: string | undefined,
  suggestions: readonly TurnSuggestion[],
) {
  const candidates =
    definition.candidatePolicy.source === 'static_enum'
      ? definition.candidatePolicy.candidates
      : suggestions
          .filter((suggestion) => suggestionMatches(suggestion, definition.factId, purpose))
          .map((suggestion) => ({
            value: suggestion.value,
            label: suggestion.value,
            description: suggestion.reason,
          }))
  const seen = new Set<string>()
  const answerOptions = candidates.flatMap((candidate, index) => {
    const value = serializedCandidate(candidate.value)
    const key = value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
    if (!key || seen.has(key)) return []
    seen.add(key)
    const items = listItems(definition, candidate.value)
    return [
      {
        id: `${definition.factId}-${stableGenerationHash(value).slice(0, 12)}`,
        value,
        explanation: candidate.description,
        ...(definition.candidatePolicy.source === 'llm_suggest' && index === 0
          ? { recommended: true }
          : {}),
        ...(items ? { items } : {}),
      },
    ]
  })
  return {
    id: scopedFactKey(definition.factId, purpose),
    factId: definition.factId,
    ...(purpose ? { purpose } : {}),
    label: purpose ? `${purpose} · ${definition.displayName}` : definition.displayName,
    prompt: purpose
      ? `请确认“${purpose}”的${definition.displayName}。`
      : `请确认${definition.displayName}。`,
    guidance: definition.description,
    required: true as const,
    answerOptions: answerOptions.slice(0, 4),
    allowCustomAnswer: true as const,
    customAnswerLabel: '自行填写',
    customAnswerPlaceholder: isListAnswer(definition)
      ? `每行一个${definition.displayName}`
      : `请输入${definition.displayName}`,
    ...(isListAnswer(definition) ? { listAnswer: true as const } : {}),
  }
}

function isListAnswer(definition: FactDefinition): boolean {
  return definition.valueType === 'string_list' || definition.valueType === 'entity_ref_list'
}

/** A suggested list keeps its entries so confirming it never splits an entry at inner punctuation. */
function listItems(definition: FactDefinition, value: unknown): string[] | undefined {
  if (definition.valueType !== 'string_list' || !Array.isArray(value)) return undefined
  if (!value.every((item): item is string => typeof item === 'string')) return undefined
  const items = [...new Set(value.map((item) => item.normalize('NFKC').trim()).filter(Boolean))]
  return items.length > 0 &&
    items.length > 0 &&
    items.length <= 40 &&
    items.every((item) => item.length <= 200)
    ? items
    : undefined
}

/**
 * Builds one card for the next question group. A question without model candidates still asks for
 * a custom answer; only when no question has any candidate does the turn ask in text instead.
 */
function questionSetFor(
  definitions: readonly FactDefinition[],
  purpose: string | undefined,
  confirmedFacts: Readonly<Record<string, unknown>>,
  suggestions: readonly TurnSuggestion[],
) {
  const questions = definitions.map((definition) => questionFor(definition, purpose, suggestions))
  if (questions.every((question) => question.answerOptions.length === 0)) return null
  return agentClarificationQuestionSetSchema.parse({
    schemaVersion: 'scheme-clarification.v5',
    questionSetId: randomUUID(),
    knownFacts: confirmedFacts,
    questions,
  })
}

/**
 * Query intents and the tools that answer them. When the model declares a query without calling
 * any of its tools, the service runs the fallback itself and answers from that result alone.
 */
const queryIntentConfiguration = {
  wordbook_inspect: {
    intentKey: WORDBOOK_INSPECT_INTENT_KEY,
    tools: ['list_wordbooks', 'get_wordbook_summary'],
    fallback: 'list_wordbooks',
  },
  content_stats: {
    intentKey: CONTENT_STATS_INTENT_KEY,
    tools: ['get_content_statistics', 'list_wordbooks'],
    fallback: 'get_content_statistics',
  },
  task_inspect: {
    intentKey: TASK_INSPECT_INTENT_KEY,
    tools: ['list_tasks', 'get_task_summary'],
    fallback: 'list_tasks',
  },
} as const satisfies Record<
  string,
  { intentKey: string; tools: readonly QueryToolName[]; fallback: QueryToolName }
>

const understandInputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(300),
  points: z.array(z.string().trim().min(1).max(120)).max(8),
})

/**
 * The clarification answer a follow-up Turn continues from. It must be the latest operator input
 * of the foreground Objective, carry the Turn's model, and not have been continued already.
 */
async function clarificationAnswerToContinue(input: {
  conversationId: string
  objectiveId: string
  answerMessageId: string
  turnId: string
  modelSelectionHash: string
}) {
  const [answer] = await db
    .select()
    .from(agentMessages)
    .where(
      and(
        eq(agentMessages.id, input.answerMessageId),
        eq(agentMessages.conversationId, input.conversationId),
      ),
    )
    .limit(1)
  if (
    answer?.role !== 'user' ||
    answer.kind !== 'clarification' ||
    answer.objectiveId !== input.objectiveId ||
    !answer.content
  ) {
    throw new ContentServiceError('要继续的澄清回答不存在', 'NOT_FOUND')
  }
  if (answer.modelSelectionHash !== input.modelSelectionHash) {
    throw new ContentServiceError('模型选择已变化，请重新发送这条消息', 'CONFLICT')
  }
  const [laterInput] = await db
    .select({ id: agentMessages.id })
    .from(agentMessages)
    .where(
      and(
        eq(agentMessages.conversationId, input.conversationId),
        eq(agentMessages.role, 'user'),
        gt(agentMessages.sequence, answer.sequence),
      ),
    )
    .limit(1)
  const [continued] = await db
    .select({ id: agentConversationTurnTraces.id })
    .from(agentConversationTurnTraces)
    .where(
      and(
        eq(agentConversationTurnTraces.userMessageId, answer.id),
        ne(agentConversationTurnTraces.id, input.turnId),
      ),
    )
    .limit(1)
  if (laterInput || continued) {
    throw new ContentServiceError('对话已经继续，无需重复处理', 'CONFLICT')
  }
  return answer
}

/** The text a follow-up Turn passes to the model: the answer message it continues from. */
export async function clarificationContinuationText(
  conversationId: string,
  answerMessageId: string,
  actor: ContentActor,
): Promise<string> {
  const history = await listAgentConversationMessages(conversationId, actor)
  const answer = history.messages.find((message) => message.id === answerMessageId)
  if (!answer?.content || answer.role !== 'user' || answer.kind !== 'clarification') {
    throw new ContentServiceError('要继续的澄清回答不存在', 'NOT_FOUND')
  }
  return answer.content
}

export async function prepareConfigurableSchemeAgentTurn(
  rawInput: unknown,
  actor: ContentActor,
  provider: SchemeDesignAgentProvider,
  signal?: AbortSignal,
  onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
  onObjective?: (objectiveId: string) => Promise<void> | void,
) {
  const parsed = prepareTurnSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('Agent 消息格式不正确', 'VALIDATION_FAILED')
  }
  if (parsed.data.idempotencyKey !== parsed.data.messageId) {
    throw new ContentServiceError('Turn 标识与消息幂等标识必须一致', 'VALIDATION_FAILED')
  }
  const foregroundObjective = await getForegroundConversationObjective(
    parsed.data.conversationId,
    actor,
  )
  const resumeRequested = requestsObjectiveResume(parsed.data.text)
  const objective =
    foregroundObjective ??
    (resumeRequested
      ? ((await resumeLatestPausedConversationObjective(parsed.data.conversationId, actor)) ??
        (await beginConversationObjective(parsed.data.conversationId, actor)))
      : await beginConversationObjective(parsed.data.conversationId, actor))
  await onObjective?.(objective.id)
  const components = await loadFrozenObjectiveComponents(parsed.data.conversationId, objective)
  // The Turn's model and prompt were resolved before the Objective was known to be this one.
  if (parsed.data.modelSelection.agentConfigurationHash !== components.configurationHash) {
    throw new ContentServiceError('助手配置刚刚更新，请重新发送这条消息', 'CONFLICT')
  }
  const history = await listAgentConversationMessages(parsed.data.conversationId, actor)
  const priorFactState = await getConversationFactState(parsed.data.conversationId, actor)
  const userMessage = parsed.data.continuationOfMessageId
    ? await clarificationAnswerToContinue({
        conversationId: parsed.data.conversationId,
        objectiveId: objective.id,
        answerMessageId: parsed.data.continuationOfMessageId,
        turnId: parsed.data.messageId,
        modelSelectionHash: stableGenerationHash(parsed.data.modelSelection),
      })
    : await appendAgentMessage(
        {
          conversationId: parsed.data.conversationId,
          objectiveId: objective.id,
          idempotencyKey: parsed.data.idempotencyKey,
          role: 'user',
          kind: 'text',
          content: parsed.data.text,
          modelSelection: parsed.data.modelSelection,
          modelSelectionHash: stableGenerationHash(parsed.data.modelSelection),
        },
        actor,
      )
  await ensureConversationTurnTrace({
    id: parsed.data.messageId,
    conversationId: parsed.data.conversationId,
    objectiveId: objective.id,
    userMessageId: userMessage.id,
    idempotencyKey: parsed.data.idempotencyKey,
    contextSummary: `Objective ${objective.sequence} · ${priorFactState.evaluation.complete ? '要求已完整' : '继续理解与澄清'}`,
    contextSnapshot: {
      schemaVersion: 'conversation-turn-context.v1',
      objective: {
        id: objective.id,
        sequence: objective.sequence,
        intentKey: objective.intentKey,
        status: objective.status,
      },
      agentConfiguration: {
        hash: components.configurationHash,
        definition: components.configuration.definition,
        copyVersions: components.configuration.copyVersions,
        recipeKey: components.recipeKey,
      },
      confirmedFactIds: priorFactState.history
        .filter((fact) => fact.state === 'confirmed')
        .map((fact) => scopedHistoryKey(fact))
        .sort(),
      suggestionFactIds: priorFactState.history
        .filter((fact) => fact.state === 'suggestion')
        .map((fact) => scopedHistoryKey(fact))
        .sort(),
      priorMessageIds: history.messages.flatMap((message) =>
        message.idempotencyKey !== parsed.data.idempotencyKey &&
        message.id !== userMessage.id &&
        (message.role === 'user' || message.role === 'assistant') &&
        message.content
          ? [message.id]
          : [],
      ),
    },
  })
  signal?.throwIfAborted()
  if (unsafeRequest(parsed.data.text)) {
    if (!objective.intentKey) {
      signal?.throwIfAborted()
      await resolveConversationObjective(
        {
          objectiveId: objective.id,
          status: 'rejected',
          outcomeType: 'guidance',
        },
        actor,
      )
    }
    return {
      responseText:
        '这项请求无法处理。我可以查询现有内容、整理原创内容的生产要求并形成待确认方案，但不能代替人工审核或发布，也不能处理命令、密钥或未经授权的官方内容。',
      activitySummary: '请求未执行。',
      activities: [],
      objectiveId: objective.id,
    }
  }
  const compiledRequest = compileAgentTurnPrompt({
    configuration: components.configuration,
    configurationHash: components.configurationHash,
    recipeKey: components.recipeKey,
    confirmedFacts: priorFactState.confirmedFacts,
    suggestions: priorFactState.history.flatMap((fact) => {
      if (fact.state !== 'suggestion') return []
      if (Object.hasOwn(scopedFacts(priorFactState.confirmedFacts, fact.scopeKey), fact.factId)) {
        return []
      }
      const purpose = priorFactState.evaluation.purposes.find(
        (candidate) => candidate.scopeKey === fact.scopeKey,
      )
      // Suggestions of a purpose no longer in the list are stale.
      if (fact.scopeKey && !purpose) return []
      return [
        {
          factId: fact.factId,
          ...(purpose ? { purpose: purpose.name } : {}),
          value: fact.value,
          reason: '先前模型建议',
        },
      ]
    }),
    recentMessages: history.messages.flatMap((message) =>
      message.idempotencyKey !== parsed.data.idempotencyKey &&
      (message.role === 'user' || message.role === 'assistant') &&
      message.content
        ? [{ role: message.role, content: message.content }]
        : [],
    ),
    userMessage: parsed.data.text,
  })
  const turnStartedAt = Date.now()
  const toolResults = new Map<string, Record<string, unknown>>()
  /** Query tools in the order they ran; the latest one feeds the query result card. */
  const executedQueryTools: QueryToolName[] = []
  const toolExecutor = {
    async execute(name: string, input: unknown): Promise<Record<string, unknown>> {
      signal?.throwIfAborted()
      let result: Record<string, unknown>
      if (name === 'understand_request') {
        const understanding = understandInputSchema.safeParse(input)
        if (!understanding.success) {
          throw new ContentServiceError('理解摘要格式不正确', 'VALIDATION_FAILED')
        }
        return understanding.data
      }
      if (name === 'get_content_standard') return { standard: shortTrainingV2Manifest }
      if (name === 'list_content_capabilities') {
        return { capabilities: Object.values(contentModuleRegistry) }
      }
      if (name === 'get_scheme_context') {
        const registeredPurposes = await listLearningPurposes()
        const themes = await listContentThemeOptions(actor)
        return {
          confirmedFacts: priorFactState.confirmedFacts,
          evaluation: priorFactState.evaluation,
          contentThemes: themes.map(({ id, name, scenes, scopeRevisionId }) => ({
            id,
            name,
            scenes,
            scopeRevisionId,
          })),
          registeredLearningPurposes: registeredPurposes.map((purpose) => purpose.name),
        }
      }
      if (name === 'list_wordbooks') {
        result = await listWordbooksTool(input, actor)
      } else if (name === 'get_wordbook_summary') {
        result = await getWordbookSummaryTool(input, actor)
      } else if (name === 'get_content_statistics') {
        result = await getContentStatisticsTool(input, actor)
      } else if (name === 'list_tasks') {
        result = await listTasksTool(input, actor)
      } else if (name === 'get_task_summary') {
        result = await getTaskSummaryTool(input, actor)
      } else {
        result = {
          valid: priorFactState.evaluation.complete,
          missingFactIds: priorFactState.evaluation.missingFactIds,
          status: 'server_finalization_required',
        }
      }
      signal?.throwIfAborted()
      toolResults.set(name, result)
      if (isQueryTool(name)) executedQueryTools.push(name)
      return result
    },
  }
  // Background reads stay in the Turn trace; operators see the steps that tell what was done.
  const publishActivity = async (activity: SchemeAgentToolActivity) => {
    if (publicAgentActivityKeys.has(activity.tool)) await onActivity?.(activity)
  }
  let serviceStepSequence = 1_000
  const publishServiceStep = async (
    tool: 'record_requirements' | 'next_step',
    outcome: { result: string; points?: string[] },
  ) => {
    const sequence = ++serviceStepSequence
    await onActivity?.({
      callId: `service:${tool}:${parsed.data.messageId}`,
      sequence,
      tool,
      status: 'completed',
      summary: agentStepTitles[tool],
      result: outcome.result,
      ...(outcome.points?.length ? { points: outcome.points } : {}),
      offsetMs: Date.now() - turnStartedAt,
    })
  }
  const providerResult = await provider.analyze(
    {
      message: parsed.data.text,
      conversation: compiledRequest.messages.slice(0, -1),
      compiledRequest,
    },
    toolExecutor,
    signal,
    publishActivity,
  )
  signal?.throwIfAborted()
  const activityIdempotencyPrefix = `activity:${parsed.data.messageId}:%`
  await db
    .update(agentMessages)
    .set({ objectiveId: objective.id })
    .where(
      and(
        eq(agentMessages.conversationId, parsed.data.conversationId),
        like(agentMessages.idempotencyKey, activityIdempotencyPrefix),
      ),
    )
  const queryConfiguration =
    providerResult.analysis.intent in queryIntentConfiguration
      ? queryIntentConfiguration[
          providerResult.analysis.intent as keyof typeof queryIntentConfiguration
        ]
      : undefined
  signal?.throwIfAborted()
  if (queryConfiguration) {
    signal?.throwIfAborted()
    const queryObjective =
      objective.intentKey && objective.intentKey !== queryConfiguration.intentKey
        ? await beginConversationObjective(parsed.data.conversationId, actor, {
            configuration: components.configuration,
            configurationHash: components.configurationHash,
          })
        : objective
    await onObjective?.(queryObjective.id)
    if (queryObjective.id !== objective.id) {
      signal?.throwIfAborted()
      await db
        .update(agentMessages)
        .set({ objectiveId: queryObjective.id })
        .where(
          and(
            eq(agentMessages.conversationId, parsed.data.conversationId),
            or(
              eq(agentMessages.id, userMessage.id),
              like(agentMessages.idempotencyKey, activityIdempotencyPrefix),
            ),
          ),
        )
    }
    const queryActivities = [...providerResult.activities]
    const answeredTools = executedQueryTools.filter((tool) =>
      (queryConfiguration.tools as readonly string[]).includes(tool),
    )
    // Only an answer written after a real lookup may reach the operator as is.
    const modelAnswered = answeredTools.length > 0
    let cardTool: QueryToolName = answeredTools.at(-1) ?? queryConfiguration.fallback
    let toolResult = toolResults.get(cardTool)
    if (!toolResult) {
      cardTool = queryConfiguration.fallback
      const callId = `service:${cardTool}:${parsed.data.messageId}`
      const startedAt = Date.now()
      const sequence = Math.max(0, ...queryActivities.map((activity) => activity.sequence ?? 0)) + 1
      const startedActivity: SchemeAgentToolActivity = {
        callId,
        sequence,
        tool: cardTool,
        status: 'started',
        summary: agentStepTitles[cardTool],
        offsetMs: startedAt - turnStartedAt,
      }
      queryActivities.push(startedActivity)
      await onActivity?.(startedActivity)
      toolResult = await toolExecutor.execute(cardTool, {})
      const outcome = toolStepOutcome(cardTool, toolResult)
      const completedActivity: SchemeAgentToolActivity = {
        callId,
        sequence: sequence + 1,
        tool: cardTool,
        status: 'completed',
        summary: agentStepTitles[cardTool],
        ...(outcome.result ? { result: outcome.result } : {}),
        ...(outcome.points?.length ? { points: outcome.points } : {}),
        offsetMs: Date.now() - turnStartedAt,
        durationMs: Date.now() - startedAt,
      }
      queryActivities.push(completedActivity)
      await onActivity?.(completedActivity)
    }
    const directAnswer = directAnswerFromToolResult(cardTool, toolResult)
    const responseText = modelAnswered ? providerResult.analysis.responseText : directAnswer
    const queryResult = buildAgentQueryResult({
      tool: cardTool,
      result: toolResult,
      summary: directAnswer,
      sourceActivityCallIds: [
        ...new Set(
          queryActivities.flatMap((activity) =>
            activity.tool === cardTool && activity.status === 'completed' && activity.callId
              ? [activity.callId]
              : [],
          ),
        ),
      ],
    })
    if (!queryObjective.intentKey) {
      signal?.throwIfAborted()
      await bindConversationObjective(
        {
          objectiveId: queryObjective.id,
          intentKey: queryConfiguration.intentKey,
          status: 'completed',
        },
        actor,
      )
    }
    return {
      responseText,
      activitySummary: '查询已经完成。',
      activities: queryActivities,
      objectiveId: queryObjective.id,
      trace: schemeAgentTurnTraceSchema.parse({
        schemaVersion: 'scheme-agent-turn-trace.v1',
        presentation: queryResult ? queryTurnPresentation : textTurnPresentation,
        ...(queryResult ? { queryResult } : {}),
        providerTrace: providerResult.trace,
        outcome: {
          intent: providerResult.analysis.intent,
          result: 'response_only',
          facts: {},
          missingFactIds: [],
          suggestions: [],
          unsupportedRequests: providerResult.analysis.unsupportedRequests,
        },
        activities: queryActivities,
      }),
    }
  }
  if (providerResult.analysis.intent !== 'content_generate') {
    if (!objective.intentKey) {
      signal?.throwIfAborted()
      await resolveConversationObjective(
        {
          objectiveId: objective.id,
          status: providerResult.analysis.intent === 'unsafe_request' ? 'rejected' : 'completed',
          outcomeType: 'guidance',
        },
        actor,
      )
    }
    return {
      responseText: providerResult.analysis.responseText,
      activitySummary: '请求已经处理。',
      activities: providerResult.activities,
      objectiveId: objective.id,
      trace: schemeAgentTurnTraceSchema.parse({
        schemaVersion: 'scheme-agent-turn-trace.v1',
        presentation: textTurnPresentation,
        providerTrace: providerResult.trace,
        outcome: {
          intent: providerResult.analysis.intent,
          result: 'response_only',
          facts: {},
          missingFactIds: [],
          suggestions: [],
          unsupportedRequests: providerResult.analysis.unsupportedRequests,
        },
        activities: providerResult.activities,
      }),
    }
  }
  if (!objective.intentKey) {
    signal?.throwIfAborted()
    await bindConversationObjective(
      {
        objectiveId: objective.id,
        intentKey: CONTENT_GENERATE_INTENT_KEY,
        recipeKey: VOCABULARY_TRAINING_RECIPE_KEY,
        status: 'clarifying',
      },
      actor,
    )
  }
  const wordbookNotices: string[] = []
  const extractedFacts = rejectConflictingAlternativeObservations(
    providerResult.agentTurnOutput
      ? await mappedObservationFacts(
          providerResult.agentTurnOutput.factObservations,
          components.strategy.factDefinitions,
          wordbookNotices,
          actor,
        )
      : await mappedFacts(
          providerResult.analysis.facts,
          components.strategy.factDefinitions,
          priorFactState.evaluation.purposes,
        ),
    components.strategy,
  )
  const ignoredFacts: string[] = []
  const recordObservedFact = async (fact: ScopedFactValue) => {
    if (fact.value === undefined) {
      ignoredFacts.push(fact.factId)
      return
    }
    try {
      signal?.throwIfAborted()
      await recordConversationFact(
        {
          conversationId: parsed.data.conversationId,
          objectiveId: objective.id,
          factId: fact.factId,
          ...(fact.purpose ? { purpose: fact.purpose } : {}),
          state: 'confirmed',
          value: fact.value,
          sourceMessageId: userMessage.id,
        },
        actor,
      )
    } catch (error) {
      if (error instanceof ContentServiceError && error.code === 'VALIDATION_FAILED') {
        ignoredFacts.push(fact.factId)
        return
      }
      throw error
    }
  }
  // The purpose list and scheme-level Facts go first, so purpose-level Facts of newly named
  // purposes can be placed and an all-purposes observation reaches every listed purpose.
  const purposeListFactId = components.strategy.purposeListFactId
  for (const fact of [
    ...extractedFacts.filter((fact) => fact.factId === purposeListFactId),
    ...extractedFacts.filter((fact) => fact.factId !== purposeListFactId && !fact.purpose),
  ]) {
    await recordObservedFact(fact)
  }
  const purposeFacts = extractedFacts.filter((fact) => fact.purpose)
  const currentPurposes = purposeFacts.some((fact) => fact.purpose === ALL_PURPOSES)
    ? (await getConversationFactState(parsed.data.conversationId, actor)).evaluation.purposes
    : []
  for (const fact of expandAllPurposeFacts(purposeFacts, currentPurposes)) {
    await recordObservedFact(fact)
  }
  const descriptionDefinition = components.strategy.factDefinitions.find((definition) =>
    definition.consumers.includes('wordbook.description'),
  )
  const descriptionSuggestions: Record<string, string> = {}
  for (const observation of providerResult.agentTurnOutput?.factObservations ?? []) {
    if (
      observation.factId !== descriptionDefinition?.factId ||
      !observation.purpose ||
      observation.purpose === ALL_PURPOSES
    )
      continue
    const description = wordbookDescriptionSchema.safeParse(observation.value)
    if (description.success) descriptionSuggestions[observation.purpose] = description.data
  }
  const factState = await getConversationFactState(parsed.data.conversationId, actor)
  const { evaluation } = factState
  const turnResponseText = [providerResult.analysis.responseText, ...wordbookNotices].join('\n\n')
  const factLabel = (factId: string) =>
    components.strategy.factDefinitions.find((definition) => definition.factId === factId)
      ?.displayName
  const confirmedPoints = extractedFacts
    .filter((fact) => fact.value !== undefined && !ignoredFacts.includes(fact.factId))
    .map((fact) =>
      requirementPoint({
        kind: 'confirmed',
        factId: fact.factId,
        label: factLabel(fact.factId),
        purpose: fact.purpose,
        value: fact.value,
      }),
    )
  const suggestedPoints = (providerResult.agentTurnOutput?.factObservations ?? [])
    .filter((observation) => observation.kind === 'suggestion')
    .map((observation) =>
      requirementPoint({
        kind: 'suggested',
        factId: observation.factId,
        label: factLabel(observation.factId),
        purpose: observation.purpose,
        value: observation.value,
        reason: observation.sourceText,
      }),
    )
  if (confirmedPoints.length || suggestedPoints.length) {
    await publishServiceStep('record_requirements', {
      result: [
        confirmedPoints.length ? `确认 ${confirmedPoints.length} 项` : undefined,
        suggestedPoints.length ? `建议 ${suggestedPoints.length} 项` : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      points: [...confirmedPoints, ...suggestedPoints].slice(0, 12),
    })
  }
  const missingPoints = evaluation.missingFacts
    .slice(0, 8)
    .map((fact) =>
      stepPoint(
        `还缺 · ${fact.purposeName ? `${fact.purposeName} · ` : ''}${factLabel(fact.factId) ?? fact.factId}`,
      ),
    )
  const priorRecommendations = history.messages.flatMap((message) => {
    if (message.objectiveId !== objective.id || message.role !== 'assistant') return []
    const recommendation = wordRecommendationSchema.safeParse(message.structuredContent)
    return recommendation.success
      ? [{ ...recommendation.data, recommendedAt: message.createdAt }]
      : []
  })
  // Each purpose confirms its own word list; one purpose's pending list blocks the proposal.
  const pendingRecommendations: Array<{ purpose: string; words: string[]; fresh: boolean }> = []
  for (const purpose of evaluation.purposes) {
    const purposeFacts = scopedFacts(evaluation.normalizedFacts, purpose.scopeKey)
    const suggestedWords = recommendedWords(providerResult.agentTurnOutput, purpose.name)
    const previousRecommendation = priorRecommendations
      .filter((recommendation) => purposeScopeKey(recommendation.purpose) === purpose.scopeKey)
      .at(-1)
    const previousWords = outstandingRecommendedWords(
      previousRecommendation,
      factState.history.find(
        (fact) =>
          fact.factId === 'targetWords' &&
          fact.scopeKey === purpose.scopeKey &&
          fact.state === 'confirmed' &&
          fact.supersededAt === null,
      )?.createdAt,
    )
    const pendingWords = suggestedWords ?? previousWords
    if (
      (pendingWords && !recommendationIsConfirmed(pendingWords, purposeFacts.targetWords)) ||
      (evaluation.complete && !purposeFacts.targetWords && purposeFacts.requestedWordCount)
    ) {
      pendingRecommendations.push({
        purpose: purpose.name,
        words: pendingWords ?? [],
        fresh: suggestedWords !== undefined,
      })
    }
  }
  if (pendingRecommendations.length > 0) {
    for (const pending of pendingRecommendations) {
      if (!pending.fresh) continue
      const references = await resolveTargetWords(pending.words)
      const unregisteredWords =
        references?.flatMap((word) => (word.entityId ? [] : [word.displayValue])) ?? []
      signal?.throwIfAborted()
      await appendAgentMessage(
        {
          conversationId: parsed.data.conversationId,
          objectiveId: objective.id,
          idempotencyKey: `word-recommendation:${parsed.data.messageId}:${purposeScopeKey(pending.purpose)}`,
          role: 'assistant',
          kind: 'clarification',
          content: `已为“${pending.purpose}”推荐 ${pending.words.length} 个词，请查看完整词表后决定是否采用。`,
          structuredContent: {
            schemaVersion: 'word-recommendation.v1',
            purpose: pending.purpose,
            words: pending.words,
            unregisteredWords,
          },
        },
        actor,
      )
    }
    const listed = pendingRecommendations.filter((pending) => pending.words.length > 0)
    await publishServiceStep('next_step', {
      result: listed.length > 0 ? '推荐词表待你确认' : '需要完整的推荐词表',
      points: listed.map((pending) =>
        stepPoint(`${pending.purpose}：${pending.words.length} 个词`),
      ),
    })
    return {
      responseText: [
        turnResponseText,
        ignoredFacts.includes('targetWords')
          ? '有单词不符合词形要求（1–120 个字符），请调整后再采用这组词；不会替换成其他已有词。'
          : listed.length > 0
            ? listed
                .map(
                  (pending) =>
                    `“${pending.purpose}”的推荐词表共 ${pending.words.length} 个词，尚未确认。`,
                )
                .concat('请查看词表后采用或提出调整要求。')
                .join('')
            : '选词方向已明确，但完整词表尚未确认。请继续要求提供完整推荐词表，确认后再形成方案。',
      ].join('\n\n'),
      activitySummary: '等待确认推荐词表。',
      activities: providerResult.activities,
      objectiveId: objective.id,
      trace: schemeAgentTurnTraceSchema.parse({
        schemaVersion: 'scheme-agent-turn-trace.v1',
        presentation:
          listed.length > 0 ? wordRecommendationTurnPresentation : clarificationTurnPresentation,
        providerTrace: providerResult.trace,
        outcome: {
          intent: 'content_generate',
          result: 'clarification',
          facts: providerResult.analysis.facts,
          missingFactIds: ['targetWords'],
          suggestions: providerResult.analysis.suggestions,
          unsupportedRequests: [...providerResult.analysis.unsupportedRequests, ...ignoredFacts],
        },
        activities: providerResult.activities,
      }),
    }
  }
  // A wordbook that could not be resolved must not silently fall back to a new one.
  if (evaluation.complete && wordbookNotices.length === 0) {
    signal?.throwIfAborted()
    const proposal = await createApprovedGenerationSchemeProposal(
      {
        conversationId: parsed.data.conversationId,
        objectiveId: objective.id,
        title: '内容生成方案',
        idempotencyKey: parsed.data.messageId,
        descriptionSuggestions,
      },
      actor,
    )
    await publishServiceStep('next_step', { result: '要求已齐全，方案待你确认' })
    return {
      responseText: `${turnResponseText}\n\n内容要求已补齐。请核对方案名称和词条范围后确认。`,
      activitySummary: '方案已经整理完成。',
      activities: providerResult.activities,
      proposalId: proposal.id,
      objectiveId: objective.id,
      trace: schemeAgentTurnTraceSchema.parse({
        schemaVersion: 'scheme-agent-turn-trace.v1',
        presentation: schemeTurnPresentation,
        providerTrace: providerResult.trace,
        outcome: {
          intent: 'content_generate',
          result: 'proposal',
          facts: providerResult.analysis.facts,
          missingFactIds: [],
          suggestions: providerResult.analysis.suggestions,
          unsupportedRequests: [...providerResult.analysis.unsupportedRequests, ...ignoredFacts],
        },
        activities: providerResult.activities,
      }),
    }
  }
  const nextStep = evaluation.nextStep
  const nextDefinitions =
    nextStep?.kind === 'facts'
      ? nextStep.factIds.flatMap((factId) =>
          components.strategy.factDefinitions.filter((definition) => definition.factId === factId),
        )
      : []
  const turnSuggestions: TurnSuggestion[] = providerResult.agentTurnOutput
    ? providerResult.agentTurnOutput.factObservations
        .filter((observation) => observation.kind === 'suggestion')
        .map((observation) => ({
          fieldId: observation.factId,
          ...(observation.purpose ? { purpose: observation.purpose } : {}),
          value: observation.value,
          reason: observation.sourceText,
        }))
    : (providerResult.analysis.suggestions ?? [])
  const questionSet =
    nextDefinitions.length > 0
      ? questionSetFor(
          nextDefinitions,
          nextStep?.purposeName,
          evaluation.normalizedFacts,
          turnSuggestions,
        )
      : null
  const stepLabel = nextDefinitions.map((definition) => definition.displayName).join('、')
  if (questionSet) {
    signal?.throwIfAborted()
    const questionMessage = await appendAgentMessage(
      {
        conversationId: parsed.data.conversationId,
        objectiveId: objective.id,
        idempotencyKey: `clarification:${parsed.data.messageId}`,
        role: 'assistant',
        kind: 'clarification',
        content: `还需要确认${nextStep?.purposeName ? `“${nextStep.purposeName}”的` : ''}${stepLabel}。下面是可选建议，也可以填写自己的要求。`,
        structuredContent: questionSet,
      },
      actor,
    )
    if (descriptionDefinition) {
      for (const [purpose, value] of Object.entries(descriptionSuggestions)) {
        if (!evaluation.purposes.some((entry) => entry.name === purpose)) continue
        signal?.throwIfAborted()
        await recordConversationFact(
          {
            conversationId: parsed.data.conversationId,
            objectiveId: objective.id,
            factId: descriptionDefinition.factId,
            purpose,
            state: 'suggestion',
            value,
            sourceMessageId: questionMessage.id,
          },
          actor,
        )
      }
    }
    for (const definition of nextDefinitions) {
      for (const suggestion of turnSuggestions) {
        if (!suggestionMatches(suggestion, definition.factId, nextStep?.purposeName)) continue
        try {
          const suggestionValue =
            providerResult.agentTurnOutput !== undefined
              ? await resolvedObservationValue(
                  definition,
                  suggestion.value,
                  nextStep?.purposeName,
                  actor,
                )
              : definition.valueType === 'entity_ref_list'
                ? await resolveTargetWords(
                    parseConfiguredFactAnswer(
                      definition,
                      z.string().parse(suggestion.value),
                    ) as unknown as string[],
                  )
                : parseConfiguredFactAnswer(definition, z.string().parse(suggestion.value))
          if (suggestionValue === undefined) continue
          signal?.throwIfAborted()
          await recordConversationFact(
            {
              conversationId: parsed.data.conversationId,
              objectiveId: objective.id,
              factId: definition.factId,
              ...(nextStep?.purposeName ? { purpose: nextStep.purposeName } : {}),
              state: 'suggestion',
              value: suggestionValue,
              sourceMessageId: questionMessage.id,
            },
            actor,
          )
        } catch (error) {
          if (error instanceof ContentServiceError && error.code === 'VALIDATION_FAILED') continue
          throw error
        }
      }
    }
  }
  await publishServiceStep('next_step', {
    result: stepLabel
      ? `请确认${nextStep?.purposeName ? `“${nextStep.purposeName}”的` : ''}${stepLabel}`
      : wordbookNotices.length
        ? '请确认词本去向'
        : missingPoints.length
          ? `还缺 ${evaluation.missingFacts.length} 项要求`
          : '等你继续说明',
    points: missingPoints,
  })
  const unresolvedGroup =
    nextStep?.kind === 'alternative'
      ? components.strategy.requirementGroups.find((group) => group.groupId === nextStep.groupId)
      : undefined
  return {
    responseText: [
      turnResponseText,
      unresolvedGroup?.operator === 'one_of'
        ? `${nextStep?.purposeName ? `关于“${nextStep.purposeName}”：` : ''}${alternativeFollowUpText(
            unresolvedGroup,
            factDisplayName(components.strategy),
          )}`
        : undefined,
      nextDefinitions.length > 0 && !questionSet
        ? `${nextStep?.purposeName ? `关于“${nextStep.purposeName}”：` : ''}${nextDefinitions
            .map((definition) => definition.description)
            .join(' ')} 请直接告诉我你的具体要求；如果表述模糊，我会先给建议再请你确认。`
        : undefined,
    ]
      .filter(Boolean)
      .join(' '),
    activitySummary: '已整理本轮提供的信息。',
    activities: providerResult.activities,
    ...(questionSet ? { questionSetId: questionSet.questionSetId } : {}),
    objectiveId: objective.id,
    trace: schemeAgentTurnTraceSchema.parse({
      schemaVersion: 'scheme-agent-turn-trace.v1',
      presentation: clarificationTurnPresentation,
      providerTrace: providerResult.trace,
      outcome: {
        intent: 'content_generate',
        result: 'clarification',
        facts: providerResult.analysis.facts,
        missingFactIds: evaluation.missingFactIds,
        suggestions: providerResult.analysis.suggestions,
        unsupportedRequests: [...providerResult.analysis.unsupportedRequests, ...ignoredFacts],
      },
      activities: providerResult.activities,
    }),
  }
}

export async function submitConfigurableClarificationAnswers(
  rawInput: unknown,
  actor: ContentActor,
) {
  const parsed = submitAnswerSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('澄清答案格式不正确', 'VALIDATION_FAILED')
  }
  const objective = await getForegroundConversationObjective(parsed.data.conversationId, actor)
  if (!objective || objective.intentKey !== CONTENT_GENERATE_INTENT_KEY) {
    throw new ContentServiceError('当前没有等待澄清的内容生成目标', 'INVALID_STATE')
  }
  const components = await loadFrozenObjectiveComponents(parsed.data.conversationId, objective)
  const history = await listAgentConversationMessages(parsed.data.conversationId, actor)
  const questionMessage = history.messages.find(
    (message) =>
      message.kind === 'clarification' &&
      message.role === 'assistant' &&
      message.structuredContent?.questionSetId === parsed.data.questionSetId,
  )
  const questionSet = agentClarificationQuestionSetSchema.safeParse(
    questionMessage?.structuredContent,
  )
  if (
    !questionMessage ||
    !questionSet.success ||
    questionSet.data.schemaVersion !== 'scheme-clarification.v5'
  ) {
    throw new ContentServiceError('动态澄清卡不存在或已经失效', 'NOT_FOUND')
  }
  // Every question of the group must be answered; the answers are kept together or not at all.
  const answered = []
  for (const question of questionSet.data.questions) {
    const rawAnswer = parsed.data.answers[question.id]
    const definition = components.strategy.factDefinitions.find(
      (fact) => fact.factId === question.factId,
    )
    if (!definition || !rawAnswer) {
      throw new ContentServiceError(`请填写${question.label}`, 'VALIDATION_FAILED')
    }
    const notices: string[] = []
    const value =
      definition.valueType === 'entity_ref_list'
        ? await resolveTargetWords(
            parseConfiguredFactAnswer(definition, rawAnswer) as unknown as string[],
          )
        : definition.valueType === 'entity_ref'
          ? await resolvedObservationValue(
              definition,
              parseConfiguredFactAnswer(definition, rawAnswer),
              question.purpose,
              actor,
              notices,
            )
          : (question.answerOptions.find((option) => option.value === rawAnswer)?.items ??
            parseConfiguredFactAnswer(definition, rawAnswer))
    if (value === undefined) {
      throw new ContentServiceError(
        notices[0] ?? '指定单词不符合词形要求（1–120 个字符）',
        'VALIDATION_FAILED',
      )
    }
    answered.push({ question, definition, rawAnswer, value })
  }
  const userMessage = await appendAgentMessage(
    {
      conversationId: parsed.data.conversationId,
      objectiveId: objective.id,
      idempotencyKey: parsed.data.idempotencyKey,
      role: 'user',
      kind: 'clarification',
      content: `已确认 ${answered.map((entry) => entry.question.label).join('、')}。`,
      structuredContent: {
        schemaVersion: 'scheme-clarification-answer.v1',
        questionSetId: parsed.data.questionSetId,
        answers: Object.fromEntries(answered.map((entry) => [entry.question.id, entry.rawAnswer])),
      },
      ...(parsed.data.modelSelection
        ? {
            modelSelection: parsed.data.modelSelection,
            modelSelectionHash: stableGenerationHash(parsed.data.modelSelection),
          }
        : {}),
    },
    actor,
  )
  const recorded = await recordConversationFacts(
    answered.map((entry) => ({
      conversationId: parsed.data.conversationId,
      objectiveId: objective.id,
      factId: entry.definition.factId,
      ...(entry.question.purpose ? { purpose: entry.question.purpose } : {}),
      state: 'confirmed',
      value: entry.value,
      sourceMessageId: userMessage.id,
    })),
    actor,
  )
  // Still incomplete: the assistant continues from these answers in a follow-up Turn.
  if (!recorded.evaluation.complete) {
    return { facts: recorded.facts, answerMessageId: userMessage.id }
  }
  const proposal = await createApprovedGenerationSchemeProposal(
    {
      conversationId: parsed.data.conversationId,
      objectiveId: objective.id,
      title: '内容生成方案',
      idempotencyKey: parsed.data.questionSetId,
    },
    actor,
  )
  return { facts: recorded.facts, proposal }
}
