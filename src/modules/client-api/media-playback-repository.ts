import { and, eq, inArray, isNotNull, isNull, or, type SQLWrapper, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  audioAssets,
  audioPlaybackRateLimits,
  learningTrainingSessions,
  releaseRevocations,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
} from '@/db/schema'
import { appendAuditLog, systemAuditActor } from '@/modules/audit/service'
import {
  audioReleaseSnapshotSchemaVersions,
  type ReleaseContentSnapshot,
  releaseSnapshotAudioAssetIds,
} from '@/modules/content/release/contracts'
import { parseStoredReleaseItemSnapshot } from '@/modules/content/release/snapshot-validation'

export type AudioPlaybackRateLimitScope = 'account' | 'client_session' | 'network'

export type AudioPlaybackAsset = {
  id: string
  storageBackend: string
  bucketRole: string
  objectKey: string
  sha256: string
  mimeType: string
  byteSize: number
  durationMs: number
}

export type AudioPlaybackAuthorization =
  | {
      status: 'authorized'
      asset: AudioPlaybackAsset
      source: 'active_release' | 'training_session'
    }
  | { status: 'revoked' }
  | { status: 'unavailable' }
  | { status: 'media_unavailable' }

export interface AudioPlaybackRepository {
  consumeRateLimits(input: {
    at: Date
    windowMs: number
    subjects: ReadonlyArray<{
      scope: AudioPlaybackRateLimitScope
      digest: string
      limit: number
    }>
  }): Promise<
    | { allowed: true }
    | { allowed: false; scope: AudioPlaybackRateLimitScope; retryAfterSeconds: number }
  >
  authorize(input: {
    accountId: string
    environment: 'local' | 'test' | 'staging' | 'production'
    audioAssetId: string
  }): Promise<AudioPlaybackAuthorization>
  recordSecurityEvent(input: {
    action: string
    reason: string
    references: Record<string, string>
  }): Promise<void>
}

function snapshotAudioCondition(column: SQLWrapper, audioAssetId: string) {
  return or(
    sql`${column} @> ${JSON.stringify({ card: { pronunciation: { britishAudioAssetId: audioAssetId } } })}::jsonb`,
    sql`${column} @> ${JSON.stringify({ card: { pronunciation: { americanAudioAssetId: audioAssetId } } })}::jsonb`,
    sql`${column} @> ${JSON.stringify({ card: { reading: { audioAssetId } } })}::jsonb`,
    sql`${column} @> ${JSON.stringify({ questions: [{ context: { audioAssetId } }] })}::jsonb`,
  )
}

function parseCandidateSnapshot(row: {
  wordId: string
  revisionId: string
  snapshotSchemaVersion: string | null
  snapshotHash: string | null
  snapshot: unknown
}): ReleaseContentSnapshot {
  return parseStoredReleaseItemSnapshot(row)
}

function candidateContainsAudioAsset(
  row: Parameters<typeof parseCandidateSnapshot>[0] | undefined,
  audioAssetId: string,
): boolean {
  if (!row) return false
  return releaseSnapshotAudioAssetIds(parseCandidateSnapshot(row)).includes(audioAssetId)
}

export function createDrizzleAudioPlaybackRepository(): AudioPlaybackRepository {
  async function loadAsset(audioAssetId: string): Promise<AudioPlaybackAsset | null> {
    const [asset] = await db
      .select({
        id: audioAssets.id,
        storageBackend: audioAssets.storageBackend,
        bucketRole: audioAssets.bucketRole,
        objectKey: audioAssets.objectKey,
        sha256: audioAssets.sha256,
        mimeType: audioAssets.mimeType,
        byteSize: audioAssets.byteSize,
        durationMs: audioAssets.durationMs,
      })
      .from(audioAssets)
      .where(eq(audioAssets.id, audioAssetId))
      .limit(1)
    return asset ?? null
  }

  return {
    async consumeRateLimits(input) {
      const windowStartedAt = new Date(
        Math.floor(input.at.getTime() / input.windowMs) * input.windowMs,
      )
      const windowStartedAtIso = windowStartedAt.toISOString()
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((windowStartedAt.getTime() + input.windowMs - input.at.getTime()) / 1_000),
      )
      return db.transaction(async (tx) => {
        let denied: AudioPlaybackRateLimitScope | null = null
        for (const subject of input.subjects) {
          const [counter] = await tx
            .insert(audioPlaybackRateLimits)
            .values({
              scope: subject.scope,
              subjectDigest: subject.digest,
              windowStartedAt,
              requestCount: 1,
              updatedAt: input.at,
            })
            .onConflictDoUpdate({
              target: [audioPlaybackRateLimits.scope, audioPlaybackRateLimits.subjectDigest],
              set: {
                windowStartedAt,
                requestCount: sql`case when ${audioPlaybackRateLimits.windowStartedAt} = ${windowStartedAtIso}::timestamptz then ${audioPlaybackRateLimits.requestCount} + 1 else 1 end`,
                updatedAt: input.at,
              },
            })
            .returning({ requestCount: audioPlaybackRateLimits.requestCount })
          if (!counter) throw new TypeError('Audio playback rate counter was not returned')
          if (counter.requestCount > subject.limit && denied === null) denied = subject.scope
        }
        return denied
          ? { allowed: false as const, scope: denied, retryAfterSeconds }
          : { allowed: true as const }
      })
    },

    async authorize(input) {
      const [activeReleaseCandidate] = await db
        .select({
          wordId: wordbookReleaseItems.wordId,
          revisionId: wordbookReleaseItems.wordRevisionId,
          snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
          snapshotHash: wordbookReleaseItems.snapshotHash,
          snapshot: wordbookReleaseItems.contentSnapshot,
        })
        .from(wordbookReleaseItems)
        .innerJoin(wordbookReleases, eq(wordbookReleases.id, wordbookReleaseItems.releaseId))
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, input.environment),
            eq(wordbookReleases.status, 'active'),
            isNull(wordbooks.archivedAt),
            isNull(releaseRevocations.id),
            inArray(wordbookReleaseItems.snapshotSchemaVersion, [
              ...audioReleaseSnapshotSchemaVersions,
            ]),
            snapshotAudioCondition(wordbookReleaseItems.contentSnapshot, input.audioAssetId),
          ),
        )
        .limit(1)
      let source: 'active_release' | 'training_session' | null = candidateContainsAudioAsset(
        activeReleaseCandidate,
        input.audioAssetId,
      )
        ? 'active_release'
        : null

      if (!source) {
        const [sessionCandidate] = await db
          .select({
            wordId: learningTrainingSessions.wordId,
            revisionId: learningTrainingSessions.wordRevisionId,
            snapshotSchemaVersion: learningTrainingSessions.snapshotSchemaVersion,
            snapshotHash: learningTrainingSessions.snapshotHash,
            snapshot: learningTrainingSessions.contentSnapshot,
          })
          .from(learningTrainingSessions)
          .innerJoin(wordbooks, eq(wordbooks.id, learningTrainingSessions.wordbookId))
          .leftJoin(
            releaseRevocations,
            eq(releaseRevocations.releaseId, learningTrainingSessions.releaseId),
          )
          .where(
            and(
              eq(learningTrainingSessions.accountId, input.accountId),
              eq(learningTrainingSessions.environment, input.environment),
              eq(learningTrainingSessions.status, 'in_progress'),
              isNull(wordbooks.archivedAt),
              isNull(releaseRevocations.id),
              inArray(learningTrainingSessions.snapshotSchemaVersion, [
                ...audioReleaseSnapshotSchemaVersions,
              ]),
              snapshotAudioCondition(learningTrainingSessions.contentSnapshot, input.audioAssetId),
            ),
          )
          .limit(1)
        if (candidateContainsAudioAsset(sessionCandidate, input.audioAssetId)) {
          source = 'training_session'
        }
      }

      if (!source) {
        const [revokedSession] = await db
          .select({ id: learningTrainingSessions.id })
          .from(learningTrainingSessions)
          .leftJoin(
            releaseRevocations,
            eq(releaseRevocations.releaseId, learningTrainingSessions.releaseId),
          )
          .where(
            and(
              eq(learningTrainingSessions.accountId, input.accountId),
              eq(learningTrainingSessions.environment, input.environment),
              inArray(learningTrainingSessions.snapshotSchemaVersion, [
                ...audioReleaseSnapshotSchemaVersions,
              ]),
              snapshotAudioCondition(learningTrainingSessions.contentSnapshot, input.audioAssetId),
              or(eq(learningTrainingSessions.status, 'revoked'), isNotNull(releaseRevocations.id)),
            ),
          )
          .limit(1)
        if (revokedSession) return { status: 'revoked' }
        return { status: 'unavailable' }
      }

      const asset = await loadAsset(input.audioAssetId)
      return asset ? { status: 'authorized', asset, source } : { status: 'media_unavailable' }
    },

    async recordSecurityEvent(input) {
      await appendAuditLog(systemAuditActor, {
        action: input.action,
        targetType: 'client_audio_playback',
        metadata: { reason: input.reason, ...input.references },
      })
    },
  }
}
