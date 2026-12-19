import { sql } from 'drizzle-orm'
import { boolean, check, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

export const learningXpRuleOverrides = pgTable(
  'learning_xp_rule_overrides',
  {
    eventCode: text('event_code').notNull(),
    questionType: text('question_type').notNull(),
    amount: integer('amount').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.eventCode, table.questionType] }),
    check('learning_xp_overrides_amount_nonnegative', sql`${table.amount} >= 0`),
    check(
      'learning_xp_overrides_event_code',
      sql`${table.eventCode} in ('questionHandledFirst', 'questionHandledRepeat', 'correctAnswerBonus')`,
    ),
    check(
      'learning_xp_overrides_question_type',
      sql`${table.questionType} in ('single-choice.v1', 'true-false.v1')`,
    ),
  ],
)
