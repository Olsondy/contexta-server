import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { wordbookReleaseItems, wordbookReleases, wordbooks } from '@/db/schema/content'
import { generationEnvironment } from '@/db/schema/generation-governance'
import { learnerAccounts } from '@/db/schema/learner-identity'

/**
 * One shared single-question challenge (ADR 0103 §2): an opaque token for a question the sharer
 * has answered, bound to the Release Item it was answered in. Only aggregate counters are kept;
 * a friend's answers are never stored per person. Irreversible closure of the sharer clears the
 * account link and keeps the token and its counters (ADR 0026).
 */
export const shareChallenges = pgTable(
  'share_challenges',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    token: text('token').notNull().unique('share_challenges_token_key'),
    sharerAccountId: uuid('sharer_account_id').references(() => learnerAccounts.id),
    environment: generationEnvironment('environment').notNull(),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    releaseItemId: uuid('release_item_id')
      .notNull()
      .references(() => wordbookReleaseItems.id),
    questionId: uuid('question_id').notNull(),
    openCount: integer('open_count').notNull().default(0),
    answerCount: integer('answer_count').notNull().default(0),
    correctCount: integer('correct_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('share_challenges_sharer_question_idx')
      .on(table.sharerAccountId, table.releaseItemId, table.questionId)
      .where(sql`${table.sharerAccountId} is not null`),
    index('share_challenges_created_idx').on(table.createdAt),
    index('share_challenges_environment_question_idx').on(table.environment, table.questionId),
    check('share_challenges_token_shape', sql`${table.token} ~ '^[A-Za-z0-9_-]{22}$'`),
    check(
      'share_challenges_counts_shape',
      sql`${table.openCount} >= 0 and ${table.answerCount} >= 0 and ${table.correctCount} between 0 and ${table.answerCount}`,
    ),
  ],
)
