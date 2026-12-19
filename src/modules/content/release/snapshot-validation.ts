import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  type ReleaseContentSnapshot,
  releaseContentSnapshotSchema,
} from '@/modules/content/release/contracts'

export type StoredReleaseItemSnapshot = {
  wordId: string
  revisionId: string
  snapshotSchemaVersion: string | null
  snapshotHash: string | null
  snapshot: unknown
}

export function parseStoredReleaseItemSnapshot(
  row: StoredReleaseItemSnapshot,
): ReleaseContentSnapshot {
  const snapshot = releaseContentSnapshotSchema.safeParse(row.snapshot)
  if (
    !snapshot.success ||
    row.snapshotSchemaVersion !== snapshot.data.schemaVersion ||
    snapshot.data.word.wordId !== row.wordId ||
    snapshot.data.revision.revisionId !== row.revisionId ||
    stableGenerationHash(snapshot.data) !== row.snapshotHash
  ) {
    throw new TypeError('Release Item snapshot is invalid')
  }
  return snapshot.data
}
