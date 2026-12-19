import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversations,
  agentConversationTraceSteps,
  agentConversationTurnTraces,
  agentProposals,
  approvedGenerationSchemes,
  generationBatches,
  generationProviderCalls,
  generationRuns,
  wordbookReleases,
  wordbooks,
  wordRevisions,
  words,
} from '@/db/schema'
import {
  type AdminPermissionRequest,
  type AdminRole,
  hasAdminPermission,
} from '@/modules/auth/roles'

export type AdminObjectKind =
  | 'conversation'
  | 'turn'
  | 'trace_step'
  | 'provider_call'
  | 'proposal'
  | 'approved_scheme'
  | 'batch'
  | 'run'
  | 'wordbook'
  | 'release'
  | 'word'
  | 'revision'

export type AdminObjectMatch = { kind: AdminObjectKind; label: string; href: string }

export type AdminObjectLookup =
  | { status: 'invalid' }
  | { status: 'not_found' }
  | { status: 'found'; matches: AdminObjectMatch[] }

type Row = {
  kind: AdminObjectKind
  id: string
  parentId: string | null
  grandparentId: string | null
}

const contentRead: AdminPermissionRequest = { content: ['read'] }

/** Where each kind opens, and what the reader needs to open it. */
const targets: Record<
  AdminObjectKind,
  { label: string; permission: AdminPermissionRequest; href: (row: Row) => string }
> = {
  conversation: {
    label: '对话',
    permission: contentRead,
    href: (row) => `/dashboard/content-plans?conversationId=${row.id}`,
  },
  turn: {
    label: '对话轮次',
    permission: contentRead,
    href: (row) => `/dashboard/content-plans?conversationId=${row.parentId}&turnId=${row.id}`,
  },
  trace_step: {
    label: '轨迹步骤',
    permission: contentRead,
    href: (row) =>
      `/dashboard/content-plans?conversationId=${row.grandparentId}&turnId=${row.parentId}&stepId=${row.id}`,
  },
  provider_call: {
    label: '模型调用',
    permission: { generationConfig: ['read'] },
    href: (row) => `/dashboard/settings/generation?section=calls&callId=${row.id}`,
  },
  proposal: {
    label: '内容方案',
    permission: contentRead,
    href: (row) => `/dashboard/content-plans?conversationId=${row.parentId}`,
  },
  approved_scheme: {
    label: '已确认方案',
    permission: contentRead,
    href: (row) => `/dashboard/content-plans?conversationId=${row.parentId}&schemeId=${row.id}`,
  },
  batch: {
    label: '生成批次',
    permission: contentRead,
    href: (row) => `/dashboard/tasks?batch=${row.id}`,
  },
  run: {
    label: '生成任务',
    permission: contentRead,
    href: (row) => (row.parentId ? `/dashboard/tasks?batch=${row.parentId}` : '/dashboard/tasks'),
  },
  wordbook: {
    label: '词本',
    permission: contentRead,
    href: (row) => `/dashboard/wordbooks/${row.id}`,
  },
  release: {
    label: '词本发布版本',
    permission: contentRead,
    href: (row) => `/dashboard/releases?release=${row.id}`,
  },
  word: { label: '词条', permission: contentRead, href: (row) => `/dashboard/words/${row.id}` },
  revision: {
    label: '词条版本',
    permission: contentRead,
    href: (row) => `/dashboard/words/${row.parentId}?revision=${row.id}`,
  },
}

/**
 * Resolve one pasted UUID to the admin page that opens it. Objects the reader may not open
 * are dropped before the result is built, so they read exactly like IDs that do not exist.
 */
export async function lookupAdminObject(
  rawId: unknown,
  actor: { role: AdminRole },
): Promise<AdminObjectLookup> {
  const parsed = z.uuid().safeParse(typeof rawId === 'string' ? rawId.trim() : rawId)
  if (!parsed.success) return { status: 'invalid' }
  const id = parsed.data
  // One round trip: the application role keeps a small connection pool.
  const result = await db.execute<Row>(sql`
    select 'conversation' as "kind", ${agentConversations.id}::text as "id", null as "parentId", null as "grandparentId"
      from ${agentConversations} where ${agentConversations.id} = ${id}
    union all
    select 'turn', ${agentConversationTurnTraces.id}::text, ${agentConversationTurnTraces.conversationId}::text, null
      from ${agentConversationTurnTraces} where ${agentConversationTurnTraces.id} = ${id}
    union all
    select 'trace_step', ${agentConversationTraceSteps.id}::text, ${agentConversationTurnTraces.id}::text, ${agentConversationTurnTraces.conversationId}::text
      from ${agentConversationTraceSteps}
      join ${agentConversationTurnTraces} on ${agentConversationTurnTraces.id} = ${agentConversationTraceSteps.turnTraceId}
      where ${agentConversationTraceSteps.id} = ${id}
    union all
    select 'provider_call', ${generationProviderCalls.id}::text, null, null
      from ${generationProviderCalls} where ${generationProviderCalls.id} = ${id}
    union all
    select 'proposal', ${agentProposals.id}::text, ${agentProposals.conversationId}::text, null
      from ${agentProposals} where ${agentProposals.id} = ${id}
    union all
    select 'approved_scheme', ${approvedGenerationSchemes.id}::text, ${approvedGenerationSchemes.conversationId}::text, null
      from ${approvedGenerationSchemes} where ${approvedGenerationSchemes.id} = ${id}
    union all
    select 'batch', ${generationBatches.id}::text, null, null
      from ${generationBatches} where ${generationBatches.id} = ${id}
    union all
    select 'run', ${generationRuns.id}::text, ${generationRuns.generationBatchId}::text, null
      from ${generationRuns} where ${generationRuns.id} = ${id}
    union all
    select 'wordbook', ${wordbooks.id}::text, null, null from ${wordbooks} where ${wordbooks.id} = ${id}
    union all
    select 'release', ${wordbookReleases.id}::text, ${wordbookReleases.wordbookId}::text, null
      from ${wordbookReleases} where ${wordbookReleases.id} = ${id}
    union all
    select 'word', ${words.id}::text, null, null from ${words} where ${words.id} = ${id}
    union all
    select 'revision', ${wordRevisions.id}::text, ${wordRevisions.wordId}::text, null
      from ${wordRevisions} where ${wordRevisions.id} = ${id}
  `)
  const matches = [...result].flatMap((row): AdminObjectMatch[] => {
    const target = targets[row.kind]
    if (!target || !hasAdminPermission(actor.role, target.permission)) return []
    return [{ kind: row.kind, label: target.label, href: target.href(row) }]
  })
  return matches.length ? { status: 'found', matches } : { status: 'not_found' }
}
