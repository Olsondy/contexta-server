import { z } from 'zod'
import { learningBuddyFormNames, learningBuddyNames } from '@/db/schema/learning-rewards'
import type { DbHandle } from '@/modules/audit/service'
import { registeredAdvancedBuddyForms } from '@/modules/learning-rewards/buddy-progression'
import {
  basicBuddyFormId,
  basicBuddyFormName,
  findBuddy,
} from '@/modules/learning-rewards/buddy-registry'

export const buddyDisplayNameSchema = z
  .string()
  .trim()
  .min(1, '请输入名称')
  .max(20, '名称不能超过 20 个字符')

export function defaultBuddyFormName(buddyId: string, formId: string) {
  if (formId === basicBuddyFormId) return basicBuddyFormName
  return (
    registeredAdvancedBuddyForms.find((form) => form.buddyId === buddyId && form.formId === formId)
      ?.name ?? formId
  )
}

export type BuddyNames = {
  buddy(buddyId: string): string
  form(buddyId: string, formId: string): string
}

/** Operator-edited display names over the code registry; identities never come from these rows. */
export async function readBuddyNames(executor: DbHandle): Promise<BuddyNames> {
  const [buddies, forms] = await Promise.all([
    executor.select().from(learningBuddyNames),
    executor.select().from(learningBuddyFormNames),
  ])
  const buddyNames = new Map(buddies.map((row) => [row.buddyId, row.name]))
  const formNames = new Map(forms.map((row) => [`${row.buddyId}:${row.formId}`, row.name]))
  return {
    buddy: (buddyId) => buddyNames.get(buddyId) ?? findBuddy(buddyId)?.name ?? buddyId,
    form: (buddyId, formId) =>
      formNames.get(`${buddyId}:${formId}`) ?? defaultBuddyFormName(buddyId, formId),
  }
}
