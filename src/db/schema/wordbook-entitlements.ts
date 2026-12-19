import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { adminUsers } from '@/db/schema/auth'
import { wordbooks } from '@/db/schema/content'
import { learnerAccounts } from '@/db/schema/learner-identity'

export const entitlementScopeTypes = ['wordbook', 'allPaid'] as const
export const entitlementSources = ['grant', 'redemption', 'purchase'] as const
export const redemptionCodePurposes = ['gift', 'partner', 'campaign'] as const

/**
 * A batch of single-use redemption codes (ADR 0104 §3). Every code in the batch grants the same
 * scope and duration; codes are only handed out for free through gifts, partners or campaigns.
 */
export const redemptionCodeBatches = pgTable(
  'redemption_code_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    purpose: text('purpose', { enum: redemptionCodePurposes }).notNull(),
    scopeType: text('scope_type', { enum: entitlementScopeTypes }).notNull(),
    wordbookId: uuid('wordbook_id').references(() => wordbooks.id),
    /** Entitlement length per redemption; null grants a permanent entitlement. */
    durationDays: integer('duration_days'),
    codeCount: integer('code_count').notNull(),
    codesExpireAt: timestamp('codes_expire_at', { withTimezone: true }).notNull(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('redemption_code_batches_created_idx').on(table.createdAt),
    check(
      'redemption_code_batches_scope',
      sql`(${table.scopeType} = 'wordbook' and ${table.wordbookId} is not null) or (${table.scopeType} = 'allPaid' and ${table.wordbookId} is null)`,
    ),
    check(
      'redemption_code_batches_duration',
      sql`${table.durationDays} is null or ${table.durationDays} between 1 and 3650`,
    ),
    check('redemption_code_batches_count', sql`${table.codeCount} between 1 and 1000`),
    check('redemption_code_batches_name', sql`length(trim(${table.name})) between 1 and 80`),
  ],
)

/** One single-use code. Redeeming fills the redemption columns exactly once. */
export const redemptionCodes = pgTable(
  'redemption_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => redemptionCodeBatches.id),
    code: text('code').notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    redeemedByAccountId: uuid('redeemed_by_account_id').references(() => learnerAccounts.id),
    redemptionIdempotencyKey: text('redemption_idempotency_key'),
  },
  (table) => [
    uniqueIndex('redemption_codes_code_idx').on(table.code),
    index('redemption_codes_batch_idx').on(table.batchId),
    index('redemption_codes_account_key_idx').on(
      table.redeemedByAccountId,
      table.redemptionIdempotencyKey,
    ),
    check('redemption_codes_shape', sql`${table.code} ~ '^[A-HJ-NP-Z2-9]{12}$'`),
    check(
      'redemption_codes_redemption',
      sql`(${table.redeemedAt} is null and ${table.redeemedByAccountId} is null and ${table.redemptionIdempotencyKey} is null) or (${table.redeemedAt} is not null and ${table.redeemedByAccountId} is not null and ${table.redemptionIdempotencyKey} is not null)`,
    ),
  ],
)

/**
 * An account's right to study paid wordbooks (ADR 0104 §1). Rows are only appended; revocation
 * marks the row instead of deleting it. `startsAt` can lie in the future when a limited
 * entitlement is extended after an existing one of the same scope.
 */
export const wordbookEntitlements = pgTable(
  'wordbook_entitlements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    scopeType: text('scope_type', { enum: entitlementScopeTypes }).notNull(),
    wordbookId: uuid('wordbook_id').references(() => wordbooks.id),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** Null means permanent. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    source: text('source', { enum: entitlementSources }).notNull(),
    redemptionCodeId: uuid('redemption_code_id').references(() => redemptionCodes.id),
    grantedByAdminUserId: text('granted_by_admin_user_id').references(() => adminUsers.id),
    grantReason: text('grant_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedByAdminUserId: text('revoked_by_admin_user_id').references(() => adminUsers.id),
    revokeReason: text('revoke_reason'),
  },
  (table) => [
    index('wordbook_entitlements_account_idx').on(table.accountId, table.revokedAt),
    uniqueIndex('wordbook_entitlements_redemption_code_idx').on(table.redemptionCodeId),
    check(
      'wordbook_entitlements_scope',
      sql`(${table.scopeType} = 'wordbook' and ${table.wordbookId} is not null) or (${table.scopeType} = 'allPaid' and ${table.wordbookId} is null)`,
    ),
    check(
      'wordbook_entitlements_period',
      sql`${table.expiresAt} is null or ${table.expiresAt} > ${table.startsAt}`,
    ),
    check(
      'wordbook_entitlements_source',
      sql`(${table.source} = 'grant' and ${table.grantedByAdminUserId} is not null and length(trim(${table.grantReason})) > 0 and ${table.redemptionCodeId} is null) or (${table.source} = 'redemption' and ${table.redemptionCodeId} is not null) or ${table.source} = 'purchase'`,
    ),
    check(
      'wordbook_entitlements_revocation',
      sql`(${table.revokedAt} is null and ${table.revokeReason} is null and ${table.revokedByAdminUserId} is null) or (${table.revokedAt} is not null and length(trim(${table.revokeReason})) > 0)`,
    ),
  ],
)

/** Failed redemption attempts, kept only to rate-limit code guessing per account. */
export const redemptionFailures = pgTable(
  'redemption_failures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    failedAt: timestamp('failed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('redemption_failures_account_idx').on(table.accountId, table.failedAt)],
)
