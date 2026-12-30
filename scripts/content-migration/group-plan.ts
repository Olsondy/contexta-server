import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type {
  ContentMigrationImportReport,
  PreviewAudio,
} from '@/modules/content-transfer/import-contracts'

export type MigrationRevisionPlan = {
  id: string
  outcome: keyof ContentMigrationImportReport['revisions']
  targetId?: string
  targetNumber?: number
  targetHash?: string | null
}

export type MigrationAudioPlan = PreviewAudio & {
  wordId: string
  revisionId?: string
  previousHash?: string
  incomingHash?: string
}

export type MigrationGroupPlan = {
  wordbookCode: string | null
  report: ContentMigrationImportReport
  revisions: MigrationRevisionPlan[]
  audio: MigrationAudioPlan[]
  digest: string
}

export function migrationGroupDigest(plan: Omit<MigrationGroupPlan, 'digest'>, facts: string[]) {
  const { report, revisions, audio, wordbookCode } = plan
  return stableGenerationHash({
    wordbookCode,
    manifestSha256: report.manifestSha256,
    facts: [...facts].sort(),
    revisions: revisions
      .map(({ targetId: _targetId, ...revision }) => revision)
      .sort((a, b) => a.id.localeCompare(b.id)),
    audio: audio
      .map(({ previousAssetId: _assetId, ...clip }) => clip)
      .sort((a, b) => a.id.localeCompare(b.id)),
    words: report.words,
    wordbooks: report.wordbooks,
    memberships: report.wordbookWords,
    review: report.review,
    queuedAudio: report.queuedAudio,
    conflicts: [...report.conflicts].sort(),
  })
}
