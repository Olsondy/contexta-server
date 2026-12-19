import { and, asc, eq, inArray, max, ne, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversationFacts,
  agentConversationObjectives,
  agentConversations,
  agentMessages,
  contentThemes,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { normalizeLemma } from '@/modules/content/word-rules'
import type { WordbookReference, WordReference } from './agent-configuration-contracts'
import {
  type ConfirmedFactValues,
  evaluateClarificationStrategy,
  nestConfirmedFacts,
  purposeScopeKey,
  scopedFacts,
  validateConfirmedFactValue,
} from './clarification-strategy-runtime'
import { conversationRecipe, readObjectiveConfiguration } from './conversation-configuration'
import { findLearningPurpose, findWordbookForJoining } from './learning-purpose-service'
import { stableGenerationHash } from './stable-hash'

const recordFactSchema = z.strictObject({
  conversationId: z.uuid(),
  objectiveId: z.uuid(),
  factId: z.string().trim().min(1).max(120),
  /** Purpose name for purpose-level Facts; must be absent for scheme-level Facts. */
  purpose: z.string().trim().min(1).max(80).optional(),
  state: z.enum(['suggestion', 'confirmed']),
  value: z.unknown(),
  sourceMessageId: z.uuid(),
  confidence: z.number().min(0).max(1).optional(),
})

function assertFactWrite(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { generationConfig: ['write'] })) {
    throw new ContentServiceError('当前角色无权记录 Agent Facts', 'INSUFFICIENT_PERMISSION')
  }
}

function validationError(message: string, details?: Record<string, string[]>): ContentServiceError {
  return new ContentServiceError(message, 'VALIDATION_FAILED', details)
}

async function loadConversationStrategy(
  conversationId: string,
  handle: DbHandle,
  requestedObjectiveId?: string,
) {
  const [objective] = await handle
    .select()
    .from(agentConversationObjectives)
    .where(
      and(
        eq(agentConversationObjectives.conversationId, conversationId),
        requestedObjectiveId
          ? eq(agentConversationObjectives.id, requestedObjectiveId)
          : inArray(agentConversationObjectives.status, [
              'understanding',
              'clarifying',
              'awaiting_confirmation',
            ]),
      ),
    )
    .orderBy(asc(agentConversationObjectives.sequence))
    .limit(1)
  const [conversation] = await handle
    .select()
    .from(agentConversations)
    .where(eq(agentConversations.id, conversationId))
    .limit(1)
  if (!conversation || conversation.archivedAt) {
    throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
  }
  if (conversation.mode !== 'content_operations') {
    throw new ContentServiceError('当前会话没有冻结 Clarification Strategy', 'INVALID_STATE')
  }
  const { configuration } = readObjectiveConfiguration(objective, conversation)
  const { strategy } = conversationRecipe(configuration, objective?.recipeKey)
  return { conversation, strategy, objectiveId: objective?.id ?? null }
}

/** Confirmed Facts with purpose-level Facts nested under `purposes` by scope key. */
async function currentConfirmedFacts(
  conversationId: string,
  handle: DbHandle,
  objectiveId?: string | null,
): Promise<ConfirmedFactValues> {
  const rows = await handle
    .select({
      factId: agentConversationFacts.factId,
      scopeKey: agentConversationFacts.scopeKey,
      value: agentConversationFacts.value,
    })
    .from(agentConversationFacts)
    .where(
      and(
        eq(agentConversationFacts.conversationId, conversationId),
        objectiveId ? eq(agentConversationFacts.objectiveId, objectiveId) : undefined,
        eq(agentConversationFacts.state, 'confirmed'),
      ),
    )
    .orderBy(asc(agentConversationFacts.createdAt))
  return nestConfirmedFacts(rows)
}

export async function getConversationFactState(conversationId: string, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { generationConfig: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看 Agent Facts', 'INSUFFICIENT_PERMISSION')
  }
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) throw validationError('Agent 会话标识不正确')
  const { strategy, objectiveId } = await loadConversationStrategy(parsedId.data, db)
  const [history, confirmedFacts] = await Promise.all([
    db
      .select()
      .from(agentConversationFacts)
      .where(
        and(
          eq(agentConversationFacts.conversationId, parsedId.data),
          objectiveId ? eq(agentConversationFacts.objectiveId, objectiveId) : undefined,
        ),
      )
      .orderBy(asc(agentConversationFacts.createdAt)),
    currentConfirmedFacts(parsedId.data, db, objectiveId),
  ])
  return {
    history,
    confirmedFacts,
    evaluation: evaluateClarificationStrategy(strategy, confirmedFacts),
  }
}

function parseRecordFact(rawInput: unknown) {
  const parsed = recordFactSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw validationError('Agent Fact 格式不正确', {
      facts: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    })
  }
  return parsed
}

export async function recordConversationFact(rawInput: unknown, actor: ContentActor) {
  assertFactWrite(actor)
  const parsed = parseRecordFact(rawInput)
  return db.transaction((tx) => recordConversationFactWithTx(parsed, actor, tx))
}

/** Records several Facts, typically one question group's answers: all are kept or none is. */
export async function recordConversationFacts(rawInputs: readonly unknown[], actor: ContentActor) {
  assertFactWrite(actor)
  const parsed = rawInputs.map(parseRecordFact)
  if (parsed.length === 0) throw validationError('至少需要一个 Agent Fact')
  return db.transaction(async (tx) => {
    const recorded = []
    for (const input of parsed) recorded.push(await recordConversationFactWithTx(input, actor, tx))
    const last = recorded.at(-1)
    if (!last) throw validationError('至少需要一个 Agent Fact')
    return { facts: recorded.map((entry) => entry.fact), evaluation: last.evaluation }
  })
}

async function recordConversationFactWithTx(
  parsed: { data: z.infer<typeof recordFactSchema> },
  actor: ContentActor,
  tx: DbTransaction,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`conversation-facts:${parsed.data.conversationId}`}, 0))`,
  )
  const { strategy, objectiveId } = await loadConversationStrategy(
    parsed.data.conversationId,
    tx,
    parsed.data.objectiveId,
  )
  if (!objectiveId) {
    throw validationError('Agent Fact 必须归属于有效的对话目标')
  }
  const definition = strategy.factDefinitions.find(
    (candidate) => candidate.factId === parsed.data.factId,
  )
  if (!definition) throw validationError(`Strategy 未注册 Fact：${parsed.data.factId}`)
  if (definition.scope === 'scheme' && parsed.data.purpose) {
    throw validationError(`方案级 Fact 不能指定学习用途：${parsed.data.factId}`)
  }
  if (definition.scope === 'purpose' && !parsed.data.purpose) {
    throw validationError(`用途级 Fact 必须指定学习用途：${parsed.data.factId}`)
  }
  const scopeKey = parsed.data.purpose ? purposeScopeKey(parsed.data.purpose) : ''
  const [sourceMessage, confirmedFacts, latestRevision] = await Promise.all([
    tx
      .select({ role: agentMessages.role })
      .from(agentMessages)
      .where(
        and(
          eq(agentMessages.id, parsed.data.sourceMessageId),
          eq(agentMessages.conversationId, parsed.data.conversationId),
          eq(agentMessages.objectiveId, objectiveId),
        ),
      )
      .limit(1),
    currentConfirmedFacts(parsed.data.conversationId, tx, objectiveId),
    tx
      .select({ value: max(agentConversationFacts.revision) })
      .from(agentConversationFacts)
      .where(
        and(
          eq(agentConversationFacts.conversationId, parsed.data.conversationId),
          eq(agentConversationFacts.factId, parsed.data.factId),
          eq(agentConversationFacts.scopeKey, scopeKey),
        ),
      ),
  ])
  if (scopeKey) {
    const purposes = evaluateClarificationStrategy(strategy, confirmedFacts).purposes
    if (!purposes.some((purpose) => purpose.scopeKey === scopeKey)) {
      throw validationError(`学习用途“${parsed.data.purpose}”不在已确认的用途清单中`)
    }
  }
  const message = sourceMessage[0]
  if (!message) throw validationError('Fact 来源消息不属于当前会话')
  if (
    (parsed.data.state === 'confirmed' && message.role !== 'user') ||
    (parsed.data.state === 'suggestion' && message.role !== 'assistant')
  ) {
    throw validationError(
      parsed.data.state === 'confirmed'
        ? '只有用户消息可以成为 confirmed Fact 的来源'
        : 'Suggestion 必须来自 Assistant 消息',
    )
  }
  const alternativeFactsToSupersede =
    parsed.data.state === 'confirmed'
      ? strategy.requirementGroups.flatMap((group) => {
          if (group.operator !== 'one_of' || group.scope !== definition.scope) return []
          const selected = group.alternatives.find((alternative) =>
            alternative.factIds.includes(parsed.data.factId),
          )
          if (!selected) return []
          return group.alternatives
            .filter((alternative) => alternative.alternativeId !== selected.alternativeId)
            .flatMap((alternative) => alternative.factIds)
        })
      : []
  const retainedScopeFacts = Object.fromEntries(
    Object.entries(scopedFacts(confirmedFacts, scopeKey)).filter(
      ([factId]) => !alternativeFactsToSupersede.includes(factId),
    ),
  )
  const candidateFacts = {
    ...(scopeKey ? scopedFacts(confirmedFacts, '') : {}),
    ...retainedScopeFacts,
    [parsed.data.factId]: parsed.data.value,
  }
  const checked = validateConfirmedFactValue(definition, parsed.data.value, candidateFacts)
  if (!checked.success) {
    throw validationError('Fact 值未通过 Strategy 校验', {
      [parsed.data.factId]: checked.messages,
    })
  }
  if (definition.valueType === 'entity_ref_list') {
    // Registered words must match their real rows; archived ones are reported at approval.
    // Unregistered lemmas only need a consistent normalized form until approval registers them.
    const references = checked.value as WordReference[]
    const registeredIds = references.flatMap((reference) =>
      reference.entityId ? [reference.entityId] : [],
    )
    const entityRows = registeredIds.length
      ? await tx
          .select({ id: words.id, lemma: words.lemma, normalizedLemma: words.normalizedLemma })
          .from(words)
          .where(inArray(words.id, registeredIds))
      : []
    const entitiesById = new Map(entityRows.map((word) => [word.id, word]))
    if (
      references.some((reference) => {
        if (!reference.entityId) {
          return normalizeLemma(reference.displayValue) !== reference.normalizedValue
        }
        const word = entitiesById.get(reference.entityId)
        return (
          !word ||
          word.lemma !== reference.displayValue ||
          word.normalizedLemma !== reference.normalizedValue
        )
      })
    ) {
      throw validationError('指定单词必须是真实基础词条或词形一致的待登记单词')
    }
  }
  if (
    definition.valueType === 'entity_ref' &&
    definition.validation?.type === 'entity_ref' &&
    definition.validation.entityType === 'content_theme'
  ) {
    const reference = checked.value as { entityId: string; displayValue: string }
    const [owner] = await tx
      .select({ theme: contentThemes })
      .from(contentThemes)
      .where(eq(contentThemes.id, reference.entityId))
    // The named theme must be exactly this entity: a misremembered name is not a match.
    if (!owner || owner.theme.archivedAt || owner.theme.name !== reference.displayValue)
      throw validationError('目标主题必须是未归档的已有主题')
  } else if (definition.valueType === 'entity_ref') {
    // A named wordbook must be a real, active wordbook of this very purpose (ADR 0078).
    const reference = checked.value as WordbookReference
    const [wordbook, purpose] = await Promise.all([
      findWordbookForJoining(reference.entityId, tx),
      parsed.data.purpose ? findLearningPurpose(parsed.data.purpose, tx) : null,
    ])
    if (
      !wordbook ||
      wordbook.archivedAt ||
      wordbook.themeArchivedAt ||
      purpose?.archivedAt ||
      wordbook.name !== reference.displayValue ||
      wordbook.purposeId !== purpose?.id
    ) {
      throw validationError('目标词本必须是该学习用途下未归档的已有词本，且其主题未归档')
    }
  }
  const purposeNames =
    parsed.data.factId === strategy.purposeListFactId && Array.isArray(checked.value)
      ? checked.value.filter((value): value is string => typeof value === 'string')
      : parsed.data.purpose
        ? [parsed.data.purpose]
        : []
  for (const name of purposeNames) {
    const purpose = await findLearningPurpose(name, tx)
    if (purpose?.archivedAt) throw new ContentServiceError('学习用途已归档', 'INVALID_STATE')
  }
  if (parsed.data.state === 'confirmed') {
    await tx
      .update(agentConversationFacts)
      .set({ state: 'superseded', supersededAt: new Date() })
      .where(
        and(
          eq(agentConversationFacts.conversationId, parsed.data.conversationId),
          eq(agentConversationFacts.objectiveId, objectiveId),
          eq(agentConversationFacts.scopeKey, scopeKey),
          inArray(agentConversationFacts.factId, [
            parsed.data.factId,
            ...alternativeFactsToSupersede,
          ]),
          eq(agentConversationFacts.state, 'confirmed'),
        ),
      )
    if (parsed.data.factId === strategy.purposeListFactId) {
      // A purpose removed from the list takes its confirmed Facts with it.
      const remaining = evaluateClarificationStrategy(strategy, {
        [parsed.data.factId]: checked.value,
      }).purposes.map((purpose) => purpose.scopeKey)
      await tx
        .update(agentConversationFacts)
        .set({ state: 'superseded', supersededAt: new Date() })
        .where(
          and(
            eq(agentConversationFacts.conversationId, parsed.data.conversationId),
            eq(agentConversationFacts.objectiveId, objectiveId),
            eq(agentConversationFacts.state, 'confirmed'),
            ne(agentConversationFacts.scopeKey, ''),
            remaining.length ? notInArray(agentConversationFacts.scopeKey, remaining) : undefined,
          ),
        )
    }
  }
  const [created] = await tx
    .insert(agentConversationFacts)
    .values({
      conversationId: parsed.data.conversationId,
      objectiveId,
      factId: parsed.data.factId,
      scopeKey,
      revision: Number(latestRevision[0]?.value ?? 0) + 1,
      state: parsed.data.state,
      value: checked.value,
      valueHash: stableGenerationHash(checked.value),
      sourceMessageId: parsed.data.sourceMessageId,
      confidenceBasisPoints:
        parsed.data.confidence === undefined
          ? undefined
          : Math.round(parsed.data.confidence * 10_000),
      createdByAdminUserId: actor.adminUserId,
    })
    .returning()
  if (!created) throw new ContentServiceError('记录 Agent Fact 失败', 'INVALID_STATE')
  await appendAuditLog(
    actor,
    {
      action: `agent_fact.${created.state}`,
      targetType: 'agent_conversation_fact',
      targetId: created.id,
      metadata: {
        conversationId: created.conversationId,
        objectiveId: created.objectiveId,
        factId: created.factId,
        ...(created.scopeKey ? { scopeKey: created.scopeKey } : {}),
        revision: created.revision,
        valueHash: created.valueHash,
      },
    },
    tx,
  )
  const nextConfirmedFacts =
    created.state === 'confirmed'
      ? await currentConfirmedFacts(parsed.data.conversationId, tx, objectiveId)
      : confirmedFacts
  return {
    fact: created,
    evaluation: evaluateClarificationStrategy(strategy, nextConfirmedFacts),
  }
}
