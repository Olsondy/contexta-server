import { eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  adminUsers,
  contentThemes,
  learningPurposes,
  ttsJobBatches,
  ttsJobItems,
  ttsJobs,
  wordbooks,
  wordRevisions,
  words,
} from '@/db/schema'
import type { ContentScope } from '@/modules/content/content-scope-presentation'
import { ttsContentSlotKeySchema } from '@/modules/content/generation/tts-capabilities'
import type { TtsJobBatchSummary, TtsJobWord } from './contracts'
import type { AudioTaskGroup } from './task-groups'

const HEADLINE_BATCH_WORDS = 3

/** Where each batch's words came from and what it asked for, keyed by batch id. */
export async function loadTtsBatchSummaries(
  groups: readonly AudioTaskGroup[],
): Promise<Map<string, TtsJobBatchSummary>> {
  const byId = new Map(
    groups.flatMap((group) => (group.batchId ? [[group.batchId, group] as const] : [])),
  )
  if (byId.size === 0) return new Map()
  const [rows, scopes] = await Promise.all([
    db
      .select({
        id: ttsJobBatches.id,
        scope: ttsJobBatches.scope,
        wordbookId: ttsJobBatches.wordbookId,
        wordbookName: wordbooks.name,
        mode: ttsJobBatches.mode,
        slotKeys: ttsJobBatches.slotKeys,
        requestedByName: adminUsers.name,
      })
      .from(ttsJobBatches)
      .innerJoin(adminUsers, eq(adminUsers.id, ttsJobBatches.requestedByAdminUserId))
      .leftJoin(wordbooks, eq(wordbooks.id, ttsJobBatches.wordbookId))
      .where(inArray(ttsJobBatches.id, [...byId.keys()])),
    loadTtsBatchScopes([...byId.keys()]),
  ])
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        scope: row.scope === 'wordbook' ? 'wordbook' : 'selection',
        wordbookId: row.wordbookId,
        wordbookName: row.wordbookName,
        mode: row.mode === 'replace' ? 'replace' : 'fill_missing',
        slotKeys: row.slotKeys
          ? row.slotKeys.flatMap((key) => {
              const parsed = ttsContentSlotKeySchema.safeParse(key)
              return parsed.success ? [parsed.data] : []
            })
          : null,
        requestedByName: row.requestedByName,
        scopes: scopes.get(row.id) ?? [],
        retryCount:
          byId.get(row.id)?.attempts.filter((attempt) => attempt.retryOfJobId).length ?? 0,
        lastWord: null,
        wordCounts: byId.get(row.id)?.wordCounts ?? {
          total: 0,
          succeeded: 0,
          failed: 0,
          pending: 0,
          running: 0,
          cancelled: 0,
        },
      },
    ]),
  )
}

/** Every purpose and theme pair a batch's content versions belong to, keyed by batch id. */
async function loadTtsBatchScopes(
  batchIds: readonly string[],
): Promise<Map<string, ContentScope[]>> {
  const rows = await db
    .selectDistinct({
      batchId: ttsJobs.batchId,
      purposeName: learningPurposes.name,
      themeName: contentThemes.name,
    })
    .from(ttsJobs)
    .innerJoin(ttsJobItems, eq(ttsJobItems.ttsJobId, ttsJobs.id))
    .innerJoin(wordRevisions, eq(wordRevisions.id, ttsJobItems.wordRevisionId))
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .where(inArray(ttsJobs.batchId, [...batchIds]))
    .orderBy(learningPurposes.name, contentThemes.name)
  const byBatch = new Map<string, ContentScope[]>()
  for (const { batchId, purposeName, themeName } of rows) {
    if (!batchId) continue
    byBatch.set(batchId, [...(byBatch.get(batchId) ?? []), { purposeName, themeName }])
  }
  return byBatch
}

/** The first few content versions of each batch, in lemma order, keyed by batch id. */
export async function loadTtsBatchWords(
  batchIds: readonly string[],
): Promise<Map<string, TtsJobWord[]>> {
  if (batchIds.length === 0) return new Map()
  const rows = await db.execute<TtsJobWord & { batchId: string }>(sql`
    select ranked.batch_id as "batchId", ranked.revision_id as "revisionId",
      ranked.revision_number as "revisionNumber", ranked.revision_status as "revisionStatus",
      ranked.word_id as "wordId", ranked.lemma, ranked.purpose_name as "purposeName",
      ranked.theme_name as "themeName"
    from (
      select versions.*, row_number() over (
        partition by versions.batch_id order by versions.lemma, versions.purpose_name
      ) as headline_rank
      from (
      select distinct on (job.batch_id, coalesce(item.word_id, revision.id)) job.batch_id, revision.id as revision_id,
        revision.revision_number, revision.status as revision_status, word.id as word_id,
        word.lemma, coalesce(purpose.name, '') as purpose_name, coalesce(theme.name, '') as theme_name
      from ${ttsJobs} job
      join ${ttsJobItems} item on item.tts_job_id = job.id
      left join ${wordRevisions} revision on revision.id = item.word_revision_id
      join ${words} word on word.id = coalesce(item.word_id, revision.word_id)
      left join ${learningPurposes} purpose on purpose.id = revision.purpose_id
      left join ${contentThemes} theme on theme.id = revision.theme_id
      where job.batch_id in (${sql.join(
        batchIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      ) versions
    ) ranked
    where ranked.headline_rank <= ${HEADLINE_BATCH_WORDS}
    order by ranked.lemma, ranked.purpose_name
  `)
  const byBatch = new Map<string, TtsJobWord[]>()
  for (const { batchId, ...word } of rows) {
    byBatch.set(batchId, [...(byBatch.get(batchId) ?? []), word])
  }
  return byBatch
}

/**
 * The revision each batch worked on last: one still generating, else the one finished latest.
 * The batch row's latest activity and elapsed time describe this word.
 */
export async function loadTtsBatchLastRevisions(
  batchIds: readonly string[],
): Promise<Map<string, string>> {
  if (batchIds.length === 0) return new Map()
  const rows = await db.execute<{ batchId: string; revisionId: string }>(sql`
    select distinct on (job.batch_id) job.batch_id as "batchId",
      coalesce(item.word_id, item.word_revision_id) as "revisionId"
    from ${ttsJobs} job join ${ttsJobItems} item on item.tts_job_id = job.id
    where job.batch_id in (${sql.join(
      batchIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    order by job.batch_id, (item.status = 'running') desc,
      item.completed_at desc nulls last, item.created_at desc, item.id desc
  `)
  return new Map(rows.map((row) => [row.batchId, row.revisionId]))
}

/** The batch a job belongs to, if any. */
export async function batchOfJob(jobId: string): Promise<string | null> {
  const [row] = await db
    .select({ batchId: ttsJobs.batchId })
    .from(ttsJobs)
    .where(eq(ttsJobs.id, jobId))
  return row?.batchId ?? null
}
