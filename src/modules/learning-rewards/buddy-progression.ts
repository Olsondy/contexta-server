import { z } from 'zod'
import { basicBuddyFormId, findBuddy } from '@/modules/learning-rewards/buddy-registry'

const levelSchema = z.strictObject({
  level: z.number().int().positive(),
  minimumXp: z.number().int().nonnegative(),
})
const formSchema = z.strictObject({
  buddyId: z.string().min(1),
  formId: z.string().regex(/^[a-z0-9-]+$/),
  requiredLevel: z.number().int().positive(),
})

export type AccountLevelDefinition = z.infer<typeof levelSchema>
export type AdvancedBuddyFormDefinition = z.infer<typeof formSchema>
export type RegisteredAdvancedBuddyForm = Omit<AdvancedBuddyFormDefinition, 'requiredLevel'> & {
  name: string
}
export const maximumAccountLevel = 30
// Advanced identities are registered with their artwork; required levels live in parameters.
export const registeredAdvancedBuddyForms: readonly RegisteredAdvancedBuddyForm[] = Object.freeze([
  { buddyId: 'dalmatian', formId: 'detective', name: 'Sleuth' },
  { buddyId: 'dalmatian', formId: 'street-cool', name: 'Shades' },
  { buddyId: 'dalmatian', formId: 'gentleman', name: 'Dapper' },
  { buddyId: 'calf', formId: 'scholar', name: 'Scholar' },
  { buddyId: 'calf', formId: 'gardener', name: 'Gardener' },
  { buddyId: 'calf', formId: 'explorer', name: 'Explorer' },
])
export type BuddyProgression = {
  readonly levels: readonly AccountLevelDefinition[]
  readonly forms: readonly AdvancedBuddyFormDefinition[]
}

/** Validate a resolved parameter snapshot. Higher-level thresholds always come from parameters. */
export function defineBuddyProgression(input: BuddyProgression): BuddyProgression {
  const levels = z.array(levelSchema).parse(input.levels)
  const forms = z.array(formSchema).parse(input.forms)
  for (const [index, entry] of levels.entries()) {
    const previous = levels[index - 1]
    if (previous && (entry.level <= previous.level || entry.minimumXp <= previous.minimumXp))
      throw new TypeError('Account levels and XP thresholds must strictly increase')
  }
  const keys = new Set<string>()
  for (const form of forms) {
    const key = `${form.buddyId}:${form.formId}`
    if (!findBuddy(form.buddyId) || form.formId === basicBuddyFormId || keys.has(key))
      throw new TypeError('Advanced forms must belong to registered buddies and have unique IDs')
    if (!levels.some((entry) => entry.level === form.requiredLevel))
      throw new TypeError('Advanced forms must reference a registered account level')
    keys.add(key)
  }
  return Object.freeze({
    levels: Object.freeze(levels.map((entry) => Object.freeze(entry))),
    forms: Object.freeze(forms.map((entry) => Object.freeze(entry))),
  })
}

export type AccountLevel = { level: number; levelStartXp: number; nextLevelXp: number | null }

/** Lv 1 at zero is the structural floor; no higher threshold is inferred when unconfigured. */
export function projectAccountLevel(progression: BuddyProgression, xpTotal: number): AccountLevel {
  let current = { level: 1, minimumXp: 0 }
  for (const entry of progression.levels) {
    if (xpTotal < entry.minimumXp)
      return { level: current.level, levelStartXp: current.minimumXp, nextLevelXp: entry.minimumXp }
    current = entry
  }
  return { level: current.level, levelStartXp: current.minimumXp, nextLevelXp: null }
}

export function accountLevelForXp(progression: BuddyProgression, xpTotal: number): number {
  return projectAccountLevel(progression, xpTotal).level
}

export function projectSessionLevelUp(
  progression: BuddyProgression,
  xpTotal: number,
  sessionXpGranted: number,
) {
  const from = accountLevelForXp(progression, Math.max(0, xpTotal - sessionXpGranted))
  const to = accountLevelForXp(progression, xpTotal)
  return from < to ? { from, to } : null
}
