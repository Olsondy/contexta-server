import { z } from 'zod'

export const WORDBOOK_DESCRIPTION_MAX_LENGTH = 40
export const WORDBOOK_DESCRIPTION_ERROR = '描述不能超过 40 个字'

/** Count trimmed Unicode code points, including punctuation and internal whitespace. */
export function wordbookDescriptionLength(value: string): number {
  return Array.from(value.trim()).length
}

export const wordbookDescriptionSchema = z
  .string()
  .trim()
  .refine((value) => wordbookDescriptionLength(value) <= WORDBOOK_DESCRIPTION_MAX_LENGTH, {
    message: WORDBOOK_DESCRIPTION_ERROR,
  })
