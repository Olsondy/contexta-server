import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
  wordRevisions,
  words,
} from '@/db/schema/content'
import { generationEnvironment } from '@/db/schema/generation-governance'
import { learnerAccounts } from '@/db/schema/learner-identity'
import type { ReleaseContentSnapshot } from '@/modules/content/release/contracts'
import type { RewardBadgeId } from '@/modules/learning-rewards/repository'

export const learningTrainingSessionStatus = pgEnum('learning_training_session_status', [
  'in_progress',
  'completed',
  'superseded',
  'revoked',
])

export const learningQuestionState = pgEnum('learning_question_state', [
  'pending',
  'answered_correct',
  'answered_incorrect',
  'revealed',
])

export const learningTrainingPurpose = pgEnum('learning_training_purpose', ['practice', 'review'])

export const learningEventType = pgEnum('learning_event_type', [
  'answer',
  'reveal',
  'skip',
  'complete',
])

export const learningTrainingSessions = pgTable(
  'learning_training_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    anonymousSubjectId: uuid('anonymous_subject_id'),
    environment: generationEnvironment('environment').notNull(),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => wordbookReleases.id),
    releaseItemId: uuid('release_item_id')
      .notNull()
      .references(() => wordbookReleaseItems.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    snapshotSchemaVersion: text('snapshot_schema_version').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    contentSnapshot: jsonb('content_snapshot').$type<ReleaseContentSnapshot>().notNull(),
    purpose: learningTrainingPurpose('purpose').notNull().default('practice'),
    questionCount: integer('question_count').notNull(),
    status: learningTrainingSessionStatus('status').notNull().default('in_progress'),
    version: integer('version').notNull().default(1),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learning_sessions_active_account_book_word_idx')
      .on(table.accountId, table.wordbookId, table.wordId)
      .where(sql`${table.status} = 'in_progress'`),
    index('learning_sessions_account_status_updated_idx').on(
      table.accountId,
      table.status,
      table.updatedAt,
    ),
    index('learning_sessions_release_status_idx').on(table.releaseId, table.status),
    index('learning_sessions_revision_status_idx').on(table.wordRevisionId, table.status),
    index('learning_sessions_snapshot_gin_idx').using('gin', table.contentSnapshot),
    check('learning_sessions_version_positive', sql`${table.version} > 0`),
    check('learning_sessions_question_count_positive', sql`${table.questionCount} > 0`),
    check(
      'learning_sessions_subject_shape',
      sql`(${table.accountId} is not null) <> (${table.anonymousSubjectId} is not null)`,
    ),
    check(
      'learning_sessions_snapshot_shape',
      sql`${table.snapshotSchemaVersion} in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and length(trim(${table.snapshotHash})) > 0`,
    ),
    check(
      'learning_sessions_terminal_shape',
      sql`(
        ${table.status} = 'in_progress'
        and ${table.completedAt} is null
        and ${table.supersededAt} is null
        and ${table.revokedAt} is null
      ) or (
        ${table.status} = 'completed'
        and ${table.completedAt} is not null
        and ${table.supersededAt} is null
        and ${table.revokedAt} is null
      ) or (
        ${table.status} = 'superseded'
        and ${table.completedAt} is null
        and ${table.supersededAt} is not null
        and ${table.revokedAt} is null
      ) or (
        ${table.status} = 'revoked'
        and ${table.completedAt} is null
        and ${table.supersededAt} is null
        and ${table.revokedAt} is not null
      )`,
    ),
  ],
)

export const learningSessionQuestions = pgTable(
  'learning_session_questions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningTrainingSessions.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id').notNull(),
    position: integer('position').notNull(),
    state: learningQuestionState('state').notNull().default('pending'),
    selectedAnswer: jsonb('selected_answer').$type<{
      selectedOptionId?: string
      value?: boolean
    }>(),
    correct: boolean('correct'),
    deferredAt: timestamp('deferred_at', { withTimezone: true }),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learning_session_questions_session_question_idx').on(
      table.sessionId,
      table.questionId,
    ),
    uniqueIndex('learning_session_questions_session_position_idx').on(
      table.sessionId,
      table.position,
    ),
    index('learning_session_questions_session_state_idx').on(table.sessionId, table.state),
    check('learning_session_questions_position_positive', sql`${table.position} > 0`),
    check(
      'learning_session_questions_state_shape',
      sql`(${table.state} = 'pending' and ${table.handledAt} is null and ${table.correct} is null) or (${table.state} = 'revealed' and ${table.handledAt} is not null and ${table.correct} is null) or (${table.state} in ('answered_correct', 'answered_incorrect') and ${table.handledAt} is not null and ${table.correct} is not null)`,
    ),
  ],
)

export const learningEvents = pgTable(
  'learning_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id').references(() => learnerAccounts.id),
    anonymousSubjectId: uuid('anonymous_subject_id'),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningTrainingSessions.id),
    questionId: uuid('question_id'),
    type: learningEventType('type').notNull(),
    clientEventId: uuid('client_event_id'),
    answer: jsonb('answer').$type<{ selectedOptionId?: string; value?: boolean }>(),
    correct: boolean('correct'),
    rewardOutcome: jsonb('reward_outcome').$type<{
      eventXpGranted: number
      completionPointsGranted: number
      badgesGranted: RewardBadgeId[]
      goalReachedByEvent: boolean
      completed: boolean
    }>(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('learning_events_account_client_event_idx')
      .on(table.accountId, table.clientEventId)
      .where(sql`${table.accountId} is not null and ${table.clientEventId} is not null`),
    index('learning_events_handled_occurred_idx')
      .on(table.occurredAt)
      .where(sql`${table.type} in ('answer', 'reveal')`),
    index('learning_events_session_occurred_idx').on(table.sessionId, table.occurredAt),
    index('learning_events_account_occurred_idx').on(table.accountId, table.occurredAt),
    index('learning_events_account_handled_question_idx')
      .on(table.accountId, table.questionId)
      .where(sql`${table.type} in ('answer', 'reveal')`),
    check(
      'learning_events_subject_shape',
      sql`(${table.accountId} is not null) <> (${table.anonymousSubjectId} is not null)`,
    ),
    check(
      'learning_events_payload_shape',
      sql`(${table.type} = 'answer' and ${table.questionId} is not null and ${table.answer} is not null and ${table.correct} is not null and ${table.clientEventId} is not null) or (${table.type} in ('reveal', 'skip') and ${table.questionId} is not null and ${table.answer} is null and ${table.correct} is null and ${table.clientEventId} is not null) or (${table.type} = 'complete' and ${table.questionId} is null and ${table.answer} is null and ${table.correct} is null and ${table.clientEventId} is null)`,
    ),
  ],
)

export const learningNeedsReview = pgTable(
  'learning_needs_review',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    wordRevisionId: uuid('word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    questionId: uuid('question_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_needs_review_scope_idx').on(
      table.accountId,
      table.wordbookId,
      table.wordId,
      table.wordRevisionId,
      table.questionId,
    ),
    index('learning_needs_review_account_book_word_idx').on(
      table.accountId,
      table.wordbookId,
      table.wordId,
    ),
  ],
)

export const learningWordCompletions = pgTable(
  'learning_word_completions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    latestWordRevisionId: uuid('latest_word_revision_id')
      .notNull()
      .references(() => wordRevisions.id),
    firstCompletedAt: timestamp('first_completed_at', { withTimezone: true }).notNull(),
    latestCompletedAt: timestamp('latest_completed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_word_completions_scope_idx').on(
      table.accountId,
      table.wordbookId,
      table.wordId,
    ),
    index('learning_word_completions_account_latest_idx').on(
      table.accountId,
      table.latestCompletedAt,
    ),
  ],
)

export const learningDailyWordCompletions = pgTable(
  'learning_daily_word_completions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordbookId: uuid('wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    activityDate: date('activity_date', { mode: 'string' }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_daily_word_completions_scope_idx').on(
      table.accountId,
      table.wordbookId,
      table.wordId,
      table.activityDate,
    ),
    index('learning_daily_word_completions_account_book_date_idx').on(
      table.accountId,
      table.wordbookId,
      table.activityDate,
    ),
  ],
)

export const learningBookmarks = pgTable(
  'learning_bookmarks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    wordId: uuid('word_id')
      .notNull()
      .references(() => words.id),
    contextWordbookId: uuid('context_wordbook_id')
      .notNull()
      .references(() => wordbooks.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_bookmarks_account_word_idx').on(table.accountId, table.wordId),
    index('learning_bookmarks_account_updated_idx').on(table.accountId, table.updatedAt),
  ],
)

export const learningCurrentWordbooks = pgTable('learning_current_wordbooks', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => learnerAccounts.id),
  wordbookId: uuid('wordbook_id')
    .notNull()
    .references(() => wordbooks.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
})

export const learningIdempotencyRecords = pgTable(
  'learning_idempotency_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id),
    command: text('command').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('learning_idempotency_account_command_key_idx').on(
      table.accountId,
      table.command,
      table.idempotencyKey,
    ),
    index('learning_idempotency_expiry_idx').on(table.expiresAt),
  ],
)
