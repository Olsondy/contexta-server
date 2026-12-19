import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  contentQualityReports,
  contentThemes,
  generationRuns,
  learningPurposes,
  revisionContentModules,
  wordRevisions,
  words,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import type { DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { QUALITY_RULESET_VERSION, type QualityAction, type QualityGrade } from './contracts'
import { inspectContentQuality } from './inspect'
import { presentQualityReport, type QualityReportView } from './report-view'
import { qualityRequirementsFromRunSnapshot } from './requirements'

export type RevisionQualitySummary = {
  grade: QualityGrade
  action: QualityAction
  majorCount: number
  /** Internal ordering inside a grade; never shown. */
  score: number | null
}

/** What pages receive: no score, which stays an internal ordering key. */
export type ContentQualityBadge = Omit<RevisionQualitySummary, 'score'>

export function toQualityBadge(
  summary: RevisionQualitySummary | undefined,
): ContentQualityBadge | null {
  if (!summary) return null
  const { score: _score, ...badge } = summary
  return badge
}

/**
 * Grades the current content of one Revision and appends the report. Grading never blocks the
 * content write: any failure is logged and the Revision stays ungraded until the backfill.
 */
export async function recordRevisionQuality(revisionId: string, handle: DbHandle = db) {
  try {
    // A savepoint inside the caller's transaction, so a failed insert cannot abort the content write.
    return await handle.transaction((scope) => gradeRevision(revisionId, scope))
  } catch (error) {
    logger.warn({ revisionId, err: error }, 'Content quality grading failed')
    return null
  }
}

async function gradeRevision(revisionId: string, handle: DbHandle) {
  const [row] = await handle
    .select({
      lemma: words.lemma,
      contentStandardKey: wordRevisions.contentStandardKey,
      contentStandardVersion: wordRevisions.contentStandardVersion,
      contentHash: wordRevisions.contentHash,
      contentRules: sql<unknown>`${generationRuns.inputSnapshot} -> 'scheme' -> 'contentRules'`,
      senseHints: sql<unknown>`${generationRuns.inputSnapshot} -> 'word' -> 'selectedSenseHints'`,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .leftJoin(generationRuns, eq(generationRuns.id, wordRevisions.generationRunId))
    .where(eq(wordRevisions.id, revisionId))
    .limit(1)
  if (!row?.contentHash) return null
  const modules = await handle
    .select({
      moduleKey: revisionContentModules.moduleKey,
      moduleType: revisionContentModules.moduleType,
      schemaVersion: revisionContentModules.schemaVersion,
      position: revisionContentModules.position,
      payload: revisionContentModules.payload,
      contentHash: revisionContentModules.contentHash,
    })
    .from(revisionContentModules)
    .where(eq(revisionContentModules.wordRevisionId, revisionId))
    .orderBy(asc(revisionContentModules.position))
  const report = inspectContentQuality({
    revisionId,
    lemma: row.lemma,
    contentStandardKey: row.contentStandardKey,
    contentStandardVersion: row.contentStandardVersion,
    storedContentHash: row.contentHash,
    modules,
    requirements: qualityRequirementsFromRunSnapshot(row.contentRules, row.senseHints),
  })
  await handle
    .insert(contentQualityReports)
    .values({
      wordRevisionId: revisionId,
      contentHash: row.contentHash,
      rulesetVersion: report.rulesetVersion,
      grade: report.grade,
      score: report.score,
      action: report.action,
      blockerCount: report.severityCounts.blocker,
      majorCount: report.severityCounts.major,
      minorCount: report.severityCounts.minor,
      hintCount: report.severityCounts.hint,
      findings: report.findings,
      statistics: report.statistics,
    })
    .onConflictDoNothing()
  return report
}

/** Grades of the current content, keyed by Revision ID; missing means not graded yet. */
export async function loadRevisionQuality(
  revisionIds: readonly string[],
  handle: DbHandle = db,
): Promise<Map<string, RevisionQualitySummary>> {
  if (revisionIds.length === 0) return new Map()
  const rows = await handle
    .select({
      revisionId: contentQualityReports.wordRevisionId,
      grade: contentQualityReports.grade,
      action: contentQualityReports.action,
      majorCount: contentQualityReports.majorCount,
      score: contentQualityReports.score,
    })
    .from(contentQualityReports)
    .innerJoin(
      wordRevisions,
      and(
        eq(wordRevisions.id, contentQualityReports.wordRevisionId),
        eq(wordRevisions.contentHash, contentQualityReports.contentHash),
      ),
    )
    .where(
      and(
        inArray(contentQualityReports.wordRevisionId, [...new Set(revisionIds)]),
        eq(contentQualityReports.rulesetVersion, QUALITY_RULESET_VERSION),
      ),
    )
  return new Map(
    rows.map((row) => [
      row.revisionId,
      { grade: row.grade, action: row.action, majorCount: row.majorCount, score: row.score },
    ]),
  )
}

/** Reads a stored report only. A missing/stale report never causes grading on a page read. */
export async function loadRevisionQualityReport(
  wordId: string,
  revisionId: string,
  actor: ContentActor,
  handle: DbHandle = db,
): Promise<QualityReportView> {
  if (!hasAdminPermission(actor.role, { content: ['read'] }))
    throw new ContentServiceError('当前角色无权查看内容质量', 'INSUFFICIENT_PERMISSION')
  const [scope] = await handle
    .select({
      wordId: words.id,
      lemma: words.lemma,
      revisionId: wordRevisions.id,
      revisionNumber: wordRevisions.revisionNumber,
      contentHash: wordRevisions.contentHash,
      purposeId: wordRevisions.purposeId,
      purposeName: learningPurposes.name,
      themeId: wordRevisions.themeId,
      themeName: contentThemes.name,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .innerJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .where(and(eq(wordRevisions.id, revisionId), eq(wordRevisions.wordId, wordId)))
    .limit(1)
  if (!scope) throw new ContentServiceError('未找到内容版本', 'NOT_FOUND')
  const [stored] = await handle
    .select({
      id: contentQualityReports.id,
      contentHash: contentQualityReports.contentHash,
      rulesetVersion: contentQualityReports.rulesetVersion,
      createdAt: contentQualityReports.createdAt,
      grade: contentQualityReports.grade,
      action: contentQualityReports.action,
      findings: contentQualityReports.findings,
    })
    .from(contentQualityReports)
    .where(eq(contentQualityReports.wordRevisionId, revisionId))
    // Prefer the report for this exact snapshot; a newer historical report must not hide it.
    .orderBy(
      desc(sql`case when ${contentQualityReports.contentHash} = ${scope.contentHash}
      and ${contentQualityReports.rulesetVersion} = ${QUALITY_RULESET_VERSION} then 1 else 0 end`),
      desc(contentQualityReports.createdAt),
      desc(contentQualityReports.id),
    )
    .limit(1)
  return presentQualityReport(scope, scope.contentHash, stored ?? null)
}

let nextBackfillAt = 0
const backfillIntervalMs = 10 * 60 * 1000
const backfillBatchSize = 50

/**
 * Worker tick: grades every content Revision that the content-management detail can show and
 * that has no report for its current content and rule set. This includes approved and historical
 * Revisions; the list shows the latest Revision of each line, while the detail can open any
 * generated historical Revision. Checks at most every ten minutes while there is nothing to do.
 */
export async function backfillContentQuality(now = Date.now()) {
  if (now < nextBackfillAt) return { status: 'idle' as const }
  const pending = await db.execute<{ id: string }>(sql`
    select r.id
    from word_revisions r
    where r.content_hash is not null
      and not exists (
        select 1 from content_quality_reports q
        where q.word_revision_id = r.id and q.content_hash = r.content_hash
          and q.ruleset_version = ${QUALITY_RULESET_VERSION}
      )
    order by r.created_at
    limit ${backfillBatchSize}
  `)
  if (pending.length === 0) {
    nextBackfillAt = now + backfillIntervalMs
    return { status: 'idle' as const }
  }
  let graded = 0
  for (const row of pending) {
    if (await recordRevisionQuality(row.id)) graded += 1
  }
  // Ungradable content would otherwise be picked again on every poll.
  if (graded === 0) nextBackfillAt = now + backfillIntervalMs
  return { status: 'processed' as const, graded, pending: pending.length }
}
