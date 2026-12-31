import { z } from 'zod'
import { maxTransferParts, transferPartBytes } from '@/modules/object-storage/transfer-limits'

export { transferPartBytes }

export const importHistoryPath = '/dashboard/wordbooks/import'
export const transferRetentionMs = 7 * 86_400_000
export { maxTransferParts }

export const newUploadSchema = z.object({
  filename: z
    .string()
    .trim()
    .min(6)
    .max(255)
    .regex(/^[^/\\\p{Cc}]+\.ctxa$/iu),
  size: z
    .number()
    .int()
    .positive()
    .max(transferPartBytes * maxTransferParts),
  fingerprint: z.hash('sha256'),
})
export type NewUpload = z.infer<typeof newUploadSchema>

export type PreviewAudio = {
  id: string
  slot: string
  disposition: 'filled' | 'replaced' | 'unchanged' | 'sourceChanged'
  previousAssetId?: string
}

export type PreviewSection = { id: string; title: string; lines: string[] }
export type PreviewWord = {
  id: string
  lemma: string
  outcome: 'inserted' | 'updated' | 'matched' | 'skippedChanged' | null
  source: PreviewSection[]
  previous: PreviewSection[] | null
  audio: PreviewAudio[]
  issues: string[]
  missingAudio: boolean
}

export type PreviewBook = {
  code: string
  name: string
  digest: string
  targetDigest?: string
  /** The target digest without words and pronunciations shared with other wordbooks. */
  ownDigest?: string
  words: PreviewWord[]
}

export type PreviewClip = { offset: number; size: number; mimeType: 'audio/mpeg' | 'audio/wav' }

export const uploadStatusLabels = {
  uploading: '待续传',
  received: '待检查',
  checking: '检查中',
  ready: '待导入',
  failed: '检查未通过',
  interrupted: '已中断',
  expired: '已过期',
  importing: '导入中',
  imported: '已完成',
  partial: '待继续导入',
} as const
export type UploadStatus = keyof typeof uploadStatusLabels

export type EntityCounts = { inserted: number; matched: number }
export type RevisionCounts = {
  inserted: number
  updated: number
  matched: number
  skippedChanged: number
}
export type AudioCounts = {
  bound: number
  filled: number
  replaced: number
  unchanged: number
  sourceChanged: number
  assetsReused: number
  objectsWritten: number
}

export type ContentMigrationImportReport = {
  dryRun: boolean
  audioOnly: boolean
  sourceEnvironment: string
  manifestSha256: string
  learningPurposes: EntityCounts
  words: EntityCounts
  wordbooks: EntityCounts
  wordbookWords: EntityCounts
  /**
   * fast-forward: content goes on top only of a target revision the source line already went
   * through. legacy: the package carries no line history, so any differing content goes on top.
   */
  matching: 'fast-forward' | 'legacy'
  revisions: RevisionCounts
  /** Revision outcomes per package wordbook of the line; null holds lines outside any book. */
  wordbookRevisions: Array<{ wordbookCode: string | null } & RevisionCounts>
  /** Lines the target changed itself: skipped, or put on top because the word was forced. */
  changedInTarget: Array<{
    lemma: string
    targetRevisionNumber: number
    sourceRevisionNumber: number
    action: 'skipped' | 'forced'
  }>
  /** Every inserted revision enters review; those failing the submission checks stay drafts. */
  review: { inReview: number; keptDraft: string[] }
  audio: AudioCounts
  wordbookAudio: Array<{ wordbookCode: string | null } & AudioCounts>
  /** Queued audio work for the slots this import updated. */
  queuedAudio: { cancelledItems: number; closedJobs: number; leftRunning: number }
  ttsImportJobId: string | null
  ttsImportJobIds: string[]
  conflicts: string[]
}
