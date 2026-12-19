import { z } from 'zod'

export const learningPurposeNameSchema = z.string().trim().min(1).max(80)

/** Agent observation scope meaning every purpose in the confirmed purpose list. */
export const ALL_PURPOSES = '*'

/** Server-generated purpose code; never taken from model output. */
export const learningPurposeCodeSchema = z.string().regex(/^purpose-[a-f0-9]{24}$/u)

export const targetPurposesSchema = z
  .array(learningPurposeCodeSchema)
  .min(1)
  .max(8)
  .refine((purposes) => new Set(purposes).size === purposes.length, {
    message: '学习用途不能重复',
  })

export type LearningPurposeCode = z.infer<typeof learningPurposeCodeSchema>

/**
 * Identity of a purpose name: registration, conversation Fact scopes and purpose/context collision
 * checks all compare names through this normalization.
 */
export function purposeScopeKey(name: string): string {
  return name.normalize('NFKC').trim().toLocaleLowerCase('zh-CN').replace(/\s+/gu, ' ')
}

export function normalizeLearningPurposeName(rawName: string) {
  return purposeScopeKey(learningPurposeNameSchema.parse(rawName.normalize('NFKC')))
}
