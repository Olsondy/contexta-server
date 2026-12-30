import { mkdir } from 'node:fs/promises'
import { and, asc, desc, eq, exists, inArray, isNull, sql } from 'drizzle-orm'
import {
  audioAssets,
  auditLogs,
  contentThemeScopeRevisions,
  contentThemes,
  learningPurposes,
  questionOptions,
  questionRevisions,
  revisionAudioBindings,
  revisionContentModules,
  wordbooks,
  wordbookWords,
  wordExamples,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
  words,
} from '@/db/schema'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  loadCurrentPronunciations,
  pronunciationReading,
  pronunciationSlot,
} from '@/modules/content/tts/word-pronunciation'
import { ObjectStorageError, type ObjectStorageProvider } from '@/modules/object-storage/provider'
import type { MigrationDatabase, MigrationHandle } from './database'
import { prepareExportMp3, runAudioExportTasks } from './export-audio'
import { ContentMigrationError } from './failure'
import type { RevisionLineage } from './fast-forward'
import {
  CONTENT_MIGRATION_SCHEMA_VERSION,
  type ContentMigrationPronunciationEntry,
  contentMigrationManifestSchema,
  writeContentMigrationManifest,
  writeContentMigrationObject,
} from './package'
import type { AudioSlotKey } from './request'

export type RevisionStatus = (typeof wordRevisions.$inferSelect)['status']
export const REVISION_STATUSES: readonly RevisionStatus[] = ['draft', 'in_review', 'approved']
export const DEFAULT_EXPORT_STATUSES: readonly RevisionStatus[] = ['in_review', 'approved']

export type ContentMigrationExportInput = {
  database: MigrationDatabase
  outputDirectory: string
  sourceEnvironment: string
  storage: ObjectStorageProvider
  /** Active members and exact purpose/theme lines of these wordbooks. */
  wordbookCodes?: string[]
  /** With wordbooks, filters their members; otherwise exports all lines of these words. */
  lemmas?: string[]
  /** The latest revision in one of these statuses is exported per content scope. */
  statuses?: readonly RevisionStatus[]
  /** Export text only; the package then binds no audio anywhere. */
  skipAudio?: boolean
  /** Leave out audio slots whose object file is missing instead of failing. */
  skipMissingAudio?: boolean
  /** Convert WAV and higher-bitrate MP3 in the package to 48 kbps MP3. */
  audioFormat?: 'original' | 'mp3'
  /** Compiled entrypoints pass their audio worker artifact URL. */
  audioWorkerUrl?: URL
  /** Export only audio of these slot keys; text content is unaffected. Omitted means all slots. */
  audioSlots?: readonly AudioSlotKey[]
}

export type ContentMigrationExportSummary = {
  words: number
  wordbooks: number
  wordbookWords: number
  revisions: number
  audioObjects: number
  missingAudio: string[]
  audioConversion: { transcoded: number; copied: number; bytesBefore: number; bytesAfter: number }
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)]
}

async function selectScopedWordIds(
  db: MigrationHandle,
  input: ContentMigrationExportInput,
): Promise<string[]> {
  const codes = input.wordbookCodes ?? []
  const lemmas = (input.lemmas ?? []).map((lemma) => lemma.trim().toLowerCase())
  if (codes.length === 0 && lemmas.length === 0) {
    const rows = await db.select({ id: words.id }).from(words).where(isNull(words.archivedAt))
    return rows.map((row) => row.id)
  }
  const ids = new Set<string>()
  if (codes.length > 0) {
    const books = await db
      .select({ id: wordbooks.id, code: wordbooks.code })
      .from(wordbooks)
      .where(inArray(wordbooks.code, codes))
    const missing = codes.filter((code) => !books.some((book) => book.code === code))
    if (missing.length > 0) throw new ContentMigrationError(`找不到词本：${missing.join(', ')}`)
    const members = await db
      .select({ wordId: wordbookWords.wordId })
      .from(wordbookWords)
      .innerJoin(words, eq(words.id, wordbookWords.wordId))
      .where(
        and(
          inArray(
            wordbookWords.wordbookId,
            books.map((book) => book.id),
          ),
          isNull(wordbookWords.archivedAt),
          isNull(words.archivedAt),
        ),
      )
    for (const member of members) ids.add(member.wordId)
  }
  if (lemmas.length > 0) {
    const rows = await db
      .select({ id: words.id, normalizedLemma: words.normalizedLemma })
      .from(words)
      .where(and(inArray(words.normalizedLemma, lemmas), isNull(words.archivedAt)))
    const missing = lemmas.filter((lemma) => !rows.some((row) => row.normalizedLemma === lemma))
    if (missing.length > 0) throw new ContentMigrationError(`找不到词条：${missing.join(', ')}`)
    if (codes.length > 0) {
      const selected = new Set(rows.map((row) => row.id))
      return [...ids].filter((id) => selected.has(id))
    }
    for (const row of rows) ids.add(row.id)
  }
  return [...ids]
}

/** Latest revision per (word, purpose, theme) among the exported statuses. */
async function selectRevisions(
  db: MigrationHandle,
  wordIds: string[],
  statuses: readonly RevisionStatus[],
  wordbookCodes: string[] = [],
) {
  if (wordIds.length === 0) return []
  const rows = await db
    .select()
    .from(wordRevisions)
    .where(
      and(
        inArray(wordRevisions.wordId, wordIds),
        inArray(wordRevisions.status, [...statuses]),
        // Membership and ownership must match together. A global union of selected books'
        // purposes/themes would leak another book's line for non-member words.
        wordbookCodes.length > 0
          ? exists(
              db
                .select({ one: sql`1` })
                .from(wordbookWords)
                .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
                .where(
                  and(
                    eq(wordbookWords.wordId, wordRevisions.wordId),
                    eq(wordbooks.purposeId, wordRevisions.purposeId),
                    eq(wordbooks.themeId, wordRevisions.themeId),
                    inArray(wordbooks.code, wordbookCodes),
                    isNull(wordbookWords.archivedAt),
                    isNull(wordbooks.archivedAt),
                  ),
                ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(wordRevisions.wordId), desc(wordRevisions.revisionNumber))
  const latest = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
    const key = `${row.wordId}:${row.purposeId}:${row.themeId}`
    if (!latest.has(key)) latest.set(key, row)
  }
  return [...latest.values()].sort((left, right) => left.revisionNumber - right.revisionNumber)
}

const LINEAGE_BATCH_SIZE = 1000

/**
 * Each exported revision's line history: the line's revisions up to it, and every content hash
 * they held before its current one — current hashes of earlier revisions plus the hashes that
 * in-place edits recorded in the audit log.
 */
async function selectLineages(
  db: MigrationHandle,
  revisionRows: Array<typeof wordRevisions.$inferSelect>,
): Promise<Map<string, RevisionLineage>> {
  const lineKey = (row: { wordId: string; purposeId: string; themeId: string }) =>
    `${row.wordId}:${row.purposeId}:${row.themeId}`
  const lines = new Map<
    string,
    Array<{ id: string; revisionNumber: number; contentHash: string | null }>
  >()
  for (const wordIds of chunks(unique(revisionRows.map((row) => row.wordId)))) {
    const rows = await db
      .select({
        id: wordRevisions.id,
        wordId: wordRevisions.wordId,
        purposeId: wordRevisions.purposeId,
        themeId: wordRevisions.themeId,
        revisionNumber: wordRevisions.revisionNumber,
        contentHash: wordRevisions.contentHash,
      })
      .from(wordRevisions)
      .where(inArray(wordRevisions.wordId, wordIds))
      .orderBy(asc(wordRevisions.revisionNumber))
    for (const row of rows) {
      const line = lines.get(lineKey(row)) ?? []
      line.push(row)
      lines.set(lineKey(row), line)
    }
  }
  const lineages = new Map<string, RevisionLineage>()
  const members = revisionRows.map((revision) => ({
    revision,
    earlier: (lines.get(lineKey(revision)) ?? []).filter(
      (row) => row.revisionNumber <= revision.revisionNumber,
    ),
  }))
  const editedHashes = new Map<string, string[]>()
  for (const ids of chunks(members.flatMap((member) => member.earlier.map((row) => row.id)))) {
    const edits = await db
      .select({
        revisionId: auditLogs.targetId,
        contentHash: sql<string | null>`${auditLogs.metadata}->>'contentHash'`,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.targetType, 'word_revision'),
          inArray(auditLogs.targetId, ids),
          eq(auditLogs.action, 'word_revision.content_updated'),
        ),
      )
      .orderBy(asc(auditLogs.createdAt))
    for (const edit of edits) {
      if (!edit.revisionId || !edit.contentHash) continue
      editedHashes.set(edit.revisionId, [
        ...(editedHashes.get(edit.revisionId) ?? []),
        edit.contentHash,
      ])
    }
  }
  for (const { revision, earlier } of members) {
    const hashes = earlier.flatMap((row) => [
      ...(row.id === revision.id || !row.contentHash ? [] : [row.contentHash]),
      ...(editedHashes.get(row.id) ?? []),
    ])
    lineages.set(revision.id, {
      revisionIds: earlier.map((row) => row.id),
      contentHashes: unique(hashes).filter((hash) => hash !== revision.contentHash),
    })
  }
  return lineages
}

function* chunks<T>(values: readonly T[]): Generator<T[]> {
  for (let offset = 0; offset < values.length; offset += LINEAGE_BATCH_SIZE)
    yield values.slice(offset, offset + LINEAGE_BATCH_SIZE)
}

/**
 * Reads every row inside one read-only REPEATABLE READ transaction, so a package exported
 * from a running deployed environment is a consistent snapshot.
 */
export async function exportContentMigrationPackage(
  input: ContentMigrationExportInput,
): Promise<ContentMigrationExportSummary> {
  if (input.skipAudio && input.audioSlots?.length) {
    throw new ContentMigrationError('--slot 不能与 --skip-audio 同时使用')
  }
  const writePackage = await input.database.transaction((tx) => planExport(tx, input), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  })
  return writePackage()
}

async function planExport(
  db: MigrationHandle,
  input: ContentMigrationExportInput,
): Promise<() => Promise<ContentMigrationExportSummary>> {
  const statuses = input.statuses?.length ? input.statuses : DEFAULT_EXPORT_STATUSES
  const wordIds = await selectScopedWordIds(db, input)
  const wordRows =
    wordIds.length === 0 ? [] : await db.select().from(words).where(inArray(words.id, wordIds))
  const memberRows =
    wordIds.length === 0
      ? []
      : await db
          .select({ membership: wordbookWords })
          .from(wordbookWords)
          .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
          .where(
            and(
              inArray(wordbookWords.wordId, wordIds),
              isNull(wordbookWords.archivedAt),
              isNull(wordbooks.archivedAt),
              ...(input.wordbookCodes?.length
                ? [inArray(wordbooks.code, input.wordbookCodes)]
                : []),
            ),
          )
          .orderBy(asc(wordbookWords.wordbookId), asc(wordbookWords.position))
  const memberships = memberRows.map((row) => row.membership)
  const wordbookIds = unique(memberships.map((membership) => membership.wordbookId))
  const wordbookRows =
    wordbookIds.length === 0
      ? []
      : await db.select().from(wordbooks).where(inArray(wordbooks.id, wordbookIds))
  const revisionRows = await selectRevisions(db, wordIds, statuses, input.wordbookCodes)
  const lineages = await selectLineages(db, revisionRows)
  const purposeIds = unique([
    ...wordbookRows.map((book) => book.purposeId),
    ...revisionRows.map((revision) => revision.purposeId),
  ])
  const purposeRows =
    purposeIds.length === 0
      ? []
      : await db.select().from(learningPurposes).where(inArray(learningPurposes.id, purposeIds))
  const themeIds = unique([
    ...wordbookRows.map((book) => book.themeId),
    ...revisionRows.map((revision) => revision.themeId),
  ])
  const themeRows = themeIds.length
    ? await db
        .select({
          id: contentThemes.id,
          name: contentThemes.name,
          normalizedName: contentThemes.normalizedName,
          description: contentThemes.description,
          archivedAt: contentThemes.archivedAt,
          createdByAdminUserId: contentThemes.createdByAdminUserId,
          createdAt: contentThemes.createdAt,
          updatedAt: contentThemes.updatedAt,
        })
        .from(contentThemes)
        .where(inArray(contentThemes.id, themeIds))
    : []
  const scopeIds = unique(revisionRows.map((revision) => revision.themeScopeRevisionId))
  const scopeRows = (input.wordbookCodes?.length ? scopeIds.length : themeIds.length)
    ? await db
        .select()
        .from(contentThemeScopeRevisions)
        .where(
          input.wordbookCodes?.length
            ? inArray(contentThemeScopeRevisions.id, scopeIds)
            : inArray(contentThemeScopeRevisions.themeId, themeIds),
        )
    : []
  // Rows are validated by the manifest schema after the JSON round trip below.
  type RevisionAudio = {
    binding: typeof revisionAudioBindings.$inferSelect
    asset: typeof audioAssets.$inferSelect | null
  }
  const revisions: Array<Record<string, unknown> & { audio: RevisionAudio[] }> = []
  const audioTasks: Parameters<typeof runAudioExportTasks>[0] = []
  const writtenObjects = new Map<string, { sha256: string; done: Promise<void> }>()
  let audioObjects = 0
  const audioConversion = { transcoded: 0, copied: 0, bytesBefore: 0, bytesAfter: 0 }
  const lemmaByWord = new Map(wordRows.map(({ id, lemma }) => [id, lemma]))
  async function exportAudioAsset(
    asset: typeof audioAssets.$inferSelect,
    label: string,
    encode: Parameters<typeof prepareExportMp3>[2],
    packageObjectKey?: (prepared: { mimeType: string }) => string,
  ) {
    if (asset.bucketRole !== 'media')
      throw new ContentMigrationError(`音频资产不在 media bucket：${asset.id}`)
    if (asset.storageBackend !== input.storage.adapterKey) {
      throw new ContentMigrationError(
        `音频资产 ${asset.id} 记录在 ${asset.storageBackend}，与导出读取的 ${input.storage.adapterKey} 不一致`,
      )
    }
    try {
      const object = await input.storage.getObject({
        bucketRole: 'media',
        objectKey: asset.objectKey,
        expectedSha256: asset.sha256,
      })
      const prepared =
        input.audioFormat === 'mp3'
          ? await prepareExportMp3(asset, object.bytes, encode)
          : { asset, bytes: object.bytes, transcoded: false }
      const key = packageObjectKey?.(prepared.asset) ?? prepared.asset.objectKey
      const existing = writtenObjects.get(key)
      if (existing && existing.sha256 !== prepared.asset.sha256) {
        throw new ContentMigrationError(`迁移包音频对象键冲突：${key}`)
      }
      const write = existing ?? {
        sha256: prepared.asset.sha256,
        done: writeContentMigrationObject(input.outputDirectory, key, prepared.bytes),
      }
      writtenObjects.set(key, write)
      await write.done
      audioConversion[prepared.transcoded ? 'transcoded' : 'copied'] += 1
      audioConversion.bytesBefore += object.bytes.byteLength
      audioConversion.bytesAfter += prepared.bytes.byteLength
      audioObjects += 1
      return prepared.asset
    } catch (error) {
      if (!(error instanceof ObjectStorageError) || error.category !== 'not_found') throw error
      missingAudio.push(`${label} ${asset.objectKey}`)
      return null
    }
  }

  const missingAudio: string[] = []
  const scopedReadings = new Set<string>()
  for (const revision of revisionRows) {
    const contentModules = await db
      .select()
      .from(revisionContentModules)
      .where(eq(revisionContentModules.wordRevisionId, revision.id))
    if (input.wordbookCodes?.length) {
      const pronunciation = contentModules.find(({ moduleType }) => moduleType === 'pronunciation')
      for (const accent of ['american', 'british'] as const) {
        scopedReadings.add(
          `${revision.wordId}:${accent}:${pronunciationReading(pronunciation?.payload, accent).readingKey}`,
        )
      }
    }
    const senses = await db
      .select()
      .from(wordSenses)
      .where(eq(wordSenses.wordRevisionId, revision.id))
    const examples =
      senses.length === 0
        ? []
        : await db
            .select()
            .from(wordExamples)
            .where(
              inArray(
                wordExamples.wordSenseId,
                senses.map((sense) => sense.id),
              ),
            )
    const [generatedContent] = await db
      .select()
      .from(wordRevisionGeneratedContents)
      .where(eq(wordRevisionGeneratedContents.wordRevisionId, revision.id))
    const contexts = await db
      .select()
      .from(wordRevisionContexts)
      .where(eq(wordRevisionContexts.wordRevisionId, revision.id))
    const questions = await db
      .select()
      .from(questionRevisions)
      .where(eq(questionRevisions.wordRevisionId, revision.id))
    const options =
      questions.length === 0
        ? []
        : await db
            .select()
            .from(questionOptions)
            .where(
              inArray(
                questionOptions.questionRevisionId,
                questions.map((question) => question.id),
              ),
            )
    const audioRows = input.skipAudio
      ? []
      : await db
          .select({ binding: revisionAudioBindings, asset: audioAssets })
          .from(revisionAudioBindings)
          .innerJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
          .where(
            and(
              eq(revisionAudioBindings.wordRevisionId, revision.id),
              eq(revisionAudioBindings.status, 'active'),
              inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
              isNull(audioAssets.objectDeletedAt),
              input.audioSlots?.length
                ? inArray(revisionAudioBindings.slotKey, [...input.audioSlots])
                : undefined,
            ),
          )
    const audio = audioRows.map(({ binding, asset }): RevisionAudio => {
      const row: RevisionAudio = { binding, asset: null }
      audioTasks.push(async (encode) => {
        row.asset = await exportAudioAsset(
          asset,
          `${lemmaByWord.get(revision.wordId)} ${binding.slotInstanceKey}`,
          encode,
        )
      })
      return row
    })
    revisions.push({
      revision,
      contentModules,
      senses,
      examples,
      generatedContent: generatedContent ?? null,
      contexts,
      questions,
      options,
      audio,
      lineage: lineages.get(revision.id),
    })
  }

  const pronunciations: Array<ContentMigrationPronunciationEntry | null> = []
  if (!input.skipAudio) {
    const rows = await loadCurrentPronunciations(
      wordRows.map(({ id }) => id),
      db,
    )
    for (const { binding, asset } of rows) {
      const lemma = lemmaByWord.get(binding.wordId)
      const slot = pronunciationSlot(binding.accent)
      if (
        !lemma ||
        binding.status !== 'active' ||
        asset.objectDeletedAt ||
        binding.sourceTextHash !== stableGenerationHash(lemma) ||
        (input.wordbookCodes?.length &&
          !scopedReadings.has(`${binding.wordId}:${binding.accent}:${binding.readingKey}`)) ||
        (input.audioSlots?.length && !input.audioSlots.includes(slot))
      )
        continue
      const readingHash = stableGenerationHash(binding.readingKey)
      const packageObjectKey = ({ mimeType }: { mimeType: string }) =>
        `word-pronunciations/${binding.wordId}/${binding.accent}-${readingHash}.${mimeType === 'audio/mpeg' ? 'mp3' : 'wav'}`
      const index = pronunciations.push(null) - 1
      audioTasks.push(async (encode) => {
        const prepared = await exportAudioAsset(asset, `${lemma} ${slot}`, encode, packageObjectKey)
        if (prepared)
          pronunciations[index] = {
            binding,
            packageObjectKey: packageObjectKey(prepared),
            asset: { ...prepared, mimeType: prepared.mimeType as 'audio/mpeg' | 'audio/wav' },
          }
      })
    }
  }
  // The snapshot pins the manifest facts. Audio objects are immutable and are read afterward.
  return async () => {
    await mkdir(input.outputDirectory, { recursive: true })
    await runAudioExportTasks(audioTasks, input.audioFormat === 'mp3', input.audioWorkerUrl)
    missingAudio.sort()

    if (missingAudio.length > 0 && !input.skipMissingAudio) {
      throw new ContentMigrationError(
        `本地缺少 ${missingAudio.length} 个音频文件（可加 --skip-missing-audio 跳过这些槽位）：\n${missingAudio.join('\n')}`,
      )
    }
    const manifest = contentMigrationManifestSchema.parse(
      JSON.parse(
        JSON.stringify({
          schemaVersion: CONTENT_MIGRATION_SCHEMA_VERSION,
          sourceEnvironment: input.sourceEnvironment,
          exportedAt: new Date().toISOString(),
          contentThemes: themeRows,
          contentThemeScopeRevisions: scopeRows,
          learningPurposes: purposeRows,
          words: wordRows,
          wordbooks: wordbookRows,
          wordbookWords: memberships,
          revisions: revisions.map((entry) => ({
            ...entry,
            audio: entry.audio.filter(({ asset }) => asset !== null),
          })),
          pronunciations: pronunciations.filter((entry) => entry !== null),
        }),
      ),
    )
    await writeContentMigrationManifest(input.outputDirectory, manifest)
    return {
      words: wordRows.length,
      wordbooks: wordbookRows.length,
      wordbookWords: memberships.length,
      revisions: revisions.length,
      audioObjects,
      missingAudio,
      audioConversion,
    }
  }
}
