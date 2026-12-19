import { and, count, eq, isNotNull, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  contentQuestionReports,
  learningSessionQuestions,
  learningTrainingSessions,
  questionRevisions,
} from '@/db/schema'
import { stableQuestionPublicId } from '@/modules/content/generation/stable-content-ids'
import { replayPreference, savePreference } from '@/modules/learning-facts/repository'
import {
  type QuestionReportCategory,
  QuestionReportError,
  questionReportDailyLimit,
} from '@/modules/question-reports/domain'

export type SubmittedQuestionReport = {
  reportId: string
  category: QuestionReportCategory
  createdAt: string
  /** False when an open report by the same account already existed for this question. */
  created: boolean
}

export type SubmitQuestionReportRecord = {
  accountId: string
  sessionId: string
  questionId: string
  category: QuestionReportCategory
  note: string | null
  idempotencyKey: string
  requestHash: string
  businessDate: string
  at: Date
}

export type QuestionReportRepository = {
  submit(input: SubmitQuestionReportRecord): Promise<SubmittedQuestionReport>
  /** Clears the learner's notes and account link; binding, category and disposition stay. */
  anonymizeAccount(accountId: string): Promise<void>
}

const command = 'reportQuestionProblem'

export function createDrizzleQuestionReportRepository(): QuestionReportRepository {
  return {
    async submit(input) {
      return db.transaction(async (tx) => {
        const replay = await replayPreference(tx, { ...input, command })
        if (replay) return replay as SubmittedQuestionReport
        // One account's submissions are serialized so the daily limit and dedup stay exact.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`question-reports:${input.accountId}`}, 0))`,
        )
        const [session] = await tx
          .select({
            releaseId: learningTrainingSessions.releaseId,
            wordRevisionId: learningTrainingSessions.wordRevisionId,
          })
          .from(learningTrainingSessions)
          .innerJoin(
            learningSessionQuestions,
            and(
              eq(learningSessionQuestions.sessionId, learningTrainingSessions.id),
              eq(learningSessionQuestions.questionId, input.questionId),
            ),
          )
          .where(
            and(
              eq(learningTrainingSessions.id, input.sessionId),
              eq(learningTrainingSessions.accountId, input.accountId),
            ),
          )
          .limit(1)
        if (!session) throw new QuestionReportError('题目不属于当前会话', 'QUESTION_NOT_FOUND')
        const keys = await tx
          .select({ questionKey: questionRevisions.questionKey })
          .from(questionRevisions)
          .where(
            and(
              eq(questionRevisions.wordRevisionId, session.wordRevisionId),
              isNotNull(questionRevisions.questionKey),
            ),
          )
        const questionKey = keys
          .map((row) => row.questionKey)
          .find(
            (key): key is string =>
              key !== null &&
              stableQuestionPublicId(session.wordRevisionId, key) === input.questionId,
          )
        if (!questionKey) throw new QuestionReportError('题目不属于当前会话', 'QUESTION_NOT_FOUND')

        const [existing] = await tx
          .select({
            reportId: contentQuestionReports.id,
            category: contentQuestionReports.category,
            createdAt: contentQuestionReports.createdAt,
          })
          .from(contentQuestionReports)
          .where(
            and(
              eq(contentQuestionReports.accountId, input.accountId),
              eq(contentQuestionReports.wordRevisionId, session.wordRevisionId),
              eq(contentQuestionReports.questionKey, questionKey),
              eq(contentQuestionReports.status, 'open'),
            ),
          )
          .limit(1)
        let result: SubmittedQuestionReport
        if (existing) {
          result = { ...existing, createdAt: existing.createdAt.toISOString(), created: false }
        } else {
          const [today] = await tx
            .select({ total: count() })
            .from(contentQuestionReports)
            .where(
              and(
                eq(contentQuestionReports.accountId, input.accountId),
                eq(contentQuestionReports.businessDate, input.businessDate),
              ),
            )
          if ((today?.total ?? 0) >= questionReportDailyLimit) {
            throw new QuestionReportError('今天反馈次数已达上限', 'REPORT_LIMIT_REACHED')
          }
          const [inserted] = await tx
            .insert(contentQuestionReports)
            .values({
              accountId: input.accountId,
              sessionId: input.sessionId,
              questionId: input.questionId,
              releaseId: session.releaseId,
              wordRevisionId: session.wordRevisionId,
              questionKey,
              category: input.category,
              note: input.note,
              businessDate: input.businessDate,
              createdAt: input.at,
            })
            .returning({
              reportId: contentQuestionReports.id,
              category: contentQuestionReports.category,
              createdAt: contentQuestionReports.createdAt,
            })
          if (!inserted) throw new Error('Question report insert returned no row')
          result = { ...inserted, createdAt: inserted.createdAt.toISOString(), created: true }
        }
        await savePreference(tx, { ...input, command, response: result })
        return result
      })
    },
    async anonymizeAccount(accountId) {
      await db
        .update(contentQuestionReports)
        .set({ note: null, accountId: null })
        .where(eq(contentQuestionReports.accountId, accountId))
    },
  }
}
