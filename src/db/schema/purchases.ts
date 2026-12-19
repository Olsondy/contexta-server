import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { wordbooks } from '@/db/schema/content'
import { learnerAccounts } from '@/db/schema/learner-identity'
import { wordbookEntitlements } from '@/db/schema/wordbook-entitlements'

export const purchaseStatuses = ['created', 'paid', 'granted', 'failed', 'closed'] as const
export const purchaseKinds = ['wordbook', 'quarterly', 'yearly'] as const

/** Immutable commercial snapshot. Status and delivery facts are appended in events. */
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    outTradeNo: text('out_trade_no').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    productId: text('product_id').notNull(),
    kind: text('kind', { enum: purchaseKinds }).notNull(),
    wordbookId: uuid('wordbook_id').references(() => wordbooks.id),
    durationDays: integer('duration_days'),
    priceFen: integer('price_fen').notNull(),
    environment: text('environment', { enum: ['sandbox', 'production'] }).notNull(),
    applicationEnvironment: text('application_environment').notNull(),
    appId: text('app_id').notNull(),
    offerId: text('offer_id').notNull(),
    /** Erased together by the irreversible account finalizer; financial fields stay immutable. */
    subjectDigest: text('subject_digest'),
    protectedOpenid: text('protected_openid'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('purchase_orders_out_trade_no_idx').on(t.outTradeNo),
    index('purchase_orders_account_product_idx').on(t.accountId, t.productId),
    check('purchase_orders_number', sql`${t.outTradeNo} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,31}$'`),
    check('purchase_orders_product', sql`${t.productId} ~ '^[A-Za-z0-9_-]{1,20}$'`),
    check('purchase_orders_price', sql`${t.priceFen} > 0`),
    check(
      'purchase_orders_identity_pair',
      sql`(${t.subjectDigest} is null) = (${t.protectedOpenid} is null)`,
    ),
    check('purchase_orders_environment', sql`${t.environment} in ('sandbox','production')`),
    check(
      'purchase_orders_terms',
      sql`(${t.kind} = 'wordbook' and ${t.wordbookId} is not null and ${t.durationDays} is null) or (${t.kind} = 'quarterly' and ${t.wordbookId} is null and ${t.durationDays} = 90) or (${t.kind} = 'yearly' and ${t.wordbookId} is null and ${t.durationDays} = 365)`,
    ),
  ],
)

export const purchaseOrderEvents = pgTable(
  'purchase_order_events',
  {
    sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => purchaseOrders.id),
    status: text('status', { enum: purchaseStatuses }).notNull(),
    cause: text('cause').notNull(),
    transactionId: text('transaction_id'),
    entitlementId: uuid('entitlement_id').references(() => wordbookEntitlements.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('purchase_order_events_order_idx').on(t.orderId, t.sequence),
    uniqueIndex('purchase_order_events_entitlement_idx').on(t.entitlementId),
    uniqueIndex('purchase_order_events_delivery_idx')
      .on(t.orderId)
      .where(sql`${t.cause} = 'delivery'`),
    check(
      'purchase_order_events_status',
      sql`${t.status} in ('created','paid','granted','failed','closed')`,
    ),
  ],
)

/** Keys refer to the order, never to stored login codes or signed payment responses. */
export const purchaseOrderKeys = pgTable(
  'purchase_order_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    keyDigest: text('key_digest').notNull(),
    requestDigest: text('request_digest').notNull(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => purchaseOrders.id),
  },
  (t) => [uniqueIndex('purchase_order_keys_account_key_idx').on(t.accountId, t.keyDigest)],
)

export const purchaseRefunds = pgTable(
  'purchase_refunds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => purchaseOrders.id),
    refundId: text('refund_id').notNull(),
    refundFen: integer('refund_fen').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('purchase_refunds_provider_id_idx').on(t.refundId),
    index('purchase_refunds_order_idx').on(t.orderId),
    check('purchase_refunds_amount', sql`${t.refundFen} > 0`),
  ],
)

/** Mutable scheduling state only; the commercial and financial history stays immutable. */
export const purchaseReconciliations = pgTable(
  'purchase_reconciliations',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => purchaseOrders.id),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(12),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
    lastQueriedAt: timestamp('last_queried_at', { withTimezone: true }),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastFailureCode: text('last_failure_code'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('purchase_reconciliations_due_idx').on(t.availableAt),
    check('purchase_reconciliations_attempts', sql`${t.attempts} >= 0`),
    check(
      'purchase_reconciliations_max_attempts',
      sql`${t.maxAttempts} between 1 and 100 and ${t.attempts} <= ${t.maxAttempts}`,
    ),
  ],
)
