import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  generationBatchPurposes,
  generationRuns,
  learningPurposes,
  wordbooks,
  wordbookWords,
  wordRevisions,
  words,
} from '@/db/schema'
import { hasAdminPermission, isAdminRole } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { getContentTheme } from '@/modules/content/theme-service'
import { createSchemeAgentConversation } from './scheme-agent-service'
import {
  buildWordbookGenerationPrefill,
  WORDBOOK_GENERATION_LIMIT,
  type WordbookGenerationPreview,
} from './wordbook-generation-handoff'

async function loadGenerationMembers(wordbookId: string, actor: ContentActor) {
  if (!isAdminRole(actor.role) || !hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看词本', 'INSUFFICIENT_PERMISSION')
  }
  if (!z.uuid().safeParse(wordbookId).success) {
    throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  }
  const [wordbook] = await db
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      archivedAt: wordbooks.archivedAt,
      purposeId: wordbooks.purposeId,
      purposeName: learningPurposes.name,
      purposeArchivedAt: learningPurposes.archivedAt,
      themeId: wordbooks.themeId,
    })
    .from(wordbooks)
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .where(eq(wordbooks.id, wordbookId))
  if (!wordbook) throw new ContentServiceError('词本不存在', 'NOT_FOUND')
  // EXISTS avoids duplicate members when several revisions or retries exist.
  const members = await db
    .select({
      wordId: words.id,
      lemma: words.lemma,
      wordArchivedAt: words.archivedAt,
      hasContent: sql<boolean>`exists (
        select 1 from ${wordRevisions}
        where ${wordRevisions.wordId} = ${words.id}
          and ${wordRevisions.purposeId} = ${wordbook.purposeId}
          and ${wordRevisions.themeId} = ${wordbook.themeId}
      )`,
      generating: sql<boolean>`exists (
        select 1 from ${generationRuns}
        join ${generationBatchPurposes}
          on ${generationBatchPurposes.id} = ${generationRuns.batchPurposeId}
        where ${generationRuns.wordId} = ${words.id}
          and ${generationRuns.status} in ('pending', 'running')
          and ${generationBatchPurposes.purposeId} = ${wordbook.purposeId}
          and ${generationBatchPurposes.themeId} = ${wordbook.themeId}
      )`,
    })
    .from(wordbookWords)
    .innerJoin(words, eq(words.id, wordbookWords.wordId))
    .where(and(eq(wordbookWords.wordbookId, wordbookId), isNull(wordbookWords.archivedAt)))
    .orderBy(asc(wordbookWords.position), asc(words.normalizedLemma), asc(words.id))
  return { wordbook, members }
}

export async function getWordbookGenerationPreview(
  wordbookId: string,
  actor: ContentActor,
): Promise<WordbookGenerationPreview> {
  const { wordbook, members } = await loadGenerationMembers(wordbookId, actor)
  const unready = members.filter((member) => !member.hasContent)
  const eligible = wordbook.archivedAt
    ? []
    : unready.filter((member) => !member.wordArchivedAt && !member.generating)
  return {
    unreadyWordIds: unready.map((member) => member.wordId),
    generatingWordIds: members.filter((member) => member.generating).map((member) => member.wordId),
    eligibleCount: eligible.length,
    words: eligible
      .slice(0, WORDBOOK_GENERATION_LIMIT)
      .map(({ wordId, lemma }) => ({ wordId, lemma })),
  }
}

const handoffSchema = z.strictObject({
  wordbookId: z.uuid(),
  wordIds: z.array(z.uuid()).min(1).max(WORDBOOK_GENERATION_LIMIT),
})

/** Creates an empty conversation only; no message, Proposal, batch or model call is submitted. */
export async function createWordbookGenerationHandoff(rawInput: unknown, actor: ContentActor) {
  if (!isAdminRole(actor.role) || !hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权生成词本内容', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = handoffSchema.safeParse(rawInput)
  if (!parsed.success || new Set(parsed.data.wordIds).size !== parsed.data.wordIds.length) {
    throw new ContentServiceError('请选择 1 至 100 个不同的未生成词条', 'VALIDATION_FAILED')
  }
  const { wordbook, members } = await loadGenerationMembers(parsed.data.wordbookId, actor)
  if (wordbook.archivedAt) {
    throw new ContentServiceError('词本已归档，恢复后才能生成内容', 'INVALID_STATE')
  }
  const selected = new Set(parsed.data.wordIds)
  const eligible = members.filter(
    (member) =>
      selected.has(member.wordId) &&
      !member.hasContent &&
      !member.wordArchivedAt &&
      !member.generating,
  )
  // Never silently substitute words after the operator has confirmed the list.
  if (eligible.length !== selected.size) {
    throw new ContentServiceError(
      '词条状态已变化，可能已生成、已归档、已移除或正在生成。请刷新词本后重新选择。',
      'INVALID_STATE',
    )
  }
  // Generating starts a new scheme, which an archived purpose or theme may not take (ADR 0113).
  if (wordbook.purposeArchivedAt) {
    throw new ContentServiceError('学习用途已归档，请先在用途主题中恢复', 'INVALID_STATE')
  }
  const theme = await getContentTheme(wordbook.themeId, actor)
  if (!theme || theme.archivedAt) {
    throw new ContentServiceError('内容主题已归档，请先在用途主题中恢复', 'INVALID_STATE')
  }
  const prefill = buildWordbookGenerationPrefill({
    wordbookName: wordbook.name,
    purposeName: wordbook.purposeName,
    themeName: theme.name,
    scenes: theme.scope.scenes,
    words: eligible,
  })
  // Reuses the assistant's own write permission and configuration resolution.
  const conversation = await createSchemeAgentConversation({}, actor)
  return { conversationId: conversation.id, prefill, ownerId: actor.adminUserId }
}
