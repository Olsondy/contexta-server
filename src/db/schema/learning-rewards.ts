import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { learnerAccounts } from '@/db/schema/learner-identity'

export const learningRewardRules = pgTable(
  'learning_reward_rules',
  {
    eventCode: text('event_code').primaryKey(),
    amount: integer('amount').notNull(),
    thresholdPercent: integer('threshold_percent'),
    enabled: boolean('enabled').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('learning_reward_rules_amount_nonnegative', sql`${table.amount} >= 0`),
    check(
      'learning_reward_rules_threshold_range',
      sql`${table.thresholdPercent} is null or ${table.thresholdPercent} between 0 and 100`,
    ),
  ],
)

export const learningRewardTransactions = pgTable(
  'learning_reward_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    anonymousSubjectId: uuid('anonymous_subject_id'),
    unit: text('unit').notNull(),
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_reward_transactions_source_reason_idx').on(
      table.sourceType,
      table.sourceId,
      table.reason,
    ),
    index('learning_reward_transactions_account_occurred_idx').on(
      table.accountId,
      table.occurredAt,
    ),
    check(
      'learning_reward_transactions_subject_shape',
      sql`(${table.accountId} is not null) <> (${table.anonymousSubjectId} is not null)`,
    ),
    check('learning_reward_transactions_nonzero', sql`${table.amount} <> 0`),
    check(
      'learning_reward_transactions_unit_sign',
      sql`(${table.unit} = 'xp' and ${table.amount} > 0) or (${table.unit} = 'points')`,
    ),
  ],
)

export const learningDailyQuestionClaims = pgTable(
  'learning_daily_question_claims',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    questionId: uuid('question_id').notNull(),
    activityDate: date('activity_date', { mode: 'string' }).notNull(),
    firstEventId: uuid('first_event_id').notNull(),
  },
  (table) => [
    uniqueIndex('learning_daily_question_claims_scope_idx').on(
      table.accountId,
      table.questionId,
      table.activityDate,
    ),
  ],
)

export const learningDailyGoals = pgTable(
  'learning_daily_goals',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => learnerAccounts.id),
    questionCount: integer('question_count').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    check('learning_daily_goals_count_range', sql`${table.questionCount} between 1 and 100`),
  ],
)

export const learningRewardBadges = pgTable(
  'learning_reward_badges',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    badgeId: text('badge_id').notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_reward_badges_account_badge_idx').on(table.accountId, table.badgeId),
  ],
)

export const learningCompanions = pgTable('learning_companions', {
  id: uuid('id').defaultRandom().primaryKey(),
  accountId: uuid('account_id')
    .notNull()
    .unique()
    .references(() => learnerAccounts.id),
  equippedColorId: text('equipped_color_id'),
  equippedAccessoryId: text('equipped_accessory_id'),
  equippedPetId: text('equipped_pet_id'),
  equippedHatId: text('equipped_hat_id'),
  equippedScarfId: text('equipped_scarf_id'),
  equippedGlovesId: text('equipped_gloves_id'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull(),
})

export const learningBuddyOwnership = pgTable(
  'learning_buddy_ownership',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    buddyId: text('buddy_id').notNull(),
    acquisition: text('acquisition').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).notNull(),
    selectedFormId: text('selected_form_id').notNull().default('base'),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.buddyId] }),
    check('learning_buddy_ownership_acquisition', sql`${table.acquisition} in ('free', 'points')`),
    check('learning_buddy_ownership_form_id', sql`${table.selectedFormId} ~ '^[a-z0-9-]+$'`),
  ],
)

export const learningBuddyFormUnlocks = pgTable(
  'learning_buddy_form_unlocks',
  {
    accountId: uuid('account_id').notNull(),
    buddyId: text('buddy_id').notNull(),
    formId: text('form_id').notNull(),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }).notNull(),
    accountLevel: integer('account_level').notNull(),
    xpTotal: integer('xp_total').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.buddyId, table.formId] }),
    foreignKey({
      columns: [table.accountId, table.buddyId],
      foreignColumns: [learningBuddyOwnership.accountId, learningBuddyOwnership.buddyId],
    }).onDelete('cascade'),
    check('learning_buddy_form_unlocks_level_positive', sql`${table.accountLevel} > 0`),
    check('learning_buddy_form_unlocks_xp_nonnegative', sql`${table.xpTotal} >= 0`),
    check(
      'learning_buddy_form_unlocks_advanced',
      sql`${table.formId} <> 'base' and ${table.formId} ~ '^[a-z0-9-]+$'`,
    ),
  ],
)

export const learningBuddySelections = pgTable('learning_buddy_selections', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => learnerAccounts.id),
  currentBuddyId: text('current_buddy_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
})

export const learningBuddyCatalog = pgTable(
  'learning_buddy_catalog',
  {
    buddyId: text('buddy_id').primaryKey(),
    pricePoints: integer('price_points').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('learning_buddy_catalog_price_positive', sql`${table.pricePoints} > 0`)],
)

// Display names only; buddies and forms stay registered in code.
export const learningBuddyNames = pgTable(
  'learning_buddy_names',
  {
    buddyId: text('buddy_id').primaryKey(),
    name: text('name').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('learning_buddy_names_length', sql`char_length(${table.name}) between 1 and 20`),
  ],
)

export const learningBuddyFormNames = pgTable(
  'learning_buddy_form_names',
  {
    buddyId: text('buddy_id').notNull(),
    formId: text('form_id').notNull(),
    name: text('name').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.buddyId, table.formId] }),
    check('learning_buddy_form_names_length', sql`char_length(${table.name}) between 1 and 20`),
  ],
)

export const learningBuddyRedemptions = pgTable(
  'learning_buddy_redemptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    anonymousSubjectId: uuid('anonymous_subject_id'),
    buddyId: text('buddy_id').notNull(),
    pointsSpent: integer('points_spent').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_buddy_redemptions_account_buddy_idx').on(table.accountId, table.buddyId),
    uniqueIndex('learning_buddy_redemptions_account_key_idx').on(
      table.accountId,
      table.idempotencyKey,
    ),
    check(
      'learning_buddy_redemptions_subject_shape',
      sql`(${table.accountId} is not null) <> (${table.anonymousSubjectId} is not null)`,
    ),
    check('learning_buddy_redemptions_points_positive', sql`${table.pointsSpent} > 0`),
  ],
)

export const learningAppearances = pgTable(
  'learning_appearances',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    pricePoints: integer('price_points').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('learning_appearances_kind', sql`${table.kind} in ('color', 'accessory', 'pet')`),
    check('learning_appearances_price_nonnegative', sql`${table.pricePoints} >= 0`),
  ],
)

export const learningPointRedemptions = pgTable(
  'learning_point_redemptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    anonymousSubjectId: uuid('anonymous_subject_id'),
    appearanceId: text('appearance_id')
      .notNull()
      .references(() => learningAppearances.id),
    pointsSpent: integer('points_spent').notNull(),
    idempotencyKey: text('idempotency_key'),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_point_redemptions_account_appearance_idx').on(
      table.accountId,
      table.appearanceId,
    ),
    uniqueIndex('learning_point_redemptions_account_key_idx').on(
      table.accountId,
      table.idempotencyKey,
    ),
    check(
      'learning_point_redemptions_subject_shape',
      sql`(${table.accountId} is not null) <> (${table.anonymousSubjectId} is not null)`,
    ),
    check('learning_point_redemptions_points_nonnegative', sql`${table.pointsSpent} >= 0`),
  ],
)
