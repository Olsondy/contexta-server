import { and, asc, count, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  contentThemes,
  learningPurposes,
  releaseRevocations,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import type { ReleaseContentSnapshot } from '@/modules/content/release/contracts'
import { parseStoredReleaseItemSnapshot } from '@/modules/content/release/snapshot-validation'
import {
  type WordbookCoverPresetKey,
  wordbookCoverPresetKeySchema,
} from '@/modules/content/wordbook-cover-presets'

export type ClientReleaseWordbookSource = {
  wordbookId: string
  code: string
  purposeCode: string
  purposeName: string
  themeName: string
  titleZh: string
  titleEn: string
  description: string | null
  coverPresetKey: WordbookCoverPresetKey
  accessTier: 'free' | 'paid'
  availability: 'available' | 'revoked'
  releaseId: string
  totalWordCount: number
}

export type ClientReleaseItemSource = {
  wordbookId: string
  releaseId: string
  releaseItemId: string
  wordId: string
  position: number
  accessTier: 'free' | 'paid'
  snapshotSchemaVersion: ReleaseContentSnapshot['schemaVersion']
  snapshotHash: string
  snapshot: ReleaseContentSnapshot
}

export type ClientReleaseCursor = { releaseId: string; position: number }

export interface ClientReleaseReader {
  listAvailableWordbooks(): Promise<ClientReleaseWordbookSource[]>
  getWordbook(wordbookId: string): Promise<ClientReleaseWordbookSource | null>
  listActiveReleaseItems(input: {
    wordbookId: string
    cursor?: ClientReleaseCursor
    limit?: number
  }): Promise<
    | {
        status: 'available'
        wordbookId: string
        releaseId: string
        totalWordCount: number
        items: ClientReleaseItemSource[]
        nextCursor: ClientReleaseCursor | null
      }
    | { status: 'releaseChanged'; currentReleaseId: string }
    | { status: 'revoked' }
    | { status: 'unavailable' }
  >
  getReleaseItem(
    releaseItemId: string,
  ): Promise<
    | { status: 'available'; item: ClientReleaseItemSource }
    | { status: 'releaseChanged'; currentReleaseId: string | null }
    | { status: 'revoked' }
    | { status: 'unavailable' }
  >
}

type StoredWordbook = {
  wordbookId: string
  code: string
  purposeCode: string
  purposeName: string
  themeName: string
  titleZh: string
  titleEn: string | null
  description: string | null
  coverPresetKey: string | null
  accessTier: 'free' | 'paid'
  releaseId: string
  totalWordCount: number
}

function readableWordbook(
  row: StoredWordbook,
  availability: ClientReleaseWordbookSource['availability'],
): ClientReleaseWordbookSource {
  const coverPresetKey = wordbookCoverPresetKeySchema.safeParse(row.coverPresetKey)
  if (!row.titleEn?.trim() || !coverPresetKey.success) {
    throw new TypeError('Published Wordbook metadata is invalid')
  }
  return {
    wordbookId: row.wordbookId,
    code: row.code,
    purposeCode: row.purposeCode,
    purposeName: row.purposeName,
    themeName: row.themeName,
    titleZh: row.titleZh,
    titleEn: row.titleEn,
    description: row.description,
    coverPresetKey: coverPresetKey.data,
    accessTier: row.accessTier,
    availability,
    releaseId: row.releaseId,
    totalWordCount: row.totalWordCount,
  }
}

function readableReleaseItem(row: {
  wordbookId: string
  releaseId: string
  releaseItemId: string
  wordId: string
  revisionId: string
  position: number
  accessTier: 'free' | 'paid'
  snapshotSchemaVersion: string | null
  snapshotHash: string | null
  snapshot: unknown
}): ClientReleaseItemSource {
  const snapshot = parseStoredReleaseItemSnapshot(row)
  if (!row.snapshotHash) throw new TypeError('Release Item snapshot hash is missing')
  return {
    wordbookId: row.wordbookId,
    releaseId: row.releaseId,
    releaseItemId: row.releaseItemId,
    wordId: row.wordId,
    position: row.position,
    accessTier: row.accessTier,
    snapshotSchemaVersion: snapshot.schemaVersion,
    snapshotHash: row.snapshotHash,
    snapshot,
  }
}

export function createClientReleaseReader(
  environment = getServerEnvironment().APP_ENV,
): ClientReleaseReader {
  async function activeWordbook(
    wordbookId?: string,
    handle: DbHandle = db,
  ): Promise<StoredWordbook | null> {
    const [row] = await handle
      .select({
        wordbookId: wordbooks.id,
        code: wordbooks.code,
        purposeCode: learningPurposes.code,
        purposeName: learningPurposes.name,
        themeName: contentThemes.name,
        titleZh: wordbooks.name,
        titleEn: wordbooks.titleEn,
        description: wordbooks.description,
        coverPresetKey: wordbooks.coverPresetKey,
        accessTier: wordbooks.accessTier,
        releaseId: wordbookReleases.id,
        totalWordCount: count(wordbookReleaseItems.id),
      })
      .from(wordbookReleases)
      .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
      .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
      .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
      .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
      .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
      .where(
        and(
          eq(wordbookReleases.environment, environment),
          eq(wordbookReleases.status, 'active'),
          isNull(wordbooks.archivedAt),
          isNull(releaseRevocations.id),
          wordbookId ? eq(wordbooks.id, wordbookId) : undefined,
        ),
      )
      .groupBy(
        wordbooks.id,
        wordbooks.code,
        learningPurposes.code,
        learningPurposes.name,
        contentThemes.name,
        wordbooks.name,
        wordbooks.titleEn,
        wordbooks.coverPresetKey,
        wordbooks.accessTier,
        wordbookReleases.id,
      )
      .limit(1)
    return row ?? null
  }

  async function latestRevokedWordbook(wordbookId: string): Promise<StoredWordbook | null> {
    const [row] = await db
      .select({
        wordbookId: wordbooks.id,
        code: wordbooks.code,
        purposeCode: learningPurposes.code,
        purposeName: learningPurposes.name,
        themeName: contentThemes.name,
        titleZh: wordbooks.name,
        titleEn: wordbooks.titleEn,
        description: wordbooks.description,
        coverPresetKey: wordbooks.coverPresetKey,
        accessTier: wordbooks.accessTier,
        releaseId: wordbookReleases.id,
        totalWordCount: count(wordbookReleaseItems.id),
      })
      .from(wordbookReleases)
      .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
      .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
      .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
      .innerJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
      .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
      .where(
        and(
          eq(wordbookReleases.environment, environment),
          eq(wordbookReleases.wordbookId, wordbookId),
        ),
      )
      .groupBy(
        wordbooks.id,
        wordbooks.code,
        learningPurposes.code,
        learningPurposes.name,
        contentThemes.name,
        wordbooks.name,
        wordbooks.titleEn,
        wordbooks.coverPresetKey,
        wordbooks.accessTier,
        wordbookReleases.id,
        releaseRevocations.revokedAt,
      )
      .orderBy(desc(releaseRevocations.revokedAt), desc(wordbookReleases.id))
      .limit(1)
    return row ?? null
  }

  return {
    async listAvailableWordbooks() {
      const rows = await db
        .select({
          wordbookId: wordbooks.id,
          code: wordbooks.code,
          purposeCode: learningPurposes.code,
          purposeName: learningPurposes.name,
          themeName: contentThemes.name,
          titleZh: wordbooks.name,
          titleEn: wordbooks.titleEn,
          description: wordbooks.description,
          coverPresetKey: wordbooks.coverPresetKey,
          accessTier: wordbooks.accessTier,
          releaseId: wordbookReleases.id,
          totalWordCount: count(wordbookReleaseItems.id),
        })
        .from(wordbookReleases)
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .innerJoin(learningPurposes, eq(learningPurposes.id, wordbooks.purposeId))
        .innerJoin(contentThemes, eq(contentThemes.id, wordbooks.themeId))
        .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, environment),
            eq(wordbookReleases.status, 'active'),
            isNull(wordbooks.archivedAt),
            isNull(releaseRevocations.id),
          ),
        )
        .groupBy(
          wordbooks.id,
          wordbooks.code,
          learningPurposes.code,
          learningPurposes.name,
          contentThemes.name,
          wordbooks.name,
          wordbooks.titleEn,
          wordbooks.coverPresetKey,
          wordbooks.accessTier,
          wordbookReleases.id,
        )
        .orderBy(asc(wordbooks.name), asc(wordbooks.id))
      return rows.map((row) => readableWordbook(row, 'available'))
    },

    async getWordbook(wordbookId) {
      const active = await activeWordbook(wordbookId)
      if (active) return readableWordbook(active, 'available')
      const revoked = await latestRevokedWordbook(wordbookId)
      return revoked ? readableWordbook(revoked, 'revoked') : null
    },

    async listActiveReleaseItems(input) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtextextended(${`wordbook-release:${environment}:${input.wordbookId}`}, 0))`,
        )
        const active = await activeWordbook(input.wordbookId, tx)
        if (!active) {
          return (await latestRevokedWordbook(input.wordbookId))
            ? { status: 'revoked' as const }
            : { status: 'unavailable' as const }
        }
        if (input.cursor && input.cursor.releaseId !== active.releaseId) {
          return { status: 'releaseChanged' as const, currentReleaseId: active.releaseId }
        }
        const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 50)))
        const rows = await tx
          .select({
            wordbookId: wordbookReleases.wordbookId,
            releaseId: wordbookReleaseItems.releaseId,
            releaseItemId: wordbookReleaseItems.id,
            wordId: wordbookReleaseItems.wordId,
            revisionId: wordbookReleaseItems.wordRevisionId,
            position: wordbookReleaseItems.position,
            snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
            snapshotHash: wordbookReleaseItems.snapshotHash,
            snapshot: wordbookReleaseItems.contentSnapshot,
          })
          .from(wordbookReleaseItems)
          .innerJoin(wordbookReleases, eq(wordbookReleases.id, wordbookReleaseItems.releaseId))
          .where(
            and(
              eq(wordbookReleaseItems.releaseId, active.releaseId),
              input.cursor ? gt(wordbookReleaseItems.position, input.cursor.position) : undefined,
            ),
          )
          .orderBy(asc(wordbookReleaseItems.position))
          .limit(limit + 1)
        const hasMore = rows.length > limit
        const pageRows = hasMore ? rows.slice(0, limit) : rows
        const items = pageRows.map((row) =>
          readableReleaseItem({ ...row, accessTier: active.accessTier }),
        )
        const last = items.at(-1)
        return {
          status: 'available' as const,
          wordbookId: input.wordbookId,
          releaseId: active.releaseId,
          totalWordCount: active.totalWordCount,
          items,
          nextCursor:
            hasMore && last ? { releaseId: active.releaseId, position: last.position } : null,
        }
      })
    },

    async getReleaseItem(releaseItemId) {
      const [row] = await db
        .select({
          wordbookId: wordbookReleases.wordbookId,
          releaseId: wordbookReleaseItems.releaseId,
          releaseItemId: wordbookReleaseItems.id,
          wordId: wordbookReleaseItems.wordId,
          revisionId: wordbookReleaseItems.wordRevisionId,
          position: wordbookReleaseItems.position,
          snapshotSchemaVersion: wordbookReleaseItems.snapshotSchemaVersion,
          snapshotHash: wordbookReleaseItems.snapshotHash,
          snapshot: wordbookReleaseItems.contentSnapshot,
          releaseStatus: wordbookReleases.status,
          discardedAt: wordbookReleases.discardedAt,
          revokedId: releaseRevocations.id,
          wordbookArchivedAt: wordbooks.archivedAt,
          accessTier: wordbooks.accessTier,
        })
        .from(wordbookReleaseItems)
        .innerJoin(wordbookReleases, eq(wordbookReleases.id, wordbookReleaseItems.releaseId))
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleaseItems.id, releaseItemId),
            eq(wordbookReleases.environment, environment),
          ),
        )
        .limit(1)
      if (!row || row.discardedAt || row.wordbookArchivedAt) return { status: 'unavailable' }
      if (row.revokedId) return { status: 'revoked' }
      if (row.releaseStatus !== 'active') {
        const active = await activeWordbook(row.wordbookId)
        return { status: 'releaseChanged', currentReleaseId: active?.releaseId ?? null }
      }
      return { status: 'available', item: readableReleaseItem(row) }
    },
  }
}
