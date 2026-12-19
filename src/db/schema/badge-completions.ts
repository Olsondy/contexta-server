import { pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core'
import { wordbooks } from '@/db/schema/content'
import { learnerAccounts } from '@/db/schema/learner-identity'

/** Historical full-completion facts; release changes never recalculate or remove them. */
export const learningBadgeWordbookCompletions = pgTable(
  'learning_badge_wordbook_completions',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.wordbookId] })],
)
