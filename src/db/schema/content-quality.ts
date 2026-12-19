import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { wordRevisions } from '@/db/schema/content'
import type {
  ExerciseStatistics,
  QualityAction,
  QualityFinding,
  QualityGrade,
} from '@/modules/content/quality/contracts'

/**
 * One deterministic quality grade per Revision content hash and rule-set version (ADR 0092).
 * Reports are appended, never edited: edited content or a new rule set gets a new report.
 */
export const contentQualityReports = pgTable(
  'content_quality_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id, { onDelete: 'cascade' }),
    contentHash: text('content_hash').notNull(),
    rulesetVersion: text('ruleset_version').notNull(),
    grade: text('grade').$type<QualityGrade>().notNull(),
    /** Internal ordering inside a grade; never shown to operators. */
    score: integer('score'),
    action: text('action').$type<QualityAction>().notNull(),
    blockerCount: integer('blocker_count').notNull(),
    majorCount: integer('major_count').notNull(),
    minorCount: integer('minor_count').notNull(),
    hintCount: integer('hint_count').notNull(),
    findings: jsonb('findings').$type<QualityFinding[]>().notNull(),
    statistics: jsonb('statistics').$type<ExerciseStatistics | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('content_quality_reports_revision_hash_ruleset_idx').on(
      table.wordRevisionId,
      table.contentHash,
      table.rulesetVersion,
    ),
    index('content_quality_reports_grade_idx').on(table.rulesetVersion, table.grade),
    check('content_quality_reports_grade_check', sql`${table.grade} in ('A', 'B', 'C', 'D', 'F')`),
    check(
      'content_quality_reports_counts_check',
      sql`${table.blockerCount} >= 0 and ${table.majorCount} >= 0 and ${table.minorCount} >= 0 and ${table.hintCount} >= 0`,
    ),
  ],
)
