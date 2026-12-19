import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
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
import { adminUsers } from './auth'

/** Immutable operator copy for one configuration scope (`agent` or `recipe:<recipeKey>`). */
export const agentCopyVersions = pgTable(
  'agent_copy_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scope: text('scope').notNull(),
    version: integer('version').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    contentHash: text('content_hash').notNull(),
    baseVersionId: uuid('base_version_id').references((): AnyPgColumn => agentCopyVersions.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('agent_copy_versions_scope_version_idx').on(table.scope, table.version),
    index('agent_copy_versions_scope_created_idx').on(table.scope, table.createdAt),
    check('agent_copy_versions_positive_version', sql`${table.version} > 0`),
  ],
)

/** Current copy version pointer; a scope without a row resolves to the code defaults. */
export const agentCopyScopes = pgTable('agent_copy_scopes', {
  scope: text('scope').primaryKey(),
  currentVersionId: uuid('current_version_id')
    .notNull()
    .references(() => agentCopyVersions.id),
  updatedByAdminUserId: text('updated_by_admin_user_id')
    .notNull()
    .references(() => adminUsers.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
