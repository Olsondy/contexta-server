import { sql } from 'drizzle-orm'
import { learningAccountLevels, learningBuddyFormLevels } from '@/db/schema/learning-progression'
import type { DbTransaction } from '@/modules/audit/service'
import {
  type BuddyProgression,
  defineBuddyProgression,
  registeredAdvancedBuddyForms,
} from '@/modules/learning-rewards/buddy-progression'

/** Lock before account locks so parameter saves cannot race XP grants or unlock reads. */
export async function lockProgressionConfiguration(tx: DbTransaction, write = false) {
  if (write) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('learning-progression', 0))`)
  } else {
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtextextended('learning-progression', 0))`,
    )
  }
}

export async function readBuddyProgression(tx: DbTransaction): Promise<BuddyProgression> {
  await lockProgressionConfiguration(tx)
  const [levels, formLevels] = await Promise.all([
    tx
      .select({ level: learningAccountLevels.level, minimumXp: learningAccountLevels.minimumXp })
      .from(learningAccountLevels)
      .orderBy(learningAccountLevels.level),
    tx
      .select({
        buddyId: learningBuddyFormLevels.buddyId,
        formId: learningBuddyFormLevels.formId,
        requiredLevel: learningBuddyFormLevels.requiredLevel,
      })
      .from(learningBuddyFormLevels),
  ])
  const allowed = new Set(
    registeredAdvancedBuddyForms.map((form) => `${form.buddyId}:${form.formId}`),
  )
  return defineBuddyProgression({
    levels,
    forms: formLevels.filter((form) => allowed.has(`${form.buddyId}:${form.formId}`)),
  })
}
