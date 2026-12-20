import { and, asc, desc, eq, isNull, max, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversationObjectives,
  agentConversations,
  agentMessages,
  agentProposals,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import type { AgentConfigurationResolution } from './agent-configuration-resolver'
import {
  agentClarificationAnswerSetSchema,
  agentClarificationQuestionSetSchema,
  agentProposalKinds,
  agentProposalKindsByMode,
  agentToolNames,
  agentToolNamesByMode,
} from './agent-contracts'
import { CONVERSATION_TITLE_MAX_LENGTH } from './conversation-title'
import { schemeAgentTraceSchema, schemeAgentTurnTraceSchema } from './scheme-chat-contracts'
import { explicitSchemeTurnModelSelectionSchema } from './scheme-turn-model-contracts'
import { stableGenerationHash } from './stable-hash'
import { wordRecommendationSchema } from './word-recommendation'

const modeSchema = z.literal('content_operations')
const proposalKindSchema = z.enum(agentProposalKinds)
const proposalStatusSchema = z.enum(['rejected', 'expired', 'conflicted'])
const proposalRecordSchema = z.record(z.string(), z.unknown())

const targetTypesByMode = {
  content_operations: ['approved_generation_scheme'],
} as const satisfies Record<z.infer<typeof modeSchema>, readonly string[]>

const createConversationSchema = z
  .strictObject({
    mode: modeSchema,
    targetType: z.string().trim().min(1).max(80).optional(),
    targetId: z.string().trim().min(1).max(160).optional(),
    title: z.string().trim().min(1).max(160).optional(),
  })
  .refine((value) => Boolean(value.targetType) === Boolean(value.targetId), {
    message: '目标类型与目标标识必须同时提供',
    path: ['targetId'],
  })

const messageBaseShape = {
  conversationId: z.uuid(),
  objectiveId: z.uuid(),
  idempotencyKey: z.string().trim().min(1).max(160),
  status: z.enum(['completed', 'interrupted']).default('completed'),
}

const appendMessageSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== 'object' || 'kind' in value) return value
    return { ...value, kind: 'text' }
  },
  z.discriminatedUnion('kind', [
    z.discriminatedUnion('role', [
      z.strictObject({
        ...messageBaseShape,
        role: z.literal('user'),
        kind: z.literal('text'),
        content: z.string().trim().min(1).max(40_000),
        modelSelection: explicitSchemeTurnModelSelectionSchema.optional(),
        modelSelectionHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/u)
          .optional(),
      }),
      z.strictObject({
        ...messageBaseShape,
        role: z.literal('assistant'),
        kind: z.literal('text'),
        content: z.string().trim().min(1).max(40_000),
        structuredContent: z.union([schemeAgentTraceSchema, schemeAgentTurnTraceSchema]).optional(),
      }),
    ]),
    z.strictObject({
      ...messageBaseShape,
      role: z.literal('tool'),
      kind: z.literal('activity'),
      content: z.string().trim().min(1).max(40_000).optional(),
      structuredContent: z.strictObject({
        tool: z.enum(agentToolNames),
        status: z.enum(['started', 'completed', 'failed']),
        summary: z.string().trim().min(1).max(500),
        result: z.string().trim().min(1).max(500).optional(),
        callId: z.string().trim().min(1).max(160).optional(),
        sequence: z.number().int().positive().optional(),
        offsetMs: z.number().int().nonnegative().optional(),
        durationMs: z.number().int().nonnegative().optional(),
      }),
    }),
    z.discriminatedUnion('role', [
      z.strictObject({
        ...messageBaseShape,
        role: z.literal('assistant'),
        kind: z.literal('clarification'),
        content: z.string().trim().min(1).max(40_000),
        structuredContent: z.union([agentClarificationQuestionSetSchema, wordRecommendationSchema]),
      }),
      z.strictObject({
        ...messageBaseShape,
        role: z.literal('user'),
        kind: z.literal('clarification'),
        content: z.string().trim().min(1).max(40_000),
        structuredContent: agentClarificationAnswerSetSchema,
        // The model the operator had selected; the Turn that continues after these answers runs on it.
        modelSelection: explicitSchemeTurnModelSelectionSchema.optional(),
        modelSelectionHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/u)
          .optional(),
      }),
    ]),
    z.strictObject({
      ...messageBaseShape,
      role: z.literal('assistant'),
      kind: z.literal('proposal_reference'),
      content: z.string().trim().min(1).max(40_000).optional(),
      structuredContent: z.strictObject({
        proposalId: z.uuid(),
        kind: proposalKindSchema,
      }),
    }),
  ]),
)

const createProposalSchema = z.strictObject({
  conversationId: z.uuid(),
  objectiveId: z.uuid(),
  kind: proposalKindSchema,
  targetType: z.string().trim().min(1).max(80),
  targetId: z.string().trim().min(1).max(160).optional(),
  schemaVersion: z.string().trim().min(1).max(120),
  inputSummary: proposalRecordSchema,
  body: proposalRecordSchema,
  expectedTargetVersion: z.string().trim().min(1).max(512).optional(),
})

const applyProposalSchema = z.strictObject({
  proposalId: z.uuid(),
  expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  expectedTargetVersion: z.string().trim().min(1).max(512).optional(),
})

function assertReadPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容方案', 'INSUFFICIENT_PERMISSION')
  }
}

function assertWritePermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权修改内容方案', 'INSUFFICIENT_PERMISSION')
  }
}

function assertTargetScope(
  actor: ContentActor,
  conversation: Pick<typeof agentConversations.$inferSelect, 'mode' | 'targetType'>,
): void {
  if (conversation.targetType === 'word') {
    if (!hasAdminPermission(actor.role, { content: ['read'] })) {
      throw new ContentServiceError('当前角色无权查看该词条会话', 'INSUFFICIENT_PERMISSION')
    }
    return
  }
  if (!hasAdminPermission(actor.role, { generationConfig: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看该内容方案会话', 'INSUFFICIENT_PERMISSION')
  }
}

function assertConversationTarget(
  conversation: Pick<typeof agentConversations.$inferSelect, 'mode' | 'targetType' | 'targetId'>,
): void {
  if (
    conversation.targetType &&
    !(targetTypesByMode[conversation.mode] as readonly string[]).includes(conversation.targetType)
  ) {
    throw new ContentServiceError('Agent 会话目标与工作模式不一致', 'INVALID_STATE')
  }
}

function assertProposalScope(
  conversation: Pick<typeof agentConversations.$inferSelect, 'mode' | 'targetType' | 'targetId'>,
  proposal: Pick<z.infer<typeof createProposalSchema>, 'kind' | 'targetType' | 'targetId'>,
): void {
  assertConversationTarget(conversation)
  if (!(agentProposalKindsByMode[conversation.mode] as readonly string[]).includes(proposal.kind)) {
    throw new ContentServiceError('Agent 提案类型与工作模式不一致', 'VALIDATION_FAILED')
  }
  if (!(targetTypesByMode[conversation.mode] as readonly string[]).includes(proposal.targetType)) {
    throw new ContentServiceError('Agent 提案目标与工作模式不一致', 'VALIDATION_FAILED')
  }
  if (
    conversation.targetType &&
    (conversation.targetType !== proposal.targetType || conversation.targetId !== proposal.targetId)
  ) {
    throw new ContentServiceError('Agent 提案超出当前会话目标范围', 'CONFLICT')
  }
}

async function assertMessageScope(
  conversation: Pick<typeof agentConversations.$inferSelect, 'id' | 'mode'>,
  message: z.infer<typeof appendMessageSchema>,
  tx: DbTransaction,
): Promise<void> {
  const [objective] = await tx
    .select({ id: agentConversationObjectives.id })
    .from(agentConversationObjectives)
    .where(
      and(
        eq(agentConversationObjectives.id, message.objectiveId),
        eq(agentConversationObjectives.conversationId, conversation.id),
      ),
    )
    .limit(1)
  if (!objective) {
    throw new ContentServiceError('消息引用的对话目标不存在', 'VALIDATION_FAILED')
  }
  if (
    message.kind === 'activity' &&
    !(agentToolNamesByMode[conversation.mode] as readonly string[]).includes(
      message.structuredContent.tool,
    )
  ) {
    throw new ContentServiceError('Agent 工具摘要与工作模式不一致', 'VALIDATION_FAILED')
  }
  if (message.kind !== 'proposal_reference') return
  if (
    !(agentProposalKindsByMode[conversation.mode] as readonly string[]).includes(
      message.structuredContent.kind,
    )
  ) {
    throw new ContentServiceError('Agent 提案引用与工作模式不一致', 'VALIDATION_FAILED')
  }
  const [proposal] = await tx
    .select({ id: agentProposals.id, kind: agentProposals.kind })
    .from(agentProposals)
    .where(
      and(
        eq(agentProposals.id, message.structuredContent.proposalId),
        eq(agentProposals.conversationId, conversation.id),
      ),
    )
    .limit(1)
  if (!proposal || proposal.kind !== message.structuredContent.kind) {
    throw new ContentServiceError('Agent 提案引用不存在或不属于当前会话', 'VALIDATION_FAILED')
  }
}

function messageFingerprint(message: {
  role: (typeof agentMessages.$inferSelect)['role']
  kind: (typeof agentMessages.$inferSelect)['kind']
  status: (typeof agentMessages.$inferSelect)['status']
  content?: string | null
  structuredContent?: Record<string, unknown> | null
  modelSelection?: unknown
  modelSelectionHash?: string | null
}): string {
  return stableGenerationHash({
    role: message.role,
    kind: message.kind,
    status: message.status,
    content: message.content ?? undefined,
    structuredContent: message.structuredContent ?? undefined,
    modelSelection: message.modelSelection ?? undefined,
    modelSelectionHash: message.modelSelectionHash ?? undefined,
  })
}

function validationError(error: z.ZodError): ContentServiceError {
  return new ContentServiceError('Agent 数据格式不正确', 'VALIDATION_FAILED', {
    agent: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
  })
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate.code === '23505' || candidate.cause?.code === '23505'
}

export async function createAgentConversation(
  rawInput: unknown,
  actor: ContentActor,
  options: { agentConfiguration: AgentConfigurationResolution },
) {
  assertWritePermission(actor)
  const parsed = createConversationSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)

  if (
    parsed.data.targetType &&
    !(targetTypesByMode[parsed.data.mode] as readonly string[]).includes(parsed.data.targetType)
  ) {
    throw new ContentServiceError('Agent 会话目标与工作模式不一致', 'VALIDATION_FAILED')
  }
  return db.transaction(async (tx) => {
    const [conversation] = await tx
      .insert(agentConversations)
      .values({
        ...parsed.data,
        agentConfiguration: options.agentConfiguration.configuration,
        agentConfigurationHash: options.agentConfiguration.configurationHash,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!conversation) throw new ContentServiceError('创建 Agent 会话失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'agent_conversation.created',
        targetType: 'agent_conversation',
        targetId: conversation.id,
        metadata: {
          mode: conversation.mode,
          targetType: conversation.targetType,
          agentConfigurationHash: conversation.agentConfigurationHash,
          definitionVersion: options.agentConfiguration.configuration.definition.version,
          copyVersions: options.agentConfiguration.configuration.copyVersions,
          copyIssueCount: options.agentConfiguration.issues.length,
        },
      },
      tx,
    )
    return conversation
  })
}

export async function listAgentConversationMessages(conversationId: string, actor: ContentActor) {
  assertReadPermission(actor)
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) throw validationError(parsedId.error)

  const [conversation] = await db
    .select()
    .from(agentConversations)
    .where(eq(agentConversations.id, parsedId.data))
    .limit(1)
  if (!conversation || conversation.archivedAt) {
    throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
  }
  assertConversationTarget(conversation)
  assertTargetScope(actor, conversation)
  const [messages, proposals] = await Promise.all([
    db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.conversationId, conversation.id))
      .orderBy(asc(agentMessages.sequence)),
    db
      .select()
      .from(agentProposals)
      .where(eq(agentProposals.conversationId, conversation.id))
      .orderBy(asc(agentProposals.createdAt)),
  ])
  return { conversation, messages, proposals }
}

export async function listAgentConversations(
  mode: z.infer<typeof modeSchema>,
  actor: ContentActor,
) {
  assertReadPermission(actor)
  const parsedMode = modeSchema.safeParse(mode)
  if (!parsedMode.success) throw validationError(parsedMode.error)
  return db
    .select()
    .from(agentConversations)
    .where(
      and(
        eq(agentConversations.mode, parsedMode.data),
        sql`${agentConversations.archivedAt} is null`,
      ),
    )
    .orderBy(desc(agentConversations.updatedAt))
    .limit(50)
}

export async function setAgentConversationArchived(
  conversationId: string,
  archived: boolean,
  actor: ContentActor,
) {
  assertWritePermission(actor)
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) throw validationError(parsedId.error)
  return db.transaction(async (tx) => {
    const [conversation] = await tx
      .update(agentConversations)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(agentConversations.id, parsedId.data))
      .returning()
    if (!conversation) throw new ContentServiceError('Agent 会话不存在', 'NOT_FOUND')
    assertTargetScope(actor, conversation)
    await appendAuditLog(
      actor,
      {
        action: archived ? 'agent_conversation.archived' : 'agent_conversation.restored',
        targetType: 'agent_conversation',
        targetId: conversation.id,
      },
      tx,
    )
    return conversation
  })
}

const renameConversationSchema = z.strictObject({
  conversationId: z.uuid(),
  /** Blank clears the chosen title so the conversation is named after its first message again. */
  title: z.string().trim().max(CONVERSATION_TITLE_MAX_LENGTH),
})

export async function renameAgentConversation(rawInput: unknown, actor: ContentActor) {
  assertWritePermission(actor)
  const parsed = renameConversationSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const title = parsed.data.title || null
  return db.transaction(async (tx) => {
    // Renaming does not touch updatedAt: the list stays ordered by conversation activity.
    const [conversation] = await tx
      .update(agentConversations)
      .set({ title })
      .where(
        and(
          eq(agentConversations.id, parsed.data.conversationId),
          isNull(agentConversations.archivedAt),
        ),
      )
      .returning()
    if (!conversation) throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
    assertTargetScope(actor, conversation)
    await appendAuditLog(
      actor,
      {
        action: 'agent_conversation.renamed',
        targetType: 'agent_conversation',
        targetId: conversation.id,
        metadata: { titled: Boolean(title) },
      },
      tx,
    )
    return conversation
  })
}

export async function appendAgentMessage(rawInput: unknown, actor: ContentActor) {
  assertWritePermission(actor)
  const parsed = appendMessageSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  if (
    parsed.data.role === 'user' &&
    (parsed.data.kind === 'text' || parsed.data.kind === 'clarification')
  ) {
    if (Boolean(parsed.data.modelSelection) !== Boolean(parsed.data.modelSelectionHash)) {
      throw new ContentServiceError('模型选择快照与 hash 必须同时提供', 'VALIDATION_FAILED')
    }
    if (
      parsed.data.modelSelection &&
      stableGenerationHash(parsed.data.modelSelection) !== parsed.data.modelSelectionHash
    ) {
      throw new ContentServiceError('模型选择快照 hash 不一致', 'VALIDATION_FAILED')
    }
  }

  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`agent-conversation:${parsed.data.conversationId}`}, 0))`,
      )
      const [existing] = await tx
        .select()
        .from(agentMessages)
        .where(
          and(
            eq(agentMessages.conversationId, parsed.data.conversationId),
            eq(agentMessages.idempotencyKey, parsed.data.idempotencyKey),
          ),
        )
        .limit(1)
      if (existing) {
        if (messageFingerprint(existing) !== messageFingerprint(parsed.data)) {
          throw new ContentServiceError('幂等键已用于不同的 Agent 消息', 'CONFLICT')
        }
        return existing
      }

      const [conversation] = await tx
        .select()
        .from(agentConversations)
        .where(eq(agentConversations.id, parsed.data.conversationId))
        .limit(1)
      if (!conversation || conversation.archivedAt) {
        throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
      }
      assertConversationTarget(conversation)
      assertTargetScope(actor, conversation)
      await assertMessageScope(conversation, parsed.data, tx)

      const [last] = await tx
        .select({ value: max(agentMessages.sequence) })
        .from(agentMessages)
        .where(eq(agentMessages.conversationId, conversation.id))
      const [message] = await tx
        .insert(agentMessages)
        .values({
          ...parsed.data,
          ...('modelSelection' in parsed.data && parsed.data.modelSelection
            ? {
                providerVersionId: parsed.data.modelSelection.providerVersionId,
                modelVersionId: parsed.data.modelSelection.modelVersionId,
              }
            : {}),
          sequence: (last?.value ?? 0) + 1,
        })
        .returning()
      if (!message) throw new ContentServiceError('保存 Agent 消息失败', 'INVALID_STATE')
      await tx
        .update(agentConversations)
        .set({ updatedAt: new Date() })
        .where(eq(agentConversations.id, conversation.id))
      await appendAuditLog(
        actor,
        {
          action: 'agent_message.created',
          targetType: 'agent_message',
          targetId: message.id,
          metadata: {
            conversationId: conversation.id,
            sequence: message.sequence,
            role: message.role,
            kind: message.kind,
          },
        },
        tx,
      )
      return message
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const [existing] = await db
      .select()
      .from(agentMessages)
      .where(
        and(
          eq(agentMessages.conversationId, parsed.data.conversationId),
          eq(agentMessages.idempotencyKey, parsed.data.idempotencyKey),
        ),
      )
      .limit(1)
    if (existing) {
      if (messageFingerprint(existing) !== messageFingerprint(parsed.data)) {
        throw new ContentServiceError('幂等键已用于不同的 Agent 消息', 'CONFLICT')
      }
      return existing
    }
    throw error
  }
}

export async function createAgentProposal(rawInput: unknown, actor: ContentActor) {
  assertWritePermission(actor)
  const parsed = createProposalSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const contentHash = stableGenerationHash({
    objectiveId: parsed.data.objectiveId,
    kind: parsed.data.kind,
    targetType: parsed.data.targetType,
    targetId: parsed.data.targetId,
    schemaVersion: parsed.data.schemaVersion,
    inputSummary: parsed.data.inputSummary,
    body: parsed.data.body,
    expectedTargetVersion: parsed.data.expectedTargetVersion,
  })

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent-proposal:${parsed.data.conversationId}:${contentHash}`}, 0))`,
    )
    const [conversation] = await tx
      .select()
      .from(agentConversations)
      .where(eq(agentConversations.id, parsed.data.conversationId))
      .limit(1)
    if (!conversation || conversation.archivedAt) {
      throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
    }
    assertConversationTarget(conversation)
    assertTargetScope(actor, conversation)
    assertProposalScope(conversation, parsed.data)
    const [objective] = await tx
      .select({ id: agentConversationObjectives.id })
      .from(agentConversationObjectives)
      .where(
        and(
          eq(agentConversationObjectives.id, parsed.data.objectiveId),
          eq(agentConversationObjectives.conversationId, conversation.id),
        ),
      )
      .limit(1)
    if (!objective) {
      throw new ContentServiceError('提案引用的对话目标不存在', 'VALIDATION_FAILED')
    }
    const [existing] = await tx
      .select()
      .from(agentProposals)
      .where(
        and(
          eq(agentProposals.conversationId, conversation.id),
          eq(agentProposals.objectiveId, parsed.data.objectiveId),
          eq(agentProposals.contentHash, contentHash),
        ),
      )
      .limit(1)
    if (existing && ['pending', 'applied'].includes(existing.status)) return existing
    const [proposal] = await tx
      .insert(agentProposals)
      .values({
        ...parsed.data,
        contentHash,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!proposal) throw new ContentServiceError('保存 Agent 提案失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'agent_proposal.created',
        targetType: 'agent_proposal',
        targetId: proposal.id,
        metadata: { kind: proposal.kind, targetType: proposal.targetType, contentHash },
      },
      tx,
    )
    return proposal
  })
}

export async function applyAgentProposal<T>(
  rawInput: unknown,
  actor: ContentActor,
  apply: (proposal: typeof agentProposals.$inferSelect, tx: DbTransaction) => Promise<T>,
  options: {
    resolveCurrentTargetVersion?: (
      proposal: typeof agentProposals.$inferSelect,
      tx: DbTransaction,
    ) => Promise<string | undefined>
    staleStatus?: 'expired' | 'conflicted'
  } = {},
): Promise<{ proposal: typeof agentProposals.$inferSelect; result: T }> {
  assertWritePermission(actor)
  const parsed = applyProposalSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)

  const outcome = await db.transaction(async (tx) => {
    const [proposal] = await tx
      .select()
      .from(agentProposals)
      .where(eq(agentProposals.id, parsed.data.proposalId))
      .limit(1)
      .for('update')
    if (!proposal) throw new ContentServiceError('Agent 提案不存在', 'NOT_FOUND')
    if (proposal.status !== 'pending') {
      throw new ContentServiceError(`Agent 提案已经处于 ${proposal.status} 状态`, 'CONFLICT')
    }
    if (proposal.contentHash !== parsed.data.expectedContentHash) {
      throw new ContentServiceError('Agent 提案内容校验失败', 'CONFLICT')
    }
    const currentTargetVersion = options.resolveCurrentTargetVersion
      ? await options.resolveCurrentTargetVersion(proposal, tx)
      : (proposal.expectedTargetVersion ?? undefined)
    if (
      (proposal.expectedTargetVersion ?? undefined) !== parsed.data.expectedTargetVersion ||
      (proposal.expectedTargetVersion ?? undefined) !== currentTargetVersion
    ) {
      const staleStatus = options.staleStatus ?? 'conflicted'
      const [conflictedProposal] = await tx
        .update(agentProposals)
        .set({
          status: staleStatus,
          resolvedByAdminUserId: actor.adminUserId,
          resolvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(agentProposals.id, proposal.id), eq(agentProposals.status, 'pending')))
        .returning()
      if (!conflictedProposal) {
        throw new ContentServiceError('Agent 提案状态已变化', 'CONFLICT')
      }
      await appendAuditLog(
        actor,
        {
          action: `agent_proposal.${staleStatus}`,
          targetType: 'agent_proposal',
          targetId: proposal.id,
          metadata: {
            expectedTargetVersion: parsed.data.expectedTargetVersion,
            proposalTargetVersion: proposal.expectedTargetVersion,
            actualTargetVersion: currentTargetVersion,
          },
        },
        tx,
      )
      return { kind: 'conflicted' as const, staleStatus }
    }

    const result = await apply(proposal, tx)
    const now = new Date()
    const [appliedProposal] = await tx
      .update(agentProposals)
      .set({
        status: 'applied',
        resolvedByAdminUserId: actor.adminUserId,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(and(eq(agentProposals.id, proposal.id), eq(agentProposals.status, 'pending')))
      .returning()
    if (!appliedProposal) throw new ContentServiceError('Agent 提案状态已变化', 'CONFLICT')
    await appendAuditLog(
      actor,
      {
        action: 'agent_proposal.applied',
        targetType: 'agent_proposal',
        targetId: proposal.id,
        metadata: { kind: proposal.kind, contentHash: proposal.contentHash },
      },
      tx,
    )
    return { kind: 'applied' as const, proposal: appliedProposal, result }
  })
  if (outcome.kind === 'conflicted') {
    throw new ContentServiceError(
      outcome.staleStatus === 'expired'
        ? 'Agent 提案依赖的选择、方案或预检事实已经变化，请重新生成预检'
        : 'Agent 提案目标版本已经变化',
      'CONFLICT',
    )
  }
  return { proposal: outcome.proposal, result: outcome.result }
}

export async function resolveAgentProposal(
  proposalId: string,
  status: z.infer<typeof proposalStatusSchema>,
  actor: ContentActor,
) {
  assertWritePermission(actor)
  const parsed = z.strictObject({ proposalId: z.uuid(), status: proposalStatusSchema }).safeParse({
    proposalId,
    status,
  })
  if (!parsed.success) throw validationError(parsed.error)
  return db.transaction(async (tx) => {
    const now = new Date()
    const [proposal] = await tx
      .update(agentProposals)
      .set({
        status: parsed.data.status,
        resolvedByAdminUserId: actor.adminUserId,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(eq(agentProposals.id, parsed.data.proposalId), eq(agentProposals.status, 'pending')),
      )
      .returning()
    if (!proposal) throw new ContentServiceError('Agent 提案不存在或状态已变化', 'CONFLICT')
    await tx
      .update(agentConversationObjectives)
      .set({
        status: parsed.data.status === 'rejected' ? 'rejected' : 'failed',
        outcomeType: 'guidance',
        outcomeRef: proposal.id,
        resolvedAt: now,
        updatedAt: now,
      })
      .where(eq(agentConversationObjectives.id, proposal.objectiveId))
    await appendAuditLog(
      actor,
      {
        action: `agent_proposal.${parsed.data.status}`,
        targetType: 'agent_proposal',
        targetId: proposal.id,
      },
      tx,
    )
    return proposal
  })
}
