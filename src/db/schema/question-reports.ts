import { sql } from 'drizzle-orm'
import {
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { adminUsers } from '@/db/schema/auth'
import { wordbookReleases, wordRevisions } from '@/db/schema/content'
import { learnerAccounts } from '@/db/schema/learner-identity'
import { learningTrainingSessions } from '@/db/schema/learning-facts'
import type {
  QuestionReportCategory,
  QuestionReportStatus,
} from '@/modules/question-reports/domain'

/**
 * A learner's report about one practice question (ADR 0094). The session's frozen Release,
 * Word Revision and question key are copied at submission so the report keeps pointing at the
 * content the learner actually answered. Reports are appended; disposition only fills the
 * status fields. Account closure clears `note` and `account_id` (ADR 0026).
 */
export const contentQuestionReports = pgTable(
  'content_question_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningTrainingSessions.id),
    /** The public question ID inside the session, as the Client sent it. */
    questionId: uuid('question_id').notNull(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    questionKey: text('question_key').notNull(),
    category: text('category').$type<QuestionReportCategory>().notNull(),
    note: text('note'),
    status: text('status').$type<QuestionReportStatus>().notNull().default('open'),
    disposedByAdminUserId: text('disposed_by_admin_user_id').references(() => adminUsers.id),
    disposedAt: timestamp('disposed_at', { withTimezone: true }),
    dispositionNote: text('disposition_note'),
    /** Business date of submission in the system timezone; the daily limit counts by it. */
    businessDate: date('business_date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('content_question_reports_open_account_question_idx')
      .on(table.accountId, table.wordRevisionId, table.questionKey)
      .where(sql`${table.status} = 'open' and ${table.accountId} is not null`),
    index('content_question_reports_account_date_idx').on(table.accountId, table.businessDate),
    index('content_question_reports_revision_question_idx').on(
      table.wordRevisionId,
      table.questionKey,
      table.status,
    ),
    index('content_question_reports_status_created_idx').on(table.status, table.createdAt),
    check(
      'content_question_reports_category_check',
      sql`${table.category} in ('answer_wrong', 'question_problem', 'explanation_unclear', 'translation_wrong', 'audio_problem', 'other')`,
    ),
    check(
      'content_question_reports_note_check',
      sql`${table.note} is null or (char_length(${table.note}) between 1 and 200)`,
    ),
    check(
      'content_question_reports_disposition_note_check',
      sql`${table.dispositionNote} is null or (char_length(${table.dispositionNote}) between 1 and 200)`,
    ),
    check(
      'content_question_reports_status_shape',
      sql`(${table.status} = 'open' and ${table.disposedAt} is null and ${table.disposedByAdminUserId} is null and ${table.dispositionNote} is null)
        or (${table.status} in ('confirmed', 'dismissed') and ${table.disposedAt} is not null)`,
    ),
  ],
)
