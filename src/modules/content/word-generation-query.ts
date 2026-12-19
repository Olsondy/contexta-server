import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  contentThemes,
  generationBatchPurposes,
  generationRuns,
  learningPurposes,
  wordbooks,
  wordbookWords,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from './service-contracts'

export type WordGenerationProgress = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  batchId: string
  runId: string
  status: (typeof generationRuns.$inferSelect)['status']
}

/** Read only the current page; generation progress remains separate from content revisions. */
export async function listWordGenerationProgress(
  wordIds: readonly string[],
  purposeId: string | undefined,
  actor: ContentActor,
  filter: { themeId?: string } = {},
): Promise<Record<string, WordGenerationProgress[]>> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成进度', 'INSUFFICIENT_PERMISSION')
  }
  if (wordIds.length === 0) return {}
  // Retries keep their batch-purpose reference even when generationBatchId is null.
  // Active work wins over terminal attempts from another batch; otherwise use the latest attempt.
  const rows = await db
    .selectDistinctOn(
      [generationRuns.wordId, generationBatchPurposes.purposeId, generationBatchPurposes.themeId],
      {
        wordId: generationRuns.wordId,
        purposeId: generationBatchPurposes.purposeId,
        purposeName: learningPurposes.name,
        themeId: contentThemes.id,
        themeName: contentThemes.name,
        batchId: generationBatchPurposes.generationBatchId,
        runId: generationRuns.id,
        status: generationRuns.status,
      },
    )
    .from(generationRuns)
    .innerJoin(
      generationBatchPurposes,
      eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
    )
    .innerJoin(learningPurposes, eq(learningPurposes.id, generationBatchPurposes.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
    .where(
      and(
        inArray(generationRuns.wordId, [...wordIds]),
        filter.themeId ? eq(contentThemes.id, filter.themeId) : undefined,
        purposeId ? eq(generationBatchPurposes.purposeId, purposeId) : undefined,
      ),
    )
    .orderBy(
      generationRuns.wordId,
      generationBatchPurposes.purposeId,
      generationBatchPurposes.themeId,
      desc(sql`${generationRuns.status} in ('pending', 'running')`),
      desc(sql`${generationRuns.status} = 'running'`),
      desc(generationRuns.createdAt),
      desc(generationRuns.id),
    )
  const result: Record<string, WordGenerationProgress[]> = {}
  for (const { wordId, ...progress } of rows) {
    result[wordId] ??= []
    result[wordId].push(progress)
  }
  return result
}

/** Book membership declares an intended content scope even before a job or revision exists. */
export async function listWordbookContentScopes(
  wordIds: readonly string[],
  actor: ContentActor,
  filter: { purposeId?: string; themeId?: string } = {},
) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容范围', 'INSUFFICIENT_PERMISSION')
  }
  const result: Record<
    string,
    Array<{
      purposeId: string
      purposeName: string
      themeId: string
      themeName: string
    }>
  > = {}
  if (!wordIds.length) return result
  const rows = await db
    .selectDistinct({
      wordId: wordbookWords.wordId,
      purposeId: wordbooks.purposeId,
      purposeName: learningPurposes.name,
      themeId: contentThemes.id,
      themeName: contentThemes.name,
    })
    .from(wordbookWords)
    .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
    .where(
      and(
        inArray(wordbookWords.wordId, [...wordIds]),
        sql`${wordbookWords.archivedAt} is null`,
        sql`${wordbooks.archivedAt} is null`,
        filter.purposeId ? eq(wordbooks.purposeId, filter.purposeId) : undefined,
        filter.themeId ? eq(contentThemes.id, filter.themeId) : undefined,
      ),
    )
  for (const { wordId, ...scope } of rows) {
    result[wordId] ??= []
    result[wordId].push(scope)
  }
  return result
}
