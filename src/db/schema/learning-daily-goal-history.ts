import { sql } from 'drizzle-orm'
import { bigint, check, index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { learnerAccounts } from '@/db/schema/learner-identity'

export const learningDailyGoalHistory = pgTable(
  'learning_daily_goal_history',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    questionCount: integer('question_count'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('learning_daily_goal_history_account_changed_idx').on(
      table.accountId,
      table.changedAt,
      table.id,
    ),
    check(
      'learning_daily_goal_history_count_range',
      sql`${table.questionCount} is null or ${table.questionCount} between 1 and 100`,
    ),
  ],
)
