import { sql } from 'drizzle-orm'
import { check, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

export const learningAccountLevels = pgTable(
  'learning_account_levels',
  {
    level: integer('level').primaryKey(),
    minimumXp: integer('minimum_xp').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('learning_account_levels_range', sql`${table.level} between 1 and 30`),
    check('learning_account_levels_xp_nonnegative', sql`${table.minimumXp} >= 0`),
    check('learning_account_levels_start_zero', sql`${table.level} <> 1 or ${table.minimumXp} = 0`),
  ],
)

export const learningBuddyFormLevels = pgTable(
  'learning_buddy_form_levels',
  {
    buddyId: text('buddy_id').notNull(),
    formId: text('form_id').notNull(),
    requiredLevel: integer('required_level')
      .notNull()
      .references(() => learningAccountLevels.level),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.buddyId, table.formId] })],
)
