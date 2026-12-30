import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { ServerEnvironment } from '@/config/env'
import type {
  ExportBookSnapshot,
  ExportRunStatus,
  ExportSelection,
  ExportSummary,
} from '@/modules/content-transfer/contracts'
import { adminUsers } from './auth'

export const contentTransferPackages = pgTable(
  'content_transfer_packages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environment: text('environment').$type<ServerEnvironment['APP_ENV']>().notNull(),
    direction: text('direction', { enum: ['export', 'import'] }).notNull(),
    requestedByAdminUserId: text('requested_by_admin_user_id').notNull(),
    selection: jsonb('selection').$type<ExportSelection>().notNull(),
    wordbooks: jsonb('wordbooks').$type<ExportBookSnapshot[]>().notNull(),
    sha256: text('sha256'),
    byteSize: bigint('byte_size', { mode: 'number' }),
    summary: jsonb('summary').$type<ExportSummary>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_packages_admin_fk',
      columns: [table.requestedByAdminUserId],
      foreignColumns: [adminUsers.id],
    }),
    index('content_transfer_packages_history_idx').on(
      table.environment,
      table.direction,
      table.createdAt,
      table.id,
    ),
    check(
      'content_transfer_packages_digest_shape',
      sql`${table.sha256} is null or ${table.sha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'content_transfer_packages_positive_size',
      sql`${table.byteSize} is null or ${table.byteSize} > 0`,
    ),
  ],
)

export const contentTransferRuns = pgTable(
  'content_transfer_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    packageId: uuid('package_id').notNull(),
    kind: text('kind', { enum: ['pack', 'check', 'import'] }).notNull(),
    status: text('status').$type<ExportRunStatus>().notNull().default('pending'),
    progress: integer('progress').notNull().default(0),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_runs_package_fk',
      columns: [table.packageId],
      foreignColumns: [contentTransferPackages.id],
    }),
    uniqueIndex('content_transfer_runs_unique_pack_idx')
      .on(table.packageId)
      .where(sql`${table.kind} = 'pack'`),
    index('content_transfer_runs_package_idx').on(table.packageId, table.kind, table.createdAt),
    index('content_transfer_runs_active_idx')
      .on(table.kind, table.heartbeatAt)
      .where(sql`${table.status} in ('pending', 'running')`),
    check('content_transfer_runs_progress_range', sql`${table.progress} between 0 and 100`),
    check(
      'content_transfer_runs_valid_status',
      sql`${table.status} in ('pending', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled')`,
    ),
  ],
)

export const contentTransferDeliveries = pgTable(
  'content_transfer_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    packageId: uuid('package_id').notNull(),
    method: text('method', { enum: ['download', 'push', 'upload'] }).notNull(),
    requestedByAdminUserId: text('requested_by_admin_user_id').notNull(),
    status: text('status', { enum: ['running', 'succeeded', 'failed'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_deliveries_package_fk',
      columns: [table.packageId],
      foreignColumns: [contentTransferPackages.id],
    }),
    foreignKey({
      name: 'content_transfer_deliveries_admin_fk',
      columns: [table.requestedByAdminUserId],
      foreignColumns: [adminUsers.id],
    }),
    index('content_transfer_deliveries_package_idx').on(table.packageId, table.createdAt),
  ],
)
