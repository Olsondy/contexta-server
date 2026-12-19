import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type { GoalTargets } from '@/modules/learning-rewards/goal-plan-definition'
import { learnerAccounts, learnerClientSessions } from './learner-identity'
import { learningTrainingSessions } from './learning-facts'

export const learningGoalPresets = pgTable(
  'learning_goal_presets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    minutes: integer('minutes').notNull(),
    questions: integer('questions').notNull(),
    words: integer('words').notNull(),
  },
  (t) => [
    check(
      'goal_preset_ranges',
      sql`${t.minutes} between 1 and 1440 and ${t.questions} between 1 and 100 and ${t.words} between 1 and 1000`,
    ),
  ],
)
export const learningGoalConfiguration = pgTable(
  'learning_goal_configuration',
  {
    id: integer('id').primaryKey(),
    mapping: jsonb('mapping').$type<string[]>().notNull(),
    revision: integer('revision').notNull().default(1),
  },
  (t) => [
    check('goal_configuration_singleton', sql`${t.id}=1`),
    check('goal_mapping_length', sql`jsonb_array_length(${t.mapping})=16`),
  ],
)
export const learningGoalPlans = pgTable('learning_goal_plans', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
  targets: jsonb('targets').$type<GoalTargets>().notNull(),
  enabled: boolean('enabled').notNull(),
  answers: jsonb('answers').$type<{ schedule: string; intensity: string }>().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
})
export const learningGoalPlanHistory = pgTable(
  'learning_goal_plan_history',
  {
    sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity(),
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    targets: jsonb('targets').$type<GoalTargets>().notNull(),
    enabled: boolean('enabled').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('goal_plan_history_account_date_idx').on(t.accountId, t.changedAt)],
)
export const learningPracticeIntervals = pgTable(
  'learning_practice_intervals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningTrainingSessions.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('practice_intervals_account_start_idx').on(t.accountId, t.startedAt),
    check('practice_interval_positive', sql`${t.endedAt}>${t.startedAt}`),
  ],
)
export const learningPracticeClocks = pgTable(
  'learning_practice_clocks',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    clientSessionId: uuid('client_session_id')
      .notNull()
      .references(() => learnerClientSessions.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningTrainingSessions.id),
    clockId: uuid('clock_id').notNull(),
    sequence: integer('sequence').notNull(),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }).notNull(),
    // Server time of the start that opened this clockId; the idle limit counts from here or a later event.
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    active: boolean('active').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.clientSessionId, t.sessionId] }),
    check('practice_clock_sequence_nonnegative', sql`${t.sequence} >= 0`),
  ],
)
export const learningGoalWordDays = pgTable(
  'learning_goal_word_days',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    wordId: uuid('word_id').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.date, t.wordId] })],
)
export const learningGoalAchievements = pgTable(
  'learning_goal_achievements',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => learnerAccounts.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    achievedAt: timestamp('achieved_at', { withTimezone: true }).notNull(),
    reason: text('reason').$type<'practice' | 'adjustment' | 'reenabled'>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.date] }),
    check('goal_achievement_reason', sql`${t.reason} in ('practice','adjustment','reenabled')`),
  ],
)
