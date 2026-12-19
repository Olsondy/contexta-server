import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { learnerAccounts } from '@/db/schema/learner-identity'

/**
 * One account's acceptance of one User Agreement version (ADR 0102). Rows are only appended, so
 * the table answers when an account accepted which version and where. Irreversible account
 * closure deletes the account's rows (ADR 0026).
 */
export const userAgreementAcceptances = pgTable(
  'user_agreement_acceptances',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    version: text('version').notNull(),
    source: text('source', { enum: ['login', 'prompt'] }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.version] }),
    index('user_agreement_acceptances_latest_idx').on(table.accountId, table.acceptedAt),
    check(
      'user_agreement_acceptances_version_shape',
      sql`${table.version} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'`,
    ),
    check('user_agreement_acceptances_source', sql`${table.source} in ('login', 'prompt')`),
  ],
)
