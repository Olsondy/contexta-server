import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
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
import type {
  ContentMigrationImportReport,
  PreviewBook,
  PreviewClip,
} from '@/modules/content-transfer/import-contracts'
import type { ImportRunData } from '@/modules/content-transfer/import-run-contracts'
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
    kind: text('kind', { enum: ['pack', 'check', 'plan', 'import', 'push'] }).notNull(),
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
    uniqueIndex('content_transfer_runs_one_check_idx')
      .on(table.kind)
      .where(sql`${table.kind} = 'check' and ${table.status} in ('pending', 'running')`),
    uniqueIndex('content_transfer_runs_one_inbound_idx')
      .on(sql`(1)`)
      .where(
        sql`${table.kind} in ('check', 'plan', 'import') and ${table.status} in ('pending', 'running')`,
      ),
    uniqueIndex('content_transfer_runs_active_push_idx')
      .on(table.packageId)
      .where(sql`${table.kind} = 'push' and ${table.status} in ('pending', 'running')`),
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

export const contentTransferReceiverKeys = pgTable(
  'content_transfer_receiver_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environment: text('environment').$type<ServerEnvironment['APP_ENV']>().notNull(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    registeredBy: text('registered_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_receiver_admin_fk',
      columns: [table.registeredBy],
      foreignColumns: [adminUsers.id],
    }),
    uniqueIndex('content_transfer_receiver_key_idx').on(table.environment, table.fingerprint),
  ],
)

export const contentTransferUploads = pgTable(
  'content_transfer_uploads',
  {
    packageId: uuid('package_id').primaryKey(),
    filename: text('filename').notNull(),
    expectedBytes: bigint('expected_bytes', { mode: 'number' }).notNull(),
    fingerprint: text('fingerprint').notNull(),
    storageBackend: text('storage_backend').notNull(),
    uploadId: text('upload_id'),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    sourceEnvironment: text('source_environment'),
    exportedAt: timestamp('exported_at', { withTimezone: true }),
    report: jsonb('report').$type<ContentMigrationImportReport>(),
    clips: jsonb('clips').$type<Record<string, PreviewClip>>(),
    pushKeyId: uuid('push_key_id'),
    pushKeyName: text('push_key_name'),
    pushSourceId: uuid('push_source_id'),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_uploads_package_fk',
      columns: [table.packageId],
      foreignColumns: [contentTransferPackages.id],
    }),
    foreignKey({
      name: 'content_transfer_upload_push_key_fk',
      columns: [table.pushKeyId],
      foreignColumns: [contentTransferReceiverKeys.id],
    }),
    uniqueIndex('content_transfer_upload_push_source_idx').on(table.pushKeyId, table.pushSourceId),
    index('content_transfer_uploads_expiry_idx')
      .on(table.expiresAt)
      .where(sql`${table.purgedAt} is null`),
    check('content_transfer_uploads_positive_size', sql`${table.expectedBytes} > 0`),
  ],
)

export const contentTransferPreviews = pgTable(
  'content_transfer_previews',
  {
    packageId: uuid('package_id').notNull(),
    bookCode: text('book_code').notNull(),
    position: integer('position').notNull(),
    preview: jsonb('preview').$type<PreviewBook>().notNull(),
  },
  (table) => [
    primaryKey({
      name: 'content_transfer_previews_pk',
      columns: [table.packageId, table.bookCode],
    }),
    foreignKey({
      name: 'content_transfer_previews_upload_fk',
      columns: [table.packageId],
      foreignColumns: [contentTransferUploads.packageId],
    }),
  ],
)

export const contentTransferImportDetails = pgTable(
  'content_transfer_import_details',
  {
    runId: uuid('run_id').primaryKey(),
    actorId: text('actor_id').notNull(),
    data: jsonb('data').$type<ImportRunData>().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_import_details_run_fk',
      columns: [table.runId],
      foreignColumns: [contentTransferRuns.id],
    }),
    foreignKey({
      name: 'content_transfer_import_details_actor_fk',
      columns: [table.actorId],
      foreignColumns: [adminUsers.id],
    }),
  ],
)

export const contentTransferSenderKeys = pgTable('content_transfer_sender_keys', {
  environment: text('environment').$type<ServerEnvironment['APP_ENV']>().primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  publicKey: text('public_key').notNull(),
  encryptedPrivateKey: text('encrypted_private_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const contentTransferPushNonces = pgTable(
  'content_transfer_push_nonces',
  {
    keyId: uuid('key_id').notNull(),
    nonce: uuid('nonce').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: 'content_transfer_push_nonces_pk', columns: [table.keyId, table.nonce] }),
    foreignKey({
      name: 'content_transfer_nonce_key_fk',
      columns: [table.keyId],
      foreignColumns: [contentTransferReceiverKeys.id],
    }),
    index('content_transfer_nonce_expiry_idx').on(table.expiresAt),
  ],
)

export const contentTransferTargets = pgTable(
  'content_transfer_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environment: text('environment').$type<ServerEnvironment['APP_ENV']>().notNull(),
    name: text('name').notNull(),
    origin: text('origin').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('content_transfer_target_origin_idx')
      .on(table.environment, table.origin)
      .where(sql`${table.removedAt} is null`),
  ],
)

export const contentTransferPushes = pgTable(
  'content_transfer_pushes',
  {
    deliveryId: uuid('delivery_id').primaryKey(),
    runId: uuid('run_id').notNull(),
    targetId: uuid('target_id').notNull(),
    senderFingerprint: text('sender_fingerprint').notNull(),
    remotePackageId: uuid('remote_package_id'),
  },
  (table) => [
    foreignKey({
      name: 'content_transfer_push_delivery_fk',
      columns: [table.deliveryId],
      foreignColumns: [contentTransferDeliveries.id],
    }),
    foreignKey({
      name: 'content_transfer_push_run_fk',
      columns: [table.runId],
      foreignColumns: [contentTransferRuns.id],
    }),
    foreignKey({
      name: 'content_transfer_push_target_fk',
      columns: [table.targetId],
      foreignColumns: [contentTransferTargets.id],
    }),
    uniqueIndex('content_transfer_push_run_idx').on(table.runId),
  ],
)
