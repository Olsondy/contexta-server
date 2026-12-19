import { sql } from 'drizzle-orm'
import { check, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/** Deployment state, not statistics. A changed calendar requires a projection rebuild. */
export const businessCalendarState = pgTable(
  'business_calendar_state',
  {
    id: integer('id').primaryKey(),
    timeZone: text('time_zone').notNull(),
    previousTimeZone: text('previous_time_zone'),
    migratedAt: timestamp('migrated_at', { withTimezone: true }).notNull().defaultNow(),
    questionClaims: integer('question_claims').notNull().default(0),
    wordCompletions: integer('word_completions').notNull().default(0),
  },
  (table) => [check('business_calendar_singleton', sql`${table.id} = 1`)],
)
