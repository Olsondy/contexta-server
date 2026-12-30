import { z } from 'zod'

export const importChoiceSchema = z
  .array(
    z.object({
      code: z.string().max(256),
      forceRevisionIds: z.array(z.uuid()).max(10000),
    }),
  )
  .min(1)
  .max(1000)
export type ImportChoice = z.infer<typeof importChoiceSchema>

export type ImportCounts = {
  words: number
  review: number
  added: number
  updated: number
  matched: number
  skipped: number
  filled: number
  replaced: number
  members: number
  conflicts: string[]
}

export type ImportBookResult = {
  code: string
  name: string
  targetDigest: string
  expected: ImportCounts
  actual?: ImportCounts
  failure?: string
}

export type ImportRunData = {
  checkId: string
  sha256: string
  selection: ImportChoice
  books: ImportBookResult[]
  totals?: ImportCounts
  currentBook?: string
  stage?: 'verify' | 'write'
  needsPreview?: boolean
  needsUpload?: boolean
}

export function importRunPath(packageId: string) {
  return `/dashboard/wordbooks/import/${packageId}/run`
}
