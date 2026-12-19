import { and, desc, eq, inArray, max, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { agentConversationObjectives, agentConversations } from '@/db/schema'
import {
  agentIntentKeySchema,
  agentObjectiveStatusSchema,
  agentOutcomePolicySchema,
  agentRecipeKeySchema,
  frozenAgentIntentsSchema,
} from '@/modules/agent/platform-contracts'
import { appendAuditLog, type DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import type { AgentResolvedConfiguration } from '@/modules/content/generation/agent-configuration-resolver'
import {
  readObjectiveConfiguration,
  resolveCurrentAgentConfiguration,
} from '@/modules/content/generation/conversation-configuration'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'

const foregroundStatuses = ['understanding', 'clarifying', 'awaiting_confirmation'] as const

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看 Agent 对话目标', 'INSUFFICIENT_PERMISSION')
  }
}

function assertWrite(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权修改 Agent 对话目标', 'INSUFFICIENT_PERMISSION')
  }
}

async function loadObjectiveIntents(objectiveId: string, handle: DbHandle) {
  const [row] = await handle
    .select({
      objective: agentConversationObjectives,
      conversation: agentConversations,
    })
    .from(agentConversationObjectives)
    .innerJoin(
      agentConversations,
      eq(agentConversations.id, agentConversationObjectives.conversationId),
    )
    .where(eq(agentConversationObjectives.id, objectiveId))
    .limit(1)
  if (!row || row.conversation.archivedAt) {
    throw new ContentServiceError('对话目标不存在或会话已归档', 'NOT_FOUND')
  }
  const snapshot = row.objective.agentConfigurationHash ? row.objective : row.conversation
  const frozen = frozenAgentIntentsSchema.safeParse(snapshot.agentConfiguration)
  if (
    !frozen.success ||
    stableGenerationHash(snapshot.agentConfiguration) !== snapshot.agentConfigurationHash
  ) {
    throw new ContentServiceError('对话目标冻结的助手配置不可用', 'INVALID_STATE')
  }
  return { ...row, intents: frozen.data.intents }
}

export async function getForegroundConversationObjective(
  conversationId: string,
  actor: ContentActor,
  handle: DbHandle = db,
) {
  assertRead(actor)
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) {
    throw new ContentServiceError('Conversation 标识不正确', 'VALIDATION_FAILED')
  }
  const [objective] = await handle
    .select()
    .from(agentConversationObjectives)
    .where(
      and(
        eq(agentConversationObjectives.conversationId, parsedId.data),
        inArray(agentConversationObjectives.status, foregroundStatuses),
      ),
    )
    .orderBy(desc(agentConversationObjectives.sequence))
    .limit(1)
  return objective ?? null
}

/** Whether the operator asks to go back to an Objective that was set aside. */
export function requestsObjectiveResume(text: string): boolean {
  return /(?:继续|接着|回到|恢复).{0,12}(?:之前|刚才|方案|目标)?/iu.test(text)
}

/**
 * The configuration the next Turn of a Conversation runs under (ADR 0066): that of the Objective
 * the Turn continues or resumes, otherwise the current one, which the Objective it begins freezes.
 */
export async function resolveTurnConfiguration(
  input: { conversationId: string; text?: string },
  handle: DbHandle = db,
): Promise<{ configuration: AgentResolvedConfiguration; configurationHash: string }> {
  const [conversation] = await handle
    .select()
    .from(agentConversations)
    .where(eq(agentConversations.id, input.conversationId))
    .limit(1)
  if (!conversation) throw new ContentServiceError('Conversation 不存在', 'NOT_FOUND')
  const continued = input.text !== undefined && requestsObjectiveResume(input.text)
  const [objective] = await handle
    .select()
    .from(agentConversationObjectives)
    .where(
      and(
        eq(agentConversationObjectives.conversationId, conversation.id),
        inArray(agentConversationObjectives.status, [
          ...foregroundStatuses,
          ...(continued ? (['paused'] as const) : []),
        ]),
      ),
    )
    // A foreground Objective wins; a paused one is only resumed when none is in the foreground.
    .orderBy(
      sql`(${agentConversationObjectives.status} = 'paused')`,
      desc(agentConversationObjectives.sequence),
    )
    .limit(1)
  if (objective) return readObjectiveConfiguration(objective, conversation)
  const current = await resolveCurrentAgentConfiguration(handle)
  return { configuration: current.configuration, configurationHash: current.configurationHash }
}

/**
 * Begins an Objective and freezes the configuration it works under: the current one, or
 * `inherit` when the Objective splits off a Turn that already runs under a configuration.
 */
export async function beginConversationObjective(
  conversationId: string,
  actor: ContentActor,
  inherit?: { configuration: AgentResolvedConfiguration; configurationHash: string },
) {
  assertWrite(actor)
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) {
    throw new ContentServiceError('Conversation 标识不正确', 'VALIDATION_FAILED')
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent-objective:${parsedId.data}`}, 0))`,
    )
    const [conversation] = await tx
      .select()
      .from(agentConversations)
      .where(eq(agentConversations.id, parsedId.data))
      .limit(1)
    if (!conversation || conversation.archivedAt) {
      throw new ContentServiceError('Agent 会话不存在或已归档', 'NOT_FOUND')
    }
    const [last] = await tx
      .select({ value: max(agentConversationObjectives.sequence) })
      .from(agentConversationObjectives)
      .where(eq(agentConversationObjectives.conversationId, conversation.id))
    await tx
      .update(agentConversationObjectives)
      .set({
        status: 'paused',
        pausedAt: new Date(),
        pausedFromStatus: sql`${agentConversationObjectives.status}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentConversationObjectives.conversationId, conversation.id),
          inArray(agentConversationObjectives.status, foregroundStatuses),
        ),
      )
    const frozen = inherit ?? (await resolveCurrentAgentConfiguration(tx))
    const [objective] = await tx
      .insert(agentConversationObjectives)
      .values({
        conversationId: conversation.id,
        sequence: (last?.value ?? 0) + 1,
        agentConfiguration: frozen.configuration,
        agentConfigurationHash: frozen.configurationHash,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!objective) throw new ContentServiceError('创建对话目标失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'agent_objective.created',
        targetType: 'agent_conversation_objective',
        targetId: objective.id,
        metadata: {
          conversationId: conversation.id,
          sequence: objective.sequence,
          agentConfigurationHash: frozen.configurationHash,
        },
      },
      tx,
    )
    return objective
  })
}

export async function resumeLatestPausedConversationObjective(
  conversationId: string,
  actor: ContentActor,
) {
  assertWrite(actor)
  const parsedId = z.uuid().safeParse(conversationId)
  if (!parsedId.success) {
    throw new ContentServiceError('Conversation 标识不正确', 'VALIDATION_FAILED')
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent-objective:${parsedId.data}`}, 0))`,
    )
    const [foreground] = await tx
      .select({ id: agentConversationObjectives.id })
      .from(agentConversationObjectives)
      .where(
        and(
          eq(agentConversationObjectives.conversationId, parsedId.data),
          inArray(agentConversationObjectives.status, foregroundStatuses),
        ),
      )
      .limit(1)
    if (foreground) {
      throw new ContentServiceError('当前已有正在处理的对话目标', 'CONFLICT')
    }
    const [paused] = await tx
      .select()
      .from(agentConversationObjectives)
      .where(
        and(
          eq(agentConversationObjectives.conversationId, parsedId.data),
          eq(agentConversationObjectives.status, 'paused'),
        ),
      )
      .orderBy(desc(agentConversationObjectives.sequence))
      .limit(1)
    if (!paused) return null
    const resumeStatus = z
      .enum(['understanding', 'clarifying', 'awaiting_confirmation'])
      .parse(paused.pausedFromStatus)
    const [objective] = await tx
      .update(agentConversationObjectives)
      .set({
        status: resumeStatus,
        pausedAt: null,
        pausedFromStatus: null,
        updatedAt: new Date(),
      })
      .where(eq(agentConversationObjectives.id, paused.id))
      .returning()
    if (!objective) throw new ContentServiceError('恢复对话目标失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'agent_objective.resumed',
        targetType: 'agent_conversation_objective',
        targetId: objective.id,
        metadata: { conversationId: parsedId.data, status: objective.status },
      },
      tx,
    )
    return objective
  })
}

const bindObjectiveSchema = z.strictObject({
  objectiveId: z.uuid(),
  intentKey: agentIntentKeySchema,
  recipeKey: agentRecipeKeySchema.optional(),
  status: agentObjectiveStatusSchema.extract(['clarifying', 'awaiting_confirmation', 'completed']),
})

export async function bindConversationObjective(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = bindObjectiveSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('对话目标绑定参数不正确', 'VALIDATION_FAILED')
  }
  return db.transaction(async (tx) => {
    const loaded = await loadObjectiveIntents(parsed.data.objectiveId, tx)
    const binding = loaded.intents.find((intent) => intent.intentKey === parsed.data.intentKey)
    if (!binding) {
      throw new ContentServiceError('当前 Conversation 未开放该 Intent', 'VALIDATION_FAILED')
    }
    const recipeKey = parsed.data.recipeKey
      ? binding.recipeKeys.find((candidate) => candidate === parsed.data.recipeKey)
      : undefined
    if (parsed.data.recipeKey && !recipeKey) {
      throw new ContentServiceError('当前 Intent 未开放该 Generation Recipe', 'VALIDATION_FAILED')
    }
    if (binding.mode === 'generation' && !recipeKey) {
      throw new ContentServiceError('生成型 Intent 必须确定 Generation Recipe', 'VALIDATION_FAILED')
    }
    const [objective] = await tx
      .update(agentConversationObjectives)
      .set({
        intentKey: binding.intentKey,
        recipeKey: recipeKey ?? null,
        status: parsed.data.status,
        ...(parsed.data.status === 'completed'
          ? { outcomeType: binding.outcomePolicy, resolvedAt: new Date() }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(agentConversationObjectives.id, loaded.objective.id))
      .returning()
    if (!objective) throw new ContentServiceError('绑定对话目标失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'agent_objective.intent_bound',
        targetType: 'agent_conversation_objective',
        targetId: objective.id,
        metadata: {
          intentKey: objective.intentKey,
          recipeKey: objective.recipeKey,
          status: objective.status,
        },
      },
      tx,
    )
    return objective
  })
}

const resolveObjectiveSchema = z.strictObject({
  objectiveId: z.uuid(),
  status: agentObjectiveStatusSchema.extract(['completed', 'rejected', 'failed']),
  outcomeType: agentOutcomePolicySchema,
  outcomeRef: z.string().trim().min(1).max(240).optional(),
})

export async function resolveConversationObjective(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = resolveObjectiveSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('对话目标结果参数不正确', 'VALIDATION_FAILED')
  }
  const [objective] = await db
    .update(agentConversationObjectives)
    .set({
      status: parsed.data.status,
      outcomeType: parsed.data.outcomeType,
      outcomeRef: parsed.data.outcomeRef ?? null,
      resolvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(agentConversationObjectives.id, parsed.data.objectiveId))
    .returning()
  if (!objective) throw new ContentServiceError('对话目标不存在', 'NOT_FOUND')
  return objective
}
