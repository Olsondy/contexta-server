import { z } from 'zod'
import { isCalendarDate } from '@/lib/business-calendar'
import {
  type TtsContentSlotKey,
  ttsContentSlotKeySchema,
} from '@/modules/content/generation/tts-capabilities'
import { TTS_IMPORT_MAX_ITEMS } from './import-policy'

export const AUDIO_PACKAGE_DIRECT_LIMIT = 500
/** Below the import limit, so audio from a slower voice still fits. */
export const AUDIO_PACKAGE_MAX_ESTIMATED_BYTES = 1_000_000_000

const uniqueIds = z.array(z.uuid()).refine((values) => new Set(values).size === values.length)
const date = z.string().refine(isCalendarDate)

export const audioPackageScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('word_filter'),
    query: z.string().optional(),
    purposeId: z.uuid().optional(),
    themeId: z.uuid().optional(),
    archived: z.enum(['active', 'archived', 'all']),
    contentStatus: z.enum(['draft', 'in_review', 'approved', 'none']).optional(),
    qualityGrade: z.enum(['low', 'A', 'B', 'C', 'D', 'F', 'unrated']).optional(),
    openReports: z.boolean().optional(),
    createdFrom: date.optional(),
    createdTo: date.optional(),
  }),
  z.strictObject({
    kind: z.literal('selection'),
    wordIds: uniqueIds,
    revisionIds: uniqueIds,
  }),
])

export const audioPackageRequestSchema = z.strictObject({
  scope: audioPackageScopeSchema,
  kinds: z
    .array(ttsContentSlotKeySchema)
    .min(1)
    .max(4)
    .refine((kinds) => new Set(kinds).size === kinds.length),
})

export const audioPackageScopeSnapshotSchema = z.strictObject({
  mode: z.literal('audio_package'),
  ...audioPackageRequestSchema.shape,
})

export type AudioPackageScope = z.infer<typeof audioPackageScopeSchema>
export type AudioPackageScopeSnapshot = z.infer<typeof audioPackageScopeSnapshotSchema>
export type AudioPackageRequest = z.infer<typeof audioPackageRequestSchema>
export type AudioPackageOverview = {
  words: number
  archivedOnly: boolean
  britishDefault: boolean
  counts: Record<TtsContentSlotKey, number>
}

export const audioPackageKinds = [
  { key: 'word.pronunciation.us', label: '美音发音' },
  { key: 'word.pronunciation.uk', label: '英音发音' },
  { key: 'card.reading', label: '词卡阅读' },
  { key: 'question.context', label: '题目语境' },
] as const satisfies ReadonlyArray<{ key: TtsContentSlotKey; label: string }>

/** Keep positions of a revision together while packing both the item and estimated audio limits. */
export function splitAudioPackageRows<T extends { wordRevisionId: string; sourceText: string }>(
  rows: readonly T[],
): T[][] {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const version = groups.get(row.wordRevisionId) ?? []
    version.push(row)
    groups.set(row.wordRevisionId, version)
  }
  const result: T[][] = []
  let part: T[] = []
  let size = 0
  // Measured 3,016 readings at 128 kbps and about 16 characters/s (991 bytes/character).
  // Allow headroom for slower delivery.
  const estimate = (row: T) => Math.max(12_000, 1_200 * row.sourceText.length)
  for (const group of groups.values()) {
    const bytes = group.reduce((sum, row) => sum + estimate(row), 0)
    if (group.length > TTS_IMPORT_MAX_ITEMS || bytes > AUDIO_PACKAGE_MAX_ESTIMATED_BYTES) {
      for (const row of group) add([row], estimate(row))
    } else add(group, bytes)
  }
  if (part.length) result.push(part)
  return result

  function add(group: T[], bytes: number) {
    if (
      part.length + group.length > TTS_IMPORT_MAX_ITEMS ||
      size + bytes > AUDIO_PACKAGE_MAX_ESTIMATED_BYTES
    ) {
      result.push(part)
      part = []
      size = 0
    }
    part.push(...group)
    size += bytes
  }
}
