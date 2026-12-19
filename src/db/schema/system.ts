import { sql } from 'drizzle-orm'
import {
  check,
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

export const jobStatus = pgEnum('job_status', [
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
])

export const backgroundJobs = pgTable(
  'background_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: text('type').notNull(),
    generationRunId: uuid('generation_run_id'),
    status: jobStatus('status').notNull().default('pending'),
    payload: jsonb('payload').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('background_jobs_claim_idx').on(table.status, table.availableAt),
    uniqueIndex('background_jobs_generation_run_idx').on(table.generationRunId),
    check('background_jobs_attempts_nonnegative', sql`${table.attempts} >= 0`),
    check('background_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
  ],
)
