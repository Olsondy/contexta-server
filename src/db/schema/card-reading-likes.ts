import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { words } from '@/db/schema/content'
import { learnerAccounts } from '@/db/schema/learner-identity'

/**
 * A learner's like of one card reading (ADR 0097). The target is the Word plus the reading
 * fingerprint, so the count follows the reading text across Releases and Revisions and starts
 * again when the text changes. Unliking deletes the row; irreversible account closure deletes
 * all of the account's rows (ADR 0026).
 */
export const cardReadingLikes = pgTable(
  'card_reading_likes',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    cardReadingHash: text('card_reading_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.wordId, table.cardReadingHash] }),
    index('card_reading_likes_target_idx').on(table.wordId, table.cardReadingHash),
    check('card_reading_likes_hash_shape', sql`${table.cardReadingHash} ~ '^[0-9a-f]{64}$'`),
  ],
)
