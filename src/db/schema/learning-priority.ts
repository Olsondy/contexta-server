import { sql } from 'drizzle-orm'
import {
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { adminUsers } from '@/db/schema/auth'
import { contentThemes, learningPurposes, words } from '@/db/schema/content'
import type {
  LearningPriorityBasis,
  LearningPriorityLevel,
  LearningPriorityReference,
} from '@/modules/content/learning-priority/domain'

/**
 * Every operator decision about a Word's learning priority in one learning purpose and exact
 * content theme (ADR 0096). Rows are appended and never changed: a cleared value is a row with a
 * null level. The current value is projected into `word_learning_priorities`.
 */
export const wordLearningPriorityAssessments = pgTable(
  'word_learning_priority_assessments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    purposeId: uuid('purpose_id')
      .notNull()
      .references(() => learningPurposes.id),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    level: text('level').$type<LearningPriorityLevel>(),
    reasonZh: text('reason_zh'),
    basis: text('basis').$type<LearningPriorityBasis>(),
    /** Word-list evidence when an operator adopted the reference level. */
    reference: jsonb('reference').$type<LearningPriorityReference>(),
    actorAdminUserId: text('actor_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('word_learning_priority_assessments_scope_idx').on(
      table.wordId,
      table.purposeId,
      table.themeId,
      table.createdAt,
    ),
    check(
      'word_learning_priority_assessments_shape',
      sql`(${table.level} is null and ${table.reasonZh} is null and ${table.basis} is null and ${table.reference} is null)
        or (${table.level} in ('high', 'medium', 'low')
          and char_length(${table.reasonZh}) between 1 and 200
          and ${table.basis} in ('editorial', 'wordlist_reference')
          and (${table.basis} = 'editorial') = (${table.reference} is null))`,
    ),
  ],
)

/** Current learning priority per Word, learning purpose and exact theme; absent means unset. */
export const wordLearningPriorities = pgTable(
  'word_learning_priorities',
  {
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    purposeId: uuid('purpose_id')
      .notNull()
      .references(() => learningPurposes.id),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => contentThemes.id),
    level: text('level').$type<LearningPriorityLevel>().notNull(),
    reasonZh: text('reason_zh').notNull(),
    basis: text('basis').$type<LearningPriorityBasis>().notNull(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => wordLearningPriorityAssessments.id),
    updatedByAdminUserId: text('updated_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.wordId, table.purposeId, table.themeId] }),
    uniqueIndex('word_learning_priorities_assessment_idx').on(table.assessmentId),
    index('word_learning_priorities_scope_level_idx').on(
      table.purposeId,
      table.themeId,
      table.level,
    ),
    check('word_learning_priorities_level_check', sql`${table.level} in ('high', 'medium', 'low')`),
  ],
)
