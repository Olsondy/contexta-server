import { integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

export const systemParameterOverrides = pgTable('system_parameter_overrides', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  revision: integer('revision').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
