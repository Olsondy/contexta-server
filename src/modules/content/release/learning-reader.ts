import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  releaseRevocations,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
  wordbookWords,
  words,
} from '@/db/schema'
import type { ReleaseContentSnapshot } from '@/modules/content/release/contracts'
import { parseStoredReleaseItemSnapshot } from '@/modules/content/release/snapshot-validation'

export type AvailableLearningReleaseItem = {
  environment: 'local' | 'test' | 'staging' | 'production'
  wordbookId: string
  wordId: string
  releaseId: string
  releaseItemId: string
  revisionId: string
  snapshotSchemaVersion: ReleaseContentSnapshot['schemaVersion']
  snapshotHash: string
  snapshot: ReleaseContentSnapshot
}

export type RevokedReleaseReadOnlyWord = {
  wordId: string
  releaseItemId: string
  position: number
  lemma: string
  pronunciation: {
    general: string
    british: string | null
    american: string | null
  }
  senses: Array<{
    senseId: string
    position: number
    partOfSpeech: string
    definitionZh: string
  }>
}

export interface LearningReleaseReader {
  resolveItem(input: { wordbookId: string; releaseId: string; releaseItemId: string }): Promise<
    | { status: 'available'; item: AvailableLearningReleaseItem }
    | {
        status: 'releaseChanged'
        item: AvailableLearningReleaseItem
        currentRevisionId: string | null
      }
    | { status: 'revoked' }
    | { status: 'unavailable' }
  >
  listActiveContextsForWord(
    wordId: string,
  ): Promise<
    Array<{ wordbookId: string; wordbookName: string; releaseId: string; releaseItemId: string }>
  >
  getWordbookState(wordbookId: string): Promise<{
    wordbookId: string
    name: string
    availability: 'available' | 'revoked' | 'unavailable'
    totalWordCount: number
    activeWordIds: string[]
  } | null>
  getRevokedWordbookReadOnlyWords(wordbookId: string): Promise<RevokedReleaseReadOnlyWord[]>
}

export function createLearningReleaseReader(
  environment = getServerEnvironment().APP_ENV,
): LearningReleaseReader {
  return {
    async resolveItem(input) {
      const [row] = await db
        .select({
          releaseId: wordbookReleases.id,
          releaseItemId: wordbookReleaseItems.id,
          wordbookId: wordbookReleases.wordbookId,
          wordId: wordbookReleaseItems.wordId,
          revisionId: wordbookReleaseItems.wordRevisionId,
          snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
          snapshotHash: wordbookReleaseItems.snapshotHash,
          snapshot: wordbookReleaseItems.contentSnapshot,
          releaseStatus: wordbookReleases.status,
          revokedId: releaseRevocations.id,
          wordbookArchivedAt: wordbooks.archivedAt,
          wordArchivedAt: words.archivedAt,
          membershipArchivedAt: wordbookWords.archivedAt,
        })
        .from(wordbookReleases)
        .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .innerJoin(words, eq(words.id, wordbookReleaseItems.wordId))
        .innerJoin(
          wordbookWords,
          and(
            eq(wordbookWords.wordbookId, wordbookReleases.wordbookId),
            eq(wordbookWords.wordId, wordbookReleaseItems.wordId),
          ),
        )
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.wordbookId, input.wordbookId),
            eq(wordbookReleases.id, input.releaseId),
            eq(wordbookReleaseItems.id, input.releaseItemId),
          ),
        )
        .limit(1)
      if (!row) return { status: 'unavailable' }
      if (row.revokedId) return { status: 'revoked' }
      if (
        row.wordbookArchivedAt ||
        row.wordArchivedAt ||
        row.membershipArchivedAt ||
        !row.snapshot ||
        !row.snapshotHash
      ) {
        return { status: 'unavailable' }
      }
      const snapshot = parseStoredReleaseItemSnapshot(row)
      const item: AvailableLearningReleaseItem = {
        environment,
        releaseId: row.releaseId,
        releaseItemId: row.releaseItemId,
        wordbookId: row.wordbookId,
        wordId: row.wordId,
        revisionId: row.revisionId,
        snapshotSchemaVersion: snapshot.schemaVersion,
        snapshotHash: row.snapshotHash,
        snapshot,
      }
      if (row.releaseStatus === 'active') return { status: 'available', item }
      const [current] = await db
        .select({ revisionId: wordbookReleaseItems.wordRevisionId })
        .from(wordbookReleases)
        .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.wordbookId, input.wordbookId),
            eq(wordbookReleases.status, 'active'),
            eq(wordbookReleaseItems.wordId, row.wordId),
            isNull(releaseRevocations.id),
          ),
        )
        .limit(1)
      return { status: 'releaseChanged', item, currentRevisionId: current?.revisionId ?? null }
    },

    async listActiveContextsForWord(wordId) {
      return db
        .select({
          wordbookId: wordbooks.id,
          wordbookName: wordbooks.name,
          releaseId: wordbookReleases.id,
          releaseItemId: wordbookReleaseItems.id,
        })
        .from(wordbookReleases)
        .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.status, 'active'),
            eq(wordbookReleaseItems.wordId, wordId),
            isNull(wordbooks.archivedAt),
            isNull(releaseRevocations.id),
          ),
        )
        .orderBy(asc(wordbooks.name))
    },

    async getWordbookState(wordbookId) {
      const [wordbook] = await db
        .select({ id: wordbooks.id, name: wordbooks.name, archivedAt: wordbooks.archivedAt })
        .from(wordbooks)
        .where(eq(wordbooks.id, wordbookId))
        .limit(1)
      if (!wordbook) return null
      const [active] = await db
        .select({ id: wordbookReleases.id })
        .from(wordbookReleases)
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.wordbookId, wordbookId),
            eq(wordbookReleases.status, 'active'),
            isNull(releaseRevocations.id),
          ),
        )
        .limit(1)
      if (active && !wordbook.archivedAt) {
        const items = await db
          .select({ wordId: wordbookReleaseItems.wordId })
          .from(wordbookReleaseItems)
          .where(eq(wordbookReleaseItems.releaseId, active.id))
        return {
          wordbookId,
          name: wordbook.name,
          availability: 'available' as const,
          totalWordCount: items.length,
          activeWordIds: items.map((item) => item.wordId),
        }
      }
      const [revoked] = await db
        .select({ id: releaseRevocations.id })
        .from(wordbookReleases)
        .innerJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.wordbookId, wordbookId),
          ),
        )
        .limit(1)
      return {
        wordbookId,
        name: wordbook.name,
        availability: revoked ? ('revoked' as const) : ('unavailable' as const),
        totalWordCount: 0,
        activeWordIds: [],
      }
    },

    async getRevokedWordbookReadOnlyWords(wordbookId) {
      const [revoked] = await db
        .select({ releaseId: wordbookReleases.id })
        .from(wordbookReleases)
        .innerJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.wordbookId, wordbookId),
          ),
        )
        .orderBy(desc(releaseRevocations.revokedAt), desc(releaseRevocations.id))
        .limit(1)
      if (!revoked) return []

      const items = await db
        .select({
          wordId: wordbookReleaseItems.wordId,
          releaseItemId: wordbookReleaseItems.id,
          revisionId: wordbookReleaseItems.wordRevisionId,
          position: wordbookReleaseItems.position,
          snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
          snapshotHash: wordbookReleaseItems.snapshotHash,
          snapshot: wordbookReleaseItems.contentSnapshot,
        })
        .from(wordbookReleaseItems)
        .where(eq(wordbookReleaseItems.releaseId, revoked.releaseId))
        .orderBy(asc(wordbookReleaseItems.position))

      return items.map((item) => {
        const snapshot = parseStoredReleaseItemSnapshot(item)
        return {
          wordId: item.wordId,
          releaseItemId: item.releaseItemId,
          position: item.position,
          lemma: snapshot.word.lemma,
          pronunciation: {
            general: snapshot.card.pronunciation.general,
            british: snapshot.card.pronunciation.british,
            american: snapshot.card.pronunciation.american,
          },
          senses: snapshot.card.senses.map((sense) => ({
            senseId: sense.senseId,
            position: sense.position,
            partOfSpeech: sense.partOfSpeech,
            definitionZh: sense.definitionZh,
          })),
        }
      })
    },
  }
}
