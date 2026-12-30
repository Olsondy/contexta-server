import { type AnyColumn, and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { adminUsers, contentQuestionReports, wordRevisions } from '@/db/schema'
import { appendAuditLog, type DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import type { ContentActor } from '@/modules/content/service-contracts'
import {
  type QuestionReportCategory,
  QuestionReportError,
  type QuestionReportStatus,
  questionReportNoteMaxLength,
} from '@/modules/question-reports/domain'

export type ContentLine = { wordId: string; purposeId: string; themeId: string }

export type AdminQuestionReport = {
  reportId: string
  questionKey: string
  wordRevisionId: string
  revisionNumber: number
  category: QuestionReportCategory
  note: string | null
  /** Internal learner account ID; null after the account was closed. */
  accountId: string | null
  createdAt: Date
  status: QuestionReportStatus
  disposedByName: string | null
  disposedAt: Date | null
  dispositionNote: string | null
}

/** Open reports of one content line, and the newest one to open from the list. */
export type ContentLineReportSummary = {
  openCount: number
  latest: { wordRevisionId: string; questionKey: string } | null
}

function assertCanRead(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new QuestionReportError('当前角色无权查看学员反馈', 'INSUFFICIENT_PERMISSION')
  }
}

/** Every report of one Word + purpose + theme line across its Revisions, newest first. */
export async function listContentLineQuestionReports(
  line: ContentLine,
  actor: ContentActor,
): Promise<AdminQuestionReport[]> {
  assertCanRead(actor)
  return db
    .select({
      reportId: contentQuestionReports.id,
      questionKey: contentQuestionReports.questionKey,
      wordRevisionId: contentQuestionReports.wordRevisionId,
      revisionNumber: wordRevisions.revisionNumber,
      category: contentQuestionReports.category,
      note: contentQuestionReports.note,
      accountId: contentQuestionReports.accountId,
      createdAt: contentQuestionReports.createdAt,
      status: contentQuestionReports.status,
      disposedByName: adminUsers.name,
      disposedAt: contentQuestionReports.disposedAt,
      dispositionNote: contentQuestionReports.dispositionNote,
    })
    .from(contentQuestionReports)
    .innerJoin(wordRevisions, eq(wordRevisions.id, contentQuestionReports.wordRevisionId))
    .leftJoin(adminUsers, eq(adminUsers.id, contentQuestionReports.disposedByAdminUserId))
    .where(
      and(
        eq(wordRevisions.wordId, line.wordId),
        eq(wordRevisions.purposeId, line.purposeId),
        eq(wordRevisions.themeId, line.themeId),
      ),
    )
    .orderBy(desc(contentQuestionReports.createdAt), desc(contentQuestionReports.id))
}

/** Open-report counts per content line of the given Words, keyed `wordId:purposeId:themeId`. */
export async function loadOpenReportSummaries(
  wordIds: readonly string[],
  handle: DbHandle = db,
): Promise<Map<string, ContentLineReportSummary>> {
  if (wordIds.length === 0) return new Map()
  const rows = await handle
    .select({
      wordId: wordRevisions.wordId,
      purposeId: wordRevisions.purposeId,
      themeId: wordRevisions.themeId,
      wordRevisionId: contentQuestionReports.wordRevisionId,
      questionKey: contentQuestionReports.questionKey,
    })
    .from(contentQuestionReports)
    .innerJoin(wordRevisions, eq(wordRevisions.id, contentQuestionReports.wordRevisionId))
    .where(
      and(
        inArray(wordRevisions.wordId, [...new Set(wordIds)]),
        eq(contentQuestionReports.status, 'open'),
      ),
    )
    .orderBy(desc(contentQuestionReports.createdAt), desc(contentQuestionReports.id))
  const summaries = new Map<string, ContentLineReportSummary>()
  for (const row of rows) {
    const key = `${row.wordId}:${row.purposeId}:${row.themeId}`
    const summary = summaries.get(key)
    if (summary) summary.openCount += 1
    else
      summaries.set(key, {
        openCount: 1,
        latest: { wordRevisionId: row.wordRevisionId, questionKey: row.questionKey },
      })
  }
  return summaries
}

/**
 * Words with at least one open report in a content line matching `scope` (a condition on
 * `word_revisions`); used by the content management "有待处理反馈" filter.
 */
export function openReportWordCondition(wordId: AnyColumn, scope?: SQL): SQL {
  return sql`exists (
    select 1 from ${contentQuestionReports}
    join ${wordRevisions} on ${wordRevisions.id} = ${contentQuestionReports.wordRevisionId}
    where ${wordRevisions.wordId} = ${wordId}
      and ${contentQuestionReports.status} = 'open'
      ${scope ? sql`and ${scope}` : sql``}
  )`
}

const disposeSchema = z.strictObject({
  reportId: z.uuid(),
  result: z.enum(['confirmed', 'dismissed']),
  note: z
    .string()
    .nullish()
    .transform((note) => note?.trim() || null)
    .refine((note) => note === null || [...note].length <= questionReportNoteMaxLength, {
      message: `处置说明不能超过 ${questionReportNoteMaxLength} 字`,
    }),
})

export type DisposeQuestionReportInput = z.input<typeof disposeSchema>

/** Marks an open report confirmed or dismissed; terminal, audited, needs `content.approve`. */
export async function disposeQuestionReport(
  rawInput: DisposeQuestionReportInput,
  actor: ContentActor,
): Promise<{ reportId: string; status: Exclude<QuestionReportStatus, 'open'> }> {
  if (!hasAdminPermission(actor.role, { content: ['approve'] })) {
    throw new QuestionReportError('当前角色无权处置学员反馈', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = disposeSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new QuestionReportError(
      parsed.error.issues[0]?.message ?? '请检查处置内容',
      'INVALID_INPUT',
    )
  }
  const input = parsed.data
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(contentQuestionReports)
      .set({
        status: input.result,
        disposedByAdminUserId: actor.adminUserId,
        disposedAt: new Date(),
        dispositionNote: input.note,
      })
      .where(
        and(
          eq(contentQuestionReports.id, input.reportId),
          eq(contentQuestionReports.status, 'open'),
        ),
      )
      .returning({
        id: contentQuestionReports.id,
        wordRevisionId: contentQuestionReports.wordRevisionId,
        questionKey: contentQuestionReports.questionKey,
        category: contentQuestionReports.category,
      })
    if (!updated) {
      const [existing] = await tx
        .select({ id: contentQuestionReports.id })
        .from(contentQuestionReports)
        .where(eq(contentQuestionReports.id, input.reportId))
        .limit(1)
      throw existing
        ? new QuestionReportError('这条反馈已处理', 'REPORT_ALREADY_DISPOSED')
        : new QuestionReportError('反馈不存在', 'REPORT_NOT_FOUND')
    }
    // The learner's note never enters audit metadata.
    await appendAuditLog(
      { adminUserId: actor.adminUserId, requestId: actor.requestId },
      {
        action: `content_question_report.${input.result}`,
        targetType: 'content_question_report',
        targetId: updated.id,
        metadata: {
          fromStatus: 'open',
          toStatus: input.result,
          wordRevisionId: updated.wordRevisionId,
          questionKey: updated.questionKey,
          category: updated.category,
          hasDispositionNote: input.note !== null,
        },
      },
      tx,
    )
    return { reportId: updated.id, status: input.result }
  })
}
