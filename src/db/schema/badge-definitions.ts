import { sql } from 'drizzle-orm'
import { boolean, check, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import type { BadgeAction } from '@/modules/learning-rewards/badge-definition'

export const learningBadgeDefinitions = pgTable(
  'learning_badge_definitions',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    description: text('description'),
    material: text('material').$type<'silver' | 'gold'>().notNull(),
    action: text('action').$type<BadgeAction>().notNull(),
    threshold: integer('threshold').notNull(),
    assetVersion: text('asset_version'),
    enabled: boolean('enabled').default(true).notNull(),
    hasBeenGranted: boolean('has_been_granted').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'learning_badge_definitions_threshold_range',
      sql`${table.threshold} between 1 and 99999`,
    ),
    check('learning_badge_definitions_material', sql`${table.material} in ('silver', 'gold')`),
    check(
      'learning_badge_definitions_action',
      sql`${table.action} in ('wordCompletion','reviewCompleted','practiceDay','dailyGoal','correctedMistake','accountCreated','wordbookCompletion')`,
    ),
    check(
      'learning_badge_definitions_first_threshold',
      sql`${table.action} in ('wordCompletion','reviewCompleted','practiceDay','wordbookCompletion') or ${table.threshold} = 1`,
    ),
  ],
)

/** Only complete versions committed with a definition are publicly readable. */
export const learningBadgeAssetVersions = pgTable(
  'learning_badge_asset_versions',
  {
    badgeId: text('badge_id')
      .notNull()
      .references(() => learningBadgeDefinitions.id),
    version: text('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.badgeId, table.version] })],
)
