import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNull, max, or, sql } from 'drizzle-orm'
import { zipSync } from 'fflate'
import {
  adminUsers,
  audioAssets,
  auditLogs,
  contentThemeScopeRevisions,
  contentThemes,
  learningPurposes,
  questionOptions,
  questionRevisions,
  revisionAudioBindings,
  revisionContentModules,
  ttsImportItems,
  ttsImportJobs,
  ttsJobItems,
  ttsJobs,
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
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'
import { loadReviewReadiness } from '@/modules/content/review-readiness'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { lockThemeName } from '@/modules/content/theme-name'
import { readingKey } from '@/modules/content/tts/reading-key'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import {
  appendWordPronunciation,
  loadCurrentPronunciations,
  loadDefaultPronunciations,
  lockPronunciationWords,
  pronunciationAccent,
  pronunciationReading,
  pronunciationSlot,
  readingFacts,
} from '@/modules/content/tts/word-pronunciation'
import {
  pickRandomWordbookCoverPresetKey,
  wordbookCoverPresetKeySchema,
} from '@/modules/content/wordbook-cover-presets'
import type {
  ContentMigrationImportReport,
  EntityCounts,
  RevisionCounts,
} from '@/modules/content-transfer/import-contracts'
import {
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage/provider'
import { prepareMigrationAudio } from './audio'
import {
  type MigrationDatabase,
  type MigrationHandle,
  type MigrationImportSession,
  withMigrationImportSession,
} from './database'
import { ContentMigrationError } from './failure'
import { decideRevisionImport } from './fast-forward'
import {
  type MigrationAudioPlan,
  type MigrationGroupPlan,
  type MigrationRevisionPlan,
  migrationGroupDigest,
} from './group-plan'
import {
  type ContentMigrationAudioEntry,
  type ContentMigrationManifest,
  type ContentMigrationPronunciationEntry,
  type ContentMigrationRevisionEntry,
  type LoadedContentMigrationPackage,
  toInsertValues,
} from './package'

export type ContentMigrationImportInput = {
  database: MigrationDatabase
  package: LoadedContentMigrationPackage
  adminEmail: string
  storage: ObjectStorageProvider
  /** Plans the groups in order, then rolls back the preview without writing objects. */
  dryRun?: boolean
  /**
   * Updates audio only, using word readings and already-matching content revisions.
   */
  audioOnly?: boolean
  /** Lemmas whose content goes on top even though the target changed it. */
  forceWords?: string[]
  onBaseline?: (groups: MigrationGroup[], tx: MigrationHandle) => Promise<void>
  dashboard?: {
    runId: string
    actorId: string
    selection: ReadonlyMap<string | null, ReadonlySet<string>>
    starting?: (group: MigrationGroup) => Promise<void>
    beforeGroup?: (group: MigrationGroup, tx: MigrationHandle) => Promise<void>
    afterGroup?: (
      group: MigrationGroup,
      report: ContentMigrationImportReport,
      tx: MigrationHandle,
    ) => Promise<void>
  }
  onGroupPlan?: (plan: MigrationGroupPlan, tx: MigrationHandle) => Promise<void>
}

type DbTransaction = MigrationHandle

type RevisionOutcome = keyof RevisionCounts

export type { ContentMigrationImportReport } from '@/modules/content-transfer/import-contracts'

class DryRunRollback extends Error {}

const MIGRATED_AUDIO_MESSAGE = '已由内容迁移更新音频'
// Keep statement parameter counts and the pending child rows bounded, even for large packages.
const ROW_BATCH_SIZE = 500
const REVISION_BATCH_SIZE = 100

function* batches<T>(rows: readonly T[], size = ROW_BATCH_SIZE): Generator<T[]> {
  for (let offset = 0; offset < rows.length; offset += size) yield rows.slice(offset, offset + size)
}

async function writeBatches<T>(rows: T[], write: (batch: T[]) => PromiseLike<unknown>) {
  for (const batch of batches(rows)) await write(batch)
}

function counts(): EntityCounts {
  return { inserted: 0, matched: 0 }
}

async function idExists(
  tx: DbTransaction,
  table: typeof wordRevisions | typeof wordbookWords | typeof audioAssets,
  id: string,
): Promise<boolean> {
  const [row] = await tx.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1)
  return row !== undefined
}

async function resolveAdmin(
  db: MigrationHandle,
  email: string,
  actorId?: string,
): Promise<{ id: string; email: string }> {
  const normalized = email.trim().toLowerCase()
  const [admin] = await db
    .select({ id: adminUsers.id, email: adminUsers.email, banned: adminUsers.banned })
    .from(adminUsers)
    .where(actorId ? eq(adminUsers.id, actorId) : eq(adminUsers.email, normalized))
    .limit(1)
  if (!admin) throw new ContentMigrationError(`目标环境没有管理员：${normalized}`)
  if (admin.banned) throw new ContentMigrationError(`管理员已被禁用：${normalized}`)
  return { id: admin.id, email: admin.email }
}

function emptyReport(input: ContentMigrationImportInput): ContentMigrationImportReport {
  const { manifest } = input.package
  return {
    dryRun: input.dryRun ?? false,
    audioOnly: input.audioOnly ?? false,
    sourceEnvironment: manifest.sourceEnvironment,
    manifestSha256: input.package.manifestSha256,
    learningPurposes: counts(),
    words: counts(),
    wordbooks: counts(),
    wordbookWords: counts(),
    matching: manifest.revisions.every((entry) => entry.lineage) ? 'fast-forward' : 'legacy',
    revisions: { inserted: 0, updated: 0, matched: 0, skippedChanged: 0 },
    wordbookRevisions: [],
    changedInTarget: [],
    review: { inReview: 0, keptDraft: [] },
    audio: {
      bound: 0,
      filled: 0,
      replaced: 0,
      unchanged: 0,
      sourceChanged: 0,
      assetsReused: 0,
      objectsWritten: 0,
    },
    wordbookAudio: [],
    queuedAudio: { cancelledItems: 0, closedJobs: 0, leftRunning: 0 },
    ttsImportJobId: null,
    ttsImportJobIds: [],
    conflicts: [],
  }
}

type RecordImportResult = (update: (report: ContentMigrationImportReport) => void) => void

function createGroupReport(input: ContentMigrationImportInput, reported: ReadonlySet<object>) {
  const report = emptyReport(input)
  const firstOccurrences = emptyReport(input)
  const entries = new Set<object>()
  return {
    report,
    firstOccurrences,
    entries,
    revisions: [] as MigrationRevisionPlan[],
    audio: [] as MigrationAudioPlan[],
    facts: [] as string[],
    recordEntry(entry: object): RecordImportResult {
      // Grouping keeps the original manifest entry objects, including entries with reused IDs.
      const first = !reported.has(entry) && !entries.has(entry)
      entries.add(entry)
      return (update) => {
        update(report)
        if (first) update(firstOccurrences)
      }
    },
  }
}

export async function importContentMigrationPackage(
  input: ContentMigrationImportInput,
  session?: MigrationImportSession,
): Promise<ContentMigrationImportReport> {
  const { manifest } = input.package
  const report = emptyReport(input)
  const forcedLemmas = new Set((input.forceWords ?? []).map((word) => word.trim().toLowerCase()))
  if (forcedLemmas.size > 0 && report.audioOnly)
    throw new ContentMigrationError('--force-word 不能与 --audio-only 同时使用')
  const lemmas = new Set(manifest.words.map((word) => word.normalizedLemma))
  const unknownForced = [...forcedLemmas].filter((word) => !lemmas.has(word))
  if (unknownForced.length > 0)
    throw new ContentMigrationError(`迁移包中没有这些词条：${unknownForced.join(', ')}`)

  const perform = async ({ database, transaction }: MigrationImportSession) => {
    const admin = await resolveAdmin(database, input.adminEmail, input.dashboard?.actorId)
    const dashboard = input.dashboard
    const importId = dashboard?.runId ?? randomUUID()
    const groups = groupImportManifest(manifest).filter(
      (group) => !dashboard || dashboard.selection.has(group.wordbookCode),
    )
    if (dashboard && groups.length !== dashboard.selection.size)
      throw new ContentMigrationError('内容包中找不到所选词本。')
    const reported = new Set<object>()
    const auditSummary = async (status: 'succeeded' | 'failed', failedWordbook?: string | null) => {
      await database.insert(auditLogs).values({
        actorAdminUserId: admin.id,
        action: 'content.migration_imported',
        targetType: 'content_migration',
        targetId: importId,
        metadata: {
          ...report,
          exportedAt: manifest.exportedAt,
          forceWords: [...forcedLemmas],
          status,
          ...(status === 'failed' ? { failedWordbook } : {}),
        },
      })
    }
    const runGroup = async (tx: DbTransaction, group: (typeof groups)[number]) => {
      const scopedInput = { ...input, package: { ...input.package, manifest: group.manifest } }
      const result = createGroupReport(scopedInput, reported)
      await dashboard?.beforeGroup?.(group, tx)
      await executeImportGroup(tx, scopedInput, admin, result, forcedLemmas, group.wordbookCode)
      await dashboard?.afterGroup?.(group, result.report, tx)
      if (!report.dryRun) {
        await tx.insert(auditLogs).values({
          actorAdminUserId: admin.id,
          action: 'content.migration_wordbook_imported',
          targetType: 'content_migration',
          targetId: importId,
          metadata: {
            ...result.report,
            wordbookCode: group.wordbookCode,
            ...(dashboard ? { status: 'succeeded' } : {}),
          },
        })
      }
      return result
    }
    if (report.dryRun) {
      try {
        await transaction(
          async (tx) => {
            await input.onBaseline?.(groups, tx)
            for (const group of groups)
              mergeGroupReport(report, group.wordbookCode, await runGroup(tx, group), reported)
            throw new DryRunRollback()
          },
          input.onBaseline || dashboard ? 'repeatable read' : undefined,
        )
      } catch (error) {
        if (!(error instanceof DryRunRollback)) throw error
      }
      return report
    }
    for (const group of groups) {
      try {
        await dashboard?.starting?.(group)
        const result = await transaction(
          (tx) => runGroup(tx, group),
          dashboard ? 'serializable' : undefined,
        )
        mergeGroupReport(report, group.wordbookCode, result, reported)
      } catch (error) {
        if (!dashboard && report.wordbookAudio.length > 0)
          await auditSummary('failed', group.wordbookCode)
        throw error
      }
    }
    if (!dashboard) await auditSummary('succeeded')
    return report
  }
  return session ? perform(session) : withMigrationImportSession(input.database, perform)
}

async function executeImportGroup(
  tx: MigrationHandle,
  input: ContentMigrationImportInput,
  admin: { id: string },
  result: ReturnType<typeof createGroupReport>,
  forcedLemmas: ReadonlySet<string>,
  wordbookCode: string | null,
) {
  await importGroup(tx, input, admin, result, forcedLemmas, wordbookCode)
  if (input.onGroupPlan) {
    const plan = {
      wordbookCode,
      report: result.report,
      revisions: result.revisions,
      audio: result.audio,
    }
    await input.onGroupPlan({ ...plan, digest: migrationGroupDigest(plan, result.facts) }, tx)
  }
}

/** Use the same group planner in an existing write transaction. Its provisional writes roll back. */
export async function calculateContentMigrationGroupPlan(
  tx: MigrationHandle,
  input: ContentMigrationImportInput,
  wordbookCode: string | null,
): Promise<MigrationGroupPlan> {
  const group = groupImportManifest(input.package.manifest).find(
    (group) => group.wordbookCode === wordbookCode,
  )
  if (!group) throw new ContentMigrationError('内容包中没有此词本')
  const admin = await resolveAdmin(tx, input.adminEmail)
  let plan: MigrationGroupPlan | undefined
  const scoped = {
    ...input,
    dryRun: true,
    package: { ...input.package, manifest: group.manifest },
    async onGroupPlan(result: MigrationGroupPlan) {
      plan = result
    },
  }
  await tx.execute(sql`savepoint content_migration_plan`)
  try {
    await executeImportGroup(
      tx,
      scoped,
      admin,
      createGroupReport(scoped, new Set()),
      new Set((input.forceWords ?? []).map((word) => word.trim().toLowerCase())),
      wordbookCode,
    )
  } finally {
    await tx.execute(sql`rollback to savepoint content_migration_plan`)
    await tx.execute(sql`release savepoint content_migration_plan`)
  }
  if (!plan) throw new Error('Missing content migration group plan')
  return plan
}

function mergeGroupReport(
  total: ContentMigrationImportReport,
  wordbookCode: string | null,
  result: ReturnType<typeof createGroupReport>,
  reported: Set<object>,
) {
  const { report: group, firstOccurrences, entries } = result
  for (const entry of entries) reported.add(entry)
  function add<K extends string>(target: Record<K, number>, source: Record<K, number>) {
    for (const key in target) target[key] += source[key]
  }
  add(total.learningPurposes, firstOccurrences.learningPurposes)
  add(total.words, firstOccurrences.words)
  add(total.revisions, firstOccurrences.revisions)
  add(total.audio, firstOccurrences.audio)
  add(total.wordbooks, group.wordbooks)
  add(total.wordbookWords, group.wordbookWords)
  add(total.queuedAudio, group.queuedAudio)
  if (Object.values(group.revisions).some((count) => count > 0))
    total.wordbookRevisions.push({ wordbookCode, ...group.revisions })
  total.wordbookAudio.push({ wordbookCode, ...group.audio })
  total.review.inReview += firstOccurrences.review.inReview
  total.review.keptDraft.push(...firstOccurrences.review.keptDraft)
  total.changedInTarget.push(...firstOccurrences.changedInTarget)
  total.conflicts.push(...firstOccurrences.conflicts)
  if (group.ttsImportJobId) {
    total.ttsImportJobId ??= group.ttsImportJobId
    total.ttsImportJobIds.push(...group.ttsImportJobIds)
  }
}

/** A legacy revision clip belongs to the word too. Resolve it once across all groups. */
function packagePronunciations(manifest: ContentMigrationManifest) {
  const lemmas = new Map(manifest.words.map((word) => [word.id, word.normalizedLemma]))
  const currentPronunciations = new Map<string, ContentMigrationPronunciationEntry>()
  for (const pronunciation of manifest.pronunciations ?? []) {
    const { wordId, accent } = pronunciation.binding
    const key =
      pronunciation.binding.phonetic === undefined
        ? 'default'
        : readingKey(pronunciation.binding.phonetic)
    currentPronunciations.set(`${wordId}:${accent}:${key}`, pronunciation)
  }
  const packagedPronunciations = new Set(
    (manifest.pronunciations ?? []).map(({ binding }) => `${binding.wordId}:${binding.accent}`),
  )
  for (const { revision, audio: entries } of manifest.revisions) {
    for (const { binding, asset } of entries) {
      const accent = pronunciationAccent(binding.slotKey)
      if (
        !accent ||
        binding.status !== 'active' ||
        binding.sourceTextHash !==
          stableGenerationHash(lemmas.get(revision.wordId) ?? revision.wordId)
      )
        continue
      const slot = `${revision.wordId}:${accent}`
      if (packagedPronunciations.has(slot)) continue
      const key = `${slot}:default`
      const previous = currentPronunciations.get(key)?.binding
      const order = `${binding.createdAt ?? ''}:${binding.id}`
      if (!previous || order > `${previous.createdAt ?? ''}:${previous.id}`) {
        currentPronunciations.set(key, {
          binding: { ...binding, wordId: revision.wordId, accent },
          asset,
        })
      }
    }
  }
  return [...currentPronunciations.values()]
}

export type MigrationGroup = { wordbookCode: string | null; manifest: ContentMigrationManifest }

export function groupImportManifest(manifest: ContentMigrationManifest): MigrationGroup[] {
  const pronunciations = packagePronunciations(manifest)
  const coveredWords = new Set<string>()
  const coveredRevisions = new Set<ContentMigrationRevisionEntry>()
  const coveredPurposes = new Set<string>()
  const coveredThemes = new Set<string>()
  const coveredScopes = new Set<string>()

  const groups: MigrationGroup[] = manifest.wordbooks.map((book) => {
    const wordbookWords = manifest.wordbookWords.filter((item) => item.wordbookId === book.id)
    const wordIds = new Set(wordbookWords.map((item) => item.wordId))
    const revisions = manifest.revisions.filter(
      ({ revision }) =>
        wordIds.has(revision.wordId) &&
        revision.purposeId === book.purposeId &&
        revision.themeId === book.themeId,
    )
    const scopeIds = new Set(revisions.map(({ revision }) => revision.themeScopeRevisionId))
    for (const id of wordIds) coveredWords.add(id)
    for (const entry of revisions) coveredRevisions.add(entry)
    for (const id of scopeIds) coveredScopes.add(id)
    coveredPurposes.add(book.purposeId)
    coveredThemes.add(book.themeId)
    return {
      wordbookCode: book.code as string | null,
      manifest: {
        ...manifest,
        wordbooks: [book],
        wordbookWords,
        words: manifest.words.filter((word) => wordIds.has(word.id)),
        learningPurposes: manifest.learningPurposes.filter(
          (purpose) => purpose.id === book.purposeId,
        ),
        contentThemes: manifest.contentThemes.filter((theme) => theme.id === book.themeId),
        contentThemeScopeRevisions: manifest.contentThemeScopeRevisions.filter((scope) =>
          scopeIds.has(scope.id),
        ),
        revisions,
        pronunciations: pronunciations.filter(({ binding }) => wordIds.has(binding.wordId)),
      },
    }
  })
  const revisions = manifest.revisions.filter((entry) => !coveredRevisions.has(entry))
  const wordIds = new Set(revisions.map(({ revision }) => revision.wordId))
  const purposeIds = new Set(revisions.map(({ revision }) => revision.purposeId))
  const themeIds = new Set(revisions.map(({ revision }) => revision.themeId))
  const scopeIds = new Set(revisions.map(({ revision }) => revision.themeScopeRevisionId))
  const standalone = {
    ...manifest,
    wordbooks: [],
    wordbookWords: [],
    revisions,
    words: manifest.words.filter((word) => wordIds.has(word.id) || !coveredWords.has(word.id)),
    learningPurposes: manifest.learningPurposes.filter(
      (purpose) => purposeIds.has(purpose.id) || !coveredPurposes.has(purpose.id),
    ),
    contentThemes: manifest.contentThemes.filter(
      (theme) => themeIds.has(theme.id) || !coveredThemes.has(theme.id),
    ),
    contentThemeScopeRevisions: manifest.contentThemeScopeRevisions.filter(
      (scope) => scopeIds.has(scope.id) || !coveredScopes.has(scope.id),
    ),
    pronunciations: pronunciations.filter(
      ({ binding }) => wordIds.has(binding.wordId) || !coveredWords.has(binding.wordId),
    ),
  }
  if (
    standalone.words.length ||
    standalone.learningPurposes.length ||
    standalone.contentThemes.length ||
    standalone.contentThemeScopeRevisions.length ||
    revisions.length
  ) {
    // A scope can belong to a theme already imported by a book with no revision in this group.
    const themes = new Set(standalone.contentThemeScopeRevisions.map((scope) => scope.themeId))
    standalone.contentThemes = manifest.contentThemes.filter(
      (theme) => themes.has(theme.id) || themeIds.has(theme.id) || !coveredThemes.has(theme.id),
    )
    groups.push({ wordbookCode: null, manifest: standalone })
  }
  return groups
}

async function importGroup(
  tx: DbTransaction,
  input: ContentMigrationImportInput,
  admin: { id: string },
  result: ReturnType<typeof createGroupReport>,
  forcedLemmas: ReadonlySet<string>,
  wordbookCode: string | null,
) {
  const { manifest } = input.package
  const { report, recordEntry, facts } = result
  const insertMissing = !report.audioOnly
  const lemmas = new Map(manifest.words.map((word) => [word.id, word.normalizedLemma]))
  const lemmaOf = (wordId: string) => lemmas.get(wordId) ?? wordId
  const purposeMap = new Map<string, string>()
  for (const purpose of manifest.learningPurposes) {
    const record = recordEntry(purpose)
    const [existing] = await tx
      .select({ id: learningPurposes.id })
      .from(learningPurposes)
      .where(
        or(
          eq(learningPurposes.id, purpose.id),
          eq(learningPurposes.code, purpose.code),
          eq(learningPurposes.normalizedName, purpose.normalizedName),
        ),
      )
      .orderBy(sql`${learningPurposes.id} = ${purpose.id} desc`)
      .limit(1)
    if (input.onGroupPlan) facts.push(`purpose:${purpose.id}:${existing?.id ?? purpose.id}`)
    if (existing) {
      purposeMap.set(purpose.id, existing.id)
      record((result) => {
        result.learningPurposes.matched += 1
      })
      continue
    }
    if (!insertMissing) continue
    await tx.insert(learningPurposes).values(toInsertValues(learningPurposes, purpose))
    purposeMap.set(purpose.id, purpose.id)
    record((result) => {
      result.learningPurposes.inserted += 1
    })
  }

  const themeMap = new Map<string, string>()
  const scopeMap = new Map<string, string>()
  for (const theme of manifest.contentThemes) {
    const [existing] = await tx
      .select({ id: contentThemes.id })
      .from(contentThemes)
      .where(eq(contentThemes.id, theme.id))
    if (!existing) {
      // Names are unique across all themes; lock like every other theme-name writer.
      const collision = await lockThemeName(tx, theme.normalizedName)
      if (collision)
        throw new ContentMigrationError(
          'Same-name theme has a different identity; resolve the ownership before importing',
        )
      if (!insertMissing) continue
      await tx
        .insert(contentThemes)
        .values(toInsertValues(contentThemes, theme, { createdByAdminUserId: admin.id }))
    }
    themeMap.set(theme.id, theme.id)
  }
  for (const scope of manifest.contentThemeScopeRevisions) {
    const themeId = themeMap.get(scope.themeId)
    if (!themeId) {
      if (insertMissing) throw new ContentMigrationError('Package is missing scope theme')
      continue
    }
    const [existing] = await tx
      .select()
      .from(contentThemeScopeRevisions)
      .where(eq(contentThemeScopeRevisions.id, scope.id))
    if (
      existing &&
      (existing.themeId !== themeId ||
        JSON.stringify(existing.scenes) !== JSON.stringify(scope.scenes) ||
        existing.revisionNumber !== scope.revisionNumber ||
        existing.description !== (scope.description ?? null))
    )
      throw new ContentMigrationError('Frozen theme scope conflicts with target')
    if (!existing) {
      if (!insertMissing) continue
      await tx.insert(contentThemeScopeRevisions).values(
        toInsertValues(contentThemeScopeRevisions, scope, {
          themeId,
          createdByAdminUserId: admin.id,
        }),
      )
    }
    scopeMap.set(scope.id, scope.id)
  }
  const wordMap = new Map<string, string>()
  const wordsById = new Map<string, { id: string; normalizedLemma: string }>()
  const wordsByLemma = new Map<string, { id: string; normalizedLemma: string }>()
  for (const batch of batches(manifest.words)) {
    const existing = await tx
      .select({ id: words.id, normalizedLemma: words.normalizedLemma })
      .from(words)
      .where(
        or(
          inArray(
            words.id,
            batch.map((word) => word.id),
          ),
          inArray(
            words.normalizedLemma,
            batch.map((word) => word.normalizedLemma),
          ),
        ),
      )
    for (const word of existing) {
      wordsById.set(word.id, word)
      wordsByLemma.set(word.normalizedLemma, word)
    }
  }
  const newWords: Array<typeof words.$inferInsert> = []
  for (const word of manifest.words) {
    const record = recordEntry(word)
    const existing = wordsById.get(word.id) ?? wordsByLemma.get(word.normalizedLemma)
    if (input.onGroupPlan) facts.push(`word:${word.id}:${existing?.id ?? word.id}`)
    if (existing) {
      wordMap.set(word.id, existing.id)
      record((result) => {
        result.words.matched += 1
      })
      continue
    }
    if (!insertMissing) continue
    newWords.push(toInsertValues(words, word, { createdByAdminUserId: admin.id }))
    wordsById.set(word.id, word)
    wordsByLemma.set(word.normalizedLemma, word)
    wordMap.set(word.id, word.id)
    record((result) => {
      result.words.inserted += 1
    })
  }
  await writeBatches(newWords, (batch) => tx.insert(words).values(batch))

  if (insertMissing) {
    await importWordbooks(tx, input, {
      admin,
      report,
      recordEntry,
      purposeMap,
      themeMap,
      wordMap,
      facts,
    })
  }

  const audio = createAudioImporter({ tx, input, admin, report, recordEntry, plans: result.audio })
  let revisionBatch = createRevisionBatch(tx, Boolean(input.dashboard))
  const scopes = new Set<string>()
  const pendingAudio: Array<{
    revisionId: string
    lemma: string
    entry: ContentMigrationRevisionEntry
  }> = []
  const flush = async () => {
    await revisionBatch.finish()
    for (const { revisionId, lemma, entry } of pendingAudio) {
      for (const audioEntry of entry.audio) {
        if (!pronunciationAccent(audioEntry.binding.slotKey))
          await audio.bind(revisionId, lemma, entry.revision, audioEntry)
      }
    }
    revisionBatch = createRevisionBatch(tx, Boolean(input.dashboard))
    pendingAudio.length = 0
    scopes.clear()
  }
  for (const entry of manifest.revisions) {
    const record = recordEntry(entry)
    const wordId = wordMap.get(entry.revision.wordId)
    const purposeId = purposeMap.get(entry.revision.purposeId)
    const themeId = themeMap.get(entry.revision.themeId)
    const themeScopeRevisionId = scopeMap.get(entry.revision.themeScopeRevisionId)
    const lemma = lemmaOf(entry.revision.wordId)
    if (!wordId || !purposeId || !themeId || !themeScopeRevisionId) {
      if (insertMissing)
        throw new ContentMigrationError(`迁移包缺少版本的词条、学习用途或主题：${lemma}`)
      record((result) => {
        result.conflicts.push(`${lemma}：目标环境没有对应的词条、用途或主题，已跳过音频`)
      })
      continue
    }
    const scope = `${wordId}:${purposeId}:${themeId}`
    // A second entry in the same content line must see the first entry fully imported and
    // checked. In particular, do not retroactively mark its predecessor 'not latest'.
    if (scopes.has(scope) || scopes.size >= REVISION_BATCH_SIZE) await flush()
    scopes.add(scope)
    const { revisionId, outcome } = await importRevision(tx, entry, revisionBatch, {
      themeId,
      themeScopeRevisionId,
      wordId,
      purposeId,
      lemma,
      adminId: admin.id,
      insertMissing,
      forced:
        input.dashboard?.selection.get(wordbookCode)?.has(entry.revision.id) ??
        forcedLemmas.has(lemma),
      record,
      plan: input.onGroupPlan ? (entry) => result.revisions.push(entry) : undefined,
    })
    if (outcome)
      record((result) => {
        result.revisions[outcome] += 1
      })
    if (!revisionId) continue
    pendingAudio.push({ revisionId, lemma, entry })
  }
  await flush()
  const pronunciationImports = (manifest.pronunciations ?? [])
    .flatMap((entry) => {
      const wordId = wordMap.get(entry.binding.wordId)
      return wordId ? [{ wordId, entry }] : []
    })
    .sort((left, right) => left.wordId.localeCompare(right.wordId))
  const defaults = await loadDefaultPronunciations(
    [
      ...new Set(
        pronunciationImports.flatMap(({ wordId, entry }) =>
          entry.binding.phonetic === undefined ? [wordId] : [],
        ),
      ),
    ],
    tx,
  )
  for (const { wordId, entry } of pronunciationImports) {
    const reading =
      entry.binding.phonetic === undefined
        ? pronunciationReading(defaults.get(wordId), entry.binding.accent)
        : readingFacts(entry.binding.phonetic)
    await audio.bindPronunciation(wordId, entry, reading)
  }
  await audio.finish()
}

async function importWordbooks(
  tx: DbTransaction,
  input: ContentMigrationImportInput,
  context: {
    admin: { id: string }
    report: ContentMigrationImportReport
    recordEntry: ReturnType<typeof createGroupReport>['recordEntry']
    purposeMap: Map<string, string>
    themeMap: Map<string, string>
    wordMap: Map<string, string>
    facts: string[]
  },
): Promise<void> {
  const { manifest } = input.package
  const { admin, report, recordEntry } = context
  const wordbookMap = new Map<string, string>()
  for (const book of manifest.wordbooks) {
    const themeId = context.themeMap.get(book.themeId)
    if (!themeId) throw new ContentMigrationError('Package is missing book theme')
    const purposeId = context.purposeMap.get(book.purposeId)
    if (!purposeId) throw new ContentMigrationError(`迁移包缺少词本学习用途：${book.code}`)
    const [existing] = await tx
      .select({ id: wordbooks.id, purposeId: wordbooks.purposeId, themeId: wordbooks.themeId })
      .from(wordbooks)
      .where(or(eq(wordbooks.id, book.id), eq(wordbooks.code, book.code)))
      .orderBy(sql`${wordbooks.id} = ${book.id} desc`)
      .limit(1)
    if (input.onGroupPlan) context.facts.push(`book:${book.id}:${existing?.id ?? book.id}`)
    if (existing) {
      if (existing.purposeId !== purposeId || existing.themeId !== themeId) {
        recordEntry(book)((result) => {
          result.conflicts.push(`词本 ${book.code} 在目标环境属于其他学习用途，已跳过其成员`)
        })
        continue
      }
      wordbookMap.set(book.id, existing.id)
      report.wordbooks.matched += 1
      continue
    }
    await tx.insert(wordbooks).values(
      toInsertValues(wordbooks, book, {
        purposeId,
        themeId,
        // Packages from an older cover library keep their wordbook but get a current preset.
        coverPresetKey:
          wordbookCoverPresetKeySchema.safeParse(book.coverPresetKey).data ??
          pickRandomWordbookCoverPresetKey(),
        createdByAdminUserId: admin.id,
      }),
    )
    wordbookMap.set(book.id, book.id)
    report.wordbooks.inserted += 1
  }

  const memberships = manifest.wordbookWords.flatMap((membership) => {
    const wordbookId = wordbookMap.get(membership.wordbookId)
    const wordId = context.wordMap.get(membership.wordId)
    return wordbookId && wordId ? [{ membership, wordbookId, wordId }] : []
  })
  const memberKeys = new Set<string>()
  const positions = new Map<string, Set<number>>()
  const lastPositions = new Map<string, number>()
  const occupiedIds = new Set<string>()
  // Read only the requested members/positions and IDs, plus a per-book maximum. Loading every
  // member of a large existing book is unnecessary when importing a small selection.
  for (const batch of batches(memberships)) {
    const existing = await tx
      .select({
        id: wordbookWords.id,
        wordbookId: wordbookWords.wordbookId,
        wordId: wordbookWords.wordId,
        position: wordbookWords.position,
      })
      .from(wordbookWords)
      .where(
        or(
          inArray(
            wordbookWords.id,
            batch.map(({ membership }) => membership.id),
          ),
          ...batch.map(({ membership, wordbookId, wordId }) =>
            and(
              eq(wordbookWords.wordbookId, wordbookId),
              or(eq(wordbookWords.wordId, wordId), eq(wordbookWords.position, membership.position)),
            ),
          ),
        ),
      )
    for (const row of existing) {
      occupiedIds.add(row.id)
      memberKeys.add(`${row.wordbookId}:${row.wordId}`)
      const taken = positions.get(row.wordbookId) ?? new Set<number>()
      taken.add(row.position)
      positions.set(row.wordbookId, taken)
    }
  }
  for (const batch of batches([...new Set(memberships.map((item) => item.wordbookId))])) {
    const maxima = await tx
      .select({ wordbookId: wordbookWords.wordbookId, position: max(wordbookWords.position) })
      .from(wordbookWords)
      .where(inArray(wordbookWords.wordbookId, batch))
      .groupBy(wordbookWords.wordbookId)
    for (const row of maxima) lastPositions.set(row.wordbookId, row.position ?? 0)
  }
  const newMembers: Array<typeof wordbookWords.$inferInsert> = []
  for (const { membership, wordbookId, wordId } of memberships) {
    const key = `${wordbookId}:${wordId}`
    if (memberKeys.has(key)) {
      report.wordbookWords.matched += 1
      continue
    }
    const taken = positions.get(wordbookId) ?? new Set<number>()
    const position = taken.has(membership.position)
      ? (lastPositions.get(wordbookId) ?? 0) + 1
      : membership.position
    if (input.onGroupPlan) context.facts.push(`membership:${key}:${position}`)
    const id = occupiedIds.has(membership.id) ? randomUUID() : membership.id
    newMembers.push(
      toInsertValues(wordbookWords, membership, {
        id,
        wordbookId,
        wordId,
        position,
        archivedAt: null,
        createdByAdminUserId: admin.id,
      }),
    )
    occupiedIds.add(id)
    memberKeys.add(key)
    taken.add(position)
    positions.set(wordbookId, taken)
    lastPositions.set(wordbookId, Math.max(lastPositions.get(wordbookId) ?? 0, position))
    report.wordbookWords.inserted += 1
  }
  await writeBatches(newMembers, (batch) => tx.insert(wordbookWords).values(batch))
}

/**
 * Packages with line history import fast-forward only: the entry goes on top of the target's
 * latest revision of the line only when that revision is a state the source line went through,
 * or when the word is forced. Older packages keep reusing any target revision with the same
 * content and otherwise put theirs on top. Audio-only imports reuse matching revisions only.
 * Returns a null revision when nothing in the target can receive the entry's audio.
 */
async function importRevision(
  tx: DbTransaction,
  entry: ContentMigrationRevisionEntry,
  batch: ReturnType<typeof createRevisionBatch>,
  context: {
    wordId: string
    purposeId: string
    themeId: string
    themeScopeRevisionId: string
    lemma: string
    adminId: string
    insertMissing: boolean
    forced: boolean
    record: RecordImportResult
    plan?: (entry: MigrationRevisionPlan) => void
  },
): Promise<{ revisionId: string | null; outcome: RevisionOutcome | null }> {
  const source = entry.revision
  const inLine = and(
    eq(wordRevisions.wordId, context.wordId),
    eq(wordRevisions.purposeId, context.purposeId),
    eq(wordRevisions.themeId, context.themeId),
  )
  if (!entry.lineage) {
    const [same] = await tx
      .select({
        id: wordRevisions.id,
        revisionNumber: wordRevisions.revisionNumber,
        contentHash: wordRevisions.contentHash,
      })
      .from(wordRevisions)
      .where(
        and(
          inLine,
          eq(wordRevisions.themeScopeRevisionId, context.themeScopeRevisionId),
          source.contentHash === null
            ? eq(wordRevisions.id, source.id)
            : eq(wordRevisions.contentHash, source.contentHash),
        ),
      )
      .limit(1)
    if (same) {
      context.plan?.({
        id: source.id,
        outcome: 'matched',
        targetId: same.id,
        targetNumber: same.revisionNumber,
        targetHash: same.contentHash,
      })
      return { revisionId: same.id, outcome: 'matched' }
    }
  }

  // Lock the word so concurrent revision creation cannot take the same number or slip in
  // between the decision and the insert.
  await tx.select({ id: words.id }).from(words).where(eq(words.id, context.wordId)).for('update')
  const [latest] = await tx
    .select({
      id: wordRevisions.id,
      revisionNumber: wordRevisions.revisionNumber,
      contentHash: wordRevisions.contentHash,
      themeScopeRevisionId: wordRevisions.themeScopeRevisionId,
    })
    .from(wordRevisions)
    .where(inLine)
    .orderBy(desc(wordRevisions.revisionNumber))
    .limit(1)
  const plan = (outcome: RevisionOutcome) =>
    context.plan?.({
      id: source.id,
      outcome,
      targetId: latest?.id,
      targetHash: latest?.contentHash,
      targetNumber: latest?.revisionNumber,
    })
  if (entry.lineage) {
    const lineage = entry.lineage
    const target = latest
      ? {
          ...latest,
          editedInTarget:
            lineage.revisionIds.includes(latest.id) && (await editedInTarget(tx, latest.id)),
        }
      : null
    const decision = decideRevisionImport({
      source: { ...source, themeScopeRevisionId: context.themeScopeRevisionId },
      lineage,
      target,
    })
    if (decision === 'match' && latest) {
      plan('matched')
      return { revisionId: latest.id, outcome: 'matched' }
    }
    if (decision === 'changed' && latest) {
      context.record((result) => {
        result.changedInTarget.push({
          lemma: context.lemma,
          targetRevisionNumber: latest.revisionNumber,
          sourceRevisionNumber: source.revisionNumber,
          action: context.forced ? 'forced' : 'skipped',
        })
      })
      if (!context.forced) {
        if (!context.insertMissing)
          context.record((result) => {
            result.conflicts.push(`${context.lemma}：目标环境没有内容相同的版本，已跳过音频`)
          })
        plan('skippedChanged')
        return { revisionId: null, outcome: 'skippedChanged' }
      }
    }
  }
  if (!context.insertMissing) {
    context.record((result) => {
      result.conflicts.push(`${context.lemma}：目标环境没有内容相同的版本，已跳过音频`)
    })
    return { revisionId: null, outcome: null }
  }
  const keepIds = !(await idExists(tx, wordRevisions, source.id))
  const newId = (id: string) => (keepIds ? id : randomUUID())
  const revisionId = newId(source.id)
  const sourceRevisionId =
    typeof source.sourceRevisionId === 'string' &&
    (await idExists(tx, wordRevisions, source.sourceRevisionId))
      ? source.sourceRevisionId
      : null
  // Imported content is reviewed again in the target, whatever its source status was.
  const submittedAt = new Date()
  const inReview = {
    status: 'in_review' as const,
    submittedByAdminUserId: context.adminId,
    submittedAt,
    approvedByAdminUserId: null,
    approvedAt: null,
  }

  await tx.insert(wordRevisions).values(
    toInsertValues(wordRevisions, source, {
      ...inReview,
      id: revisionId,
      wordId: context.wordId,
      purposeId: context.purposeId,
      themeId: context.themeId,
      themeScopeRevisionId: context.themeScopeRevisionId,
      creationMethod: 'import',
      // The row is created here at import time; keeping the source time breaks version ordering.
      createdAt: submittedAt,
      updatedAt: submittedAt,
      revisionNumber: (latest?.revisionNumber ?? 0) + 1,
      createdByAdminUserId: context.adminId,
      generationRunId: null,
      approvedGenerationSchemeId: null,
      sourceRevisionId,
    }),
  )
  if (entry.contentModules.length > 0) {
    batch.modules.push(
      ...entry.contentModules.map((module) =>
        toInsertValues(revisionContentModules, module, {
          id: newId(module.id),
          wordRevisionId: revisionId,
        }),
      ),
    )
  }
  const senseIds = new Map(entry.senses.map((sense) => [sense.id, newId(sense.id)]))
  if (entry.senses.length > 0) {
    batch.senses.push(
      ...entry.senses.map((sense) =>
        toInsertValues(wordSenses, sense, {
          id: senseIds.get(sense.id),
          wordRevisionId: revisionId,
        }),
      ),
    )
  }
  if (entry.examples.length > 0) {
    batch.examples.push(
      ...entry.examples.map((example) => {
        const wordSenseId = senseIds.get(example.wordSenseId)
        if (!wordSenseId) throw new ContentMigrationError('迁移包中的例句缺少所属词义')
        return toInsertValues(wordExamples, example, { id: newId(example.id), wordSenseId })
      }),
    )
  }
  if (entry.generatedContent) {
    batch.generated.push(
      toInsertValues(wordRevisionGeneratedContents, entry.generatedContent, {
        wordRevisionId: revisionId,
      }),
    )
  }
  const contextIds = new Map(entry.contexts.map((item) => [item.id, newId(item.id)]))
  if (entry.contexts.length > 0) {
    batch.contexts.push(
      ...entry.contexts.map((item) =>
        toInsertValues(wordRevisionContexts, item, {
          id: contextIds.get(item.id),
          wordRevisionId: revisionId,
        }),
      ),
    )
  }
  const questionIds = new Map(entry.questions.map((question) => [question.id, newId(question.id)]))
  if (entry.questions.length > 0) {
    batch.questions.push(
      ...entry.questions.map((question) =>
        toInsertValues(questionRevisions, question, {
          ...inReview,
          id: questionIds.get(question.id),
          wordRevisionId: revisionId,
          contextId: question.contextId ? (contextIds.get(question.contextId) ?? null) : null,
          createdByAdminUserId: context.adminId,
        }),
      ),
    )
  }
  if (entry.options.length > 0) {
    batch.options.push(
      ...entry.options.map((option) => {
        const questionRevisionId = questionIds.get(option.questionRevisionId)
        if (!questionRevisionId) throw new ContentMigrationError('迁移包中的选项缺少所属题目')
        return toInsertValues(questionOptions, option, { id: newId(option.id), questionRevisionId })
      }),
    )
  }
  batch.inserted.push({ id: revisionId, lemma: context.lemma, record: context.record })
  const outcome = latest ? 'updated' : 'inserted'
  plan(outcome)
  return { revisionId, outcome }
}

/** The target edited this revision's content in place; every such edit is audited. */
async function editedInTarget(tx: DbTransaction, revisionId: string): Promise<boolean> {
  const [edit] = await tx
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.targetType, 'word_revision'),
        eq(auditLogs.targetId, revisionId),
        eq(auditLogs.action, 'word_revision.content_updated'),
      ),
    )
    .limit(1)
  return edit !== undefined
}

/** Child tables are written across revisions in FK order, then checked through the normal gate. */
function createRevisionBatch(tx: DbTransaction, requireReview: boolean) {
  const rows = {
    modules: [] as Array<typeof revisionContentModules.$inferInsert>,
    senses: [] as Array<typeof wordSenses.$inferInsert>,
    examples: [] as Array<typeof wordExamples.$inferInsert>,
    generated: [] as Array<typeof wordRevisionGeneratedContents.$inferInsert>,
    contexts: [] as Array<typeof wordRevisionContexts.$inferInsert>,
    questions: [] as Array<typeof questionRevisions.$inferInsert>,
    options: [] as Array<typeof questionOptions.$inferInsert>,
    inserted: [] as Array<{ id: string; lemma: string; record: RecordImportResult }>,
  }
  return {
    ...rows,
    async finish() {
      if (rows.inserted.length === 0) return
      await writeBatches(rows.modules, (batch) => tx.insert(revisionContentModules).values(batch))
      await writeBatches(rows.senses, (batch) => tx.insert(wordSenses).values(batch))
      await writeBatches(rows.examples, (batch) => tx.insert(wordExamples).values(batch))
      await writeBatches(rows.generated, (batch) =>
        tx.insert(wordRevisionGeneratedContents).values(batch),
      )
      await writeBatches(rows.contexts, (batch) => tx.insert(wordRevisionContexts).values(batch))
      await writeBatches(rows.questions, (batch) => tx.insert(questionRevisions).values(batch))
      await writeBatches(rows.options, (batch) => tx.insert(questionOptions).values(batch))
      const readiness = await loadReviewReadiness(
        rows.inserted.map((row) => row.id),
        tx,
      )
      const draftIds: string[] = []
      for (const row of rows.inserted) {
        const result = readiness.get(row.id)
        if (result?.ready) {
          row.record((report) => {
            report.review.inReview += 1
          })
        } else {
          if (requireReview)
            throw new ContentMigrationError(`${row.lemma} 未通过送审检查。请修正源内容后重新打包。`)
          draftIds.push(row.id)
          row.record((report) => {
            report.review.keptDraft.push(
              `${row.lemma}：${(result?.reasons ?? ['revision_not_found']).join(', ')}`,
            )
          })
        }
      }
      const draft = { status: 'draft' as const, submittedByAdminUserId: null, submittedAt: null }
      for (const ids of batches(draftIds)) {
        await tx.update(wordRevisions).set(draft).where(inArray(wordRevisions.id, ids))
        await tx
          .update(questionRevisions)
          .set(draft)
          .where(inArray(questionRevisions.wordRevisionId, ids))
      }
    },
  }
}

/** Text hash the target expects for a slot, derived from the target revision's own content. */
async function targetSourceTextHash(
  tx: DbTransaction,
  revisionId: string,
  binding: ContentMigrationAudioEntry['binding'],
): Promise<string | null> {
  const content = await loadRevisionContentPackage(revisionId, tx)
  if (!content) return null
  const capability = {
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [
      {
        slotKey: binding.slotKey,
        language: 'en',
        accent: binding.slotKey === 'word.pronunciation.uk' ? 'british' : 'american',
      },
    ],
    autoGenerateByDefault: false,
  } as RecipeTtsCapability
  try {
    return (
      extractTtsSourceInputs({
        capability,
        packageValue: content.packageValue,
        lemma: content.revision.lemma,
      }).find((item) => item.slotInstanceKey === binding.slotInstanceKey)?.sourceTextHash ?? null
    )
  } catch {
    return null
  }
}

/**
 * Appends migrated audio bindings with provenance in a completed TTS import job per group.
 */
function createAudioImporter(context: {
  tx: DbTransaction
  input: ContentMigrationImportInput
  admin: { id: string }
  report: ContentMigrationImportReport
  recordEntry: ReturnType<typeof createGroupReport>['recordEntry']
  plans: MigrationAudioPlan[]
}) {
  const { tx, input, admin, report, recordEntry } = context
  let job: { id: string } | null = null
  let itemCount = 0
  const changedSlots: Array<
    ({ revisionId: string } | { wordId: string; readingKey: string }) & { slotInstanceKey: string }
  > = []

  async function ensureJob(): Promise<string> {
    if (job) return job.id
    const id = randomUUID()
    const zipBytes = input.dryRun
      ? new Uint8Array([0])
      : zipSync({ 'manifest.json': input.package.manifestBytes })
    const objectKey = `content-migrations/${id}.zip`
    const sha256 = sha256Bytes(zipBytes)
    if (!input.dryRun) {
      await input.storage.putImmutable({
        bucketRole: 'transfer',
        objectKey,
        bytes: zipBytes,
        mimeType: 'application/zip',
      })
    }
    const now = new Date()
    await tx.insert(ttsImportJobs).values({
      id,
      status: 'succeeded',
      storageBackend: input.storage.adapterKey,
      bucketRole: 'transfer',
      objectKey,
      sha256,
      mimeType: 'application/zip',
      byteSize: zipBytes.byteLength,
      requestedByAdminUserId: admin.id,
      availableAt: now,
      uploadCompletedAt: now,
      startedAt: now,
      completedAt: now,
    })
    job = { id }
    report.ttsImportJobId = id
    report.ttsImportJobIds.push(id)
    return id
  }

  async function prepare(
    entry: Pick<ContentMigrationAudioEntry, 'asset'>,
    packageObjectKey = entry.asset.objectKey,
  ) {
    return prepareMigrationAudio(entry.asset, await input.package.readObject(packageObjectKey))
  }

  function unchanged(
    current:
      | {
          binding: { status: string; sourceTextHash: string }
          asset: { sha256: string; objectDeletedAt: Date | null }
        }
      | undefined,
    sourceTextHash: string,
    sha256: string,
  ): boolean {
    return (
      current?.binding.status === 'active' &&
      current.binding.sourceTextHash === sourceTextHash &&
      !current.asset.objectDeletedAt &&
      current.asset.sha256 === sha256
    )
  }

  async function resolveAsset(
    prepared: Awaited<ReturnType<typeof prepare>>,
    importItemId: string,
    record: RecordImportResult,
  ): Promise<{ id: string; objectKey: string; sha256: string }> {
    const source = prepared.asset
    const findAsset = () =>
      tx
        .select({
          id: audioAssets.id,
          objectKey: audioAssets.objectKey,
          sha256: audioAssets.sha256,
        })
        .from(audioAssets)
        .where(
          and(
            eq(audioAssets.sha256, source.sha256),
            eq(audioAssets.mimeType, source.mimeType),
            isNull(audioAssets.objectDeletedAt),
          ),
        )
        .limit(1)
    const [existing] = await findAsset()
    if (existing) {
      record((result) => {
        result.audio.assetsReused += 1
      })
      return existing
    }
    if (!input.dryRun) {
      try {
        const stored = await input.storage.putImmutable({
          bucketRole: 'media',
          objectKey: source.objectKey,
          bytes: prepared.bytes,
          mimeType: source.mimeType,
        })
        if (stored.sha256 !== source.sha256)
          throw new ContentMigrationError(`音频写入校验失败：${source.objectKey}`)
      } catch (error) {
        if (error instanceof ObjectStorageError && error.category === 'conflict') {
          throw new ContentMigrationError(`目标音频对象键已被不同的文件占用：${source.objectKey}`, {
            cause: error,
          })
        }
        throw error
      }
      record((result) => {
        result.audio.objectsWritten += 1
      })
    }
    const id = (await idExists(tx, audioAssets, source.id)) ? randomUUID() : source.id
    const [inserted] = await tx
      .insert(audioAssets)
      .values(
        toInsertValues(audioAssets, source, {
          id,
          storageBackend: input.storage.adapterKey,
          bucketRole: 'media',
          sourceType: 'external_import',
          sourceRefId: importItemId,
          objectDeletedAt: null,
        }),
      )
      .onConflictDoNothing({
        target: [audioAssets.sha256, audioAssets.mimeType],
        where: isNull(audioAssets.objectDeletedAt),
      })
      .returning({
        id: audioAssets.id,
        objectKey: audioAssets.objectKey,
        sha256: audioAssets.sha256,
      })
    if (inserted) return inserted
    const [reused] = await findAsset()
    if (!reused) throw new ContentMigrationError(`找不到已写入的音频资产：${source.objectKey}`)
    record((result) => {
      result.audio.assetsReused += 1
    })
    return reused
  }

  /**
   * Queued audio jobs for the updated slots would only call the provider and then be refused,
   * so their pending and retryable failed items are cancelled. Jobs a Worker currently holds
   * cannot write against the superseded binding version.
   */
  async function cancelQueuedAudio(): Promise<void> {
    if (changedSlots.length === 0) return
    const retryableFailure = and(
      eq(ttsJobItems.status, 'failed'),
      eq(ttsJobItems.errorRetryable, true),
    )
    const queued = await tx
      .select({ itemId: ttsJobItems.id, jobId: ttsJobs.id, jobStatus: ttsJobs.status })
      .from(ttsJobItems)
      .innerJoin(ttsJobs, eq(ttsJobs.id, ttsJobItems.ttsJobId))
      .where(
        and(
          or(inArray(ttsJobItems.status, ['pending', 'running']), retryableFailure),
          or(
            ...changedSlots.map((slot) =>
              and(
                'wordId' in slot
                  ? and(
                      eq(ttsJobItems.wordId, slot.wordId),
                      eq(ttsJobItems.readingKey, slot.readingKey),
                    )
                  : eq(ttsJobItems.wordRevisionId, slot.revisionId),
                eq(ttsJobItems.slotInstanceKey, slot.slotInstanceKey),
              ),
            ),
          ),
        ),
      )
    const pendingJobIds = [
      ...new Set(queued.filter((row) => row.jobStatus === 'pending').map((row) => row.jobId)),
    ].sort()
    if (pendingJobIds.length === 0) {
      report.queuedAudio.leftRunning += queued.length
      return
    }
    // Holding the job rows keeps a Worker from claiming them while their items change.
    const lockedJobs = await tx
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(and(inArray(ttsJobs.id, pendingJobIds), eq(ttsJobs.status, 'pending')))
      .orderBy(ttsJobs.id)
      .for('update')
    const lockedIds = new Set(lockedJobs.map((row) => row.id))
    report.queuedAudio.leftRunning += queued.filter((row) => !lockedIds.has(row.jobId)).length
    const itemIds = queued
      .filter((row) => row.jobStatus === 'pending' && lockedIds.has(row.jobId))
      .map((row) => row.itemId)
    if (itemIds.length === 0) return
    const now = new Date()
    const cancelled = await tx
      .update(ttsJobItems)
      .set({
        status: 'cancelled',
        errorCode: 'CONTENT_MIGRATED',
        errorRetryable: false,
        lastError: MIGRATED_AUDIO_MESSAGE,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(ttsJobItems.id, itemIds),
          or(eq(ttsJobItems.status, 'pending'), retryableFailure),
        ),
      )
      .returning({ id: ttsJobItems.id })
    report.queuedAudio.cancelledItems += cancelled.length

    const remaining = await tx
      .select({
        jobId: ttsJobItems.ttsJobId,
        workable: sql<number>`count(*) filter (where ${ttsJobItems.status} in ('pending', 'running') or (${ttsJobItems.status} = 'failed' and ${ttsJobItems.errorRetryable} is true))::int`,
        failed: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'failed')::int`,
      })
      .from(ttsJobItems)
      .where(inArray(ttsJobItems.ttsJobId, [...lockedIds]))
      .groupBy(ttsJobItems.ttsJobId)
    for (const row of remaining) {
      if (row.workable > 0) continue
      await tx
        .update(ttsJobs)
        .set({
          status: row.failed > 0 ? 'failed' : 'cancelled',
          lastError: row.failed > 0 ? '部分音频生成失败' : MIGRATED_AUDIO_MESSAGE,
          completedAt: now,
          updatedAt: now,
        })
        .where(and(eq(ttsJobs.id, row.jobId), eq(ttsJobs.status, 'pending')))
      report.queuedAudio.closedJobs += 1
    }
  }

  return {
    async bind(
      revisionId: string,
      lemma: string,
      source: ContentMigrationRevisionEntry['revision'],
      entry: ContentMigrationAudioEntry,
    ) {
      const record = recordEntry(entry)
      // Share the target row lock with the audio Worker and content editor.
      await tx
        .select({ id: wordRevisions.id })
        .from(wordRevisions)
        .where(eq(wordRevisions.id, revisionId))
        .for('update')
      const slots = await tx
        .select({
          binding: revisionAudioBindings,
          asset: {
            id: audioAssets.id,
            sha256: audioAssets.sha256,
            objectDeletedAt: audioAssets.objectDeletedAt,
          },
        })
        .from(revisionAudioBindings)
        .innerJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
        .where(
          and(
            eq(revisionAudioBindings.wordRevisionId, revisionId),
            eq(revisionAudioBindings.slotInstanceKey, entry.binding.slotInstanceKey),
          ),
        )
      const current = slots.find(
        ({ binding }) => binding.status === 'active' || binding.status === 'stale',
      )
      const plan = (disposition: MigrationAudioPlan['disposition'], incomingHash?: string) => {
        if (!input.onGroupPlan) return
        context.plans.push({
          id: entry.binding.id,
          wordId: source.wordId,
          revisionId: source.id,
          slot: entry.binding.slotInstanceKey,
          disposition,
          incomingHash,
          previousAssetId: current?.asset.objectDeletedAt ? undefined : current?.asset.id,
          previousHash: current?.asset.sha256,
        })
      }
      const expectedHash = await targetSourceTextHash(tx, revisionId, entry.binding)
      if (expectedHash !== entry.binding.sourceTextHash) {
        plan('sourceChanged')
        record((result) => {
          result.audio.sourceChanged += 1
          result.conflicts.push(
            `${lemma} ${entry.binding.slotInstanceKey}：目标内容的朗读文本与音频不一致，已跳过`,
          )
        })
        return
      }
      const prepared = await prepare(entry)
      if (unchanged(current, expectedHash, prepared.asset.sha256)) {
        plan('unchanged', prepared.asset.sha256)
        record((result) => {
          result.audio.unchanged += 1
        })
        return
      }
      const jobId = await ensureJob()
      const importItemId = randomUUID()
      await tx.insert(ttsImportItems).values({
        id: importItemId,
        ttsImportJobId: jobId,
        manifestItemId: entry.binding.id,
        wordRevisionId: revisionId,
        slotInstanceKey: entry.binding.slotInstanceKey,
        sourceTextHash: entry.binding.sourceTextHash,
        status: 'running',
      })
      const asset = await resolveAsset(prepared, importItemId, record)
      const audioAssetId = asset.id
      const bindingVersion = Math.max(0, ...slots.map(({ binding }) => binding.bindingVersion)) + 1
      if (current) {
        await tx
          .update(revisionAudioBindings)
          .set({ status: 'superseded' })
          .where(eq(revisionAudioBindings.id, current.binding.id))
      }
      await tx.insert(revisionAudioBindings).values(
        toInsertValues(revisionAudioBindings, entry.binding, {
          id: randomUUID(),
          wordRevisionId: revisionId,
          bindingVersion,
          status: 'active',
          audioAssetId,
          boundByTtsJobItemId: null,
          boundByTtsImportItemId: importItemId,
        }),
      )
      await tx
        .update(ttsImportItems)
        .set({
          status: 'succeeded',
          outcome: 'succeeded',
          resultCode: 'CONTENT_MIGRATED',
          mediaObjectKey: asset.objectKey,
          mediaSha256: asset.sha256,
          audioAssetId,
          completedAt: new Date(),
        })
        .where(eq(ttsImportItems.id, importItemId))
      itemCount += 1
      record((result) => {
        result.audio.bound += 1
        result.audio[current && !current.asset.objectDeletedAt ? 'replaced' : 'filled'] += 1
      })
      plan(current && !current.asset.objectDeletedAt ? 'replaced' : 'filled', prepared.asset.sha256)
      changedSlots.push({ revisionId, slotInstanceKey: entry.binding.slotInstanceKey })
    },
    async bindPronunciation(
      wordId: string,
      entry: ContentMigrationPronunciationEntry,
      reading: ReturnType<typeof readingFacts>,
    ) {
      const record = recordEntry(entry)
      const [word] = await lockPronunciationWords([wordId], tx)
      if (
        !word ||
        word.archivedAt ||
        stableGenerationHash(word.lemma) !== entry.binding.sourceTextHash
      ) {
        record((result) => {
          result.audio.sourceChanged += 1
        })
        return
      }
      const accent = entry.binding.accent
      const current = (await loadCurrentPronunciations([wordId], tx)).find(
        ({ binding }) => binding.accent === accent && binding.readingKey === reading.readingKey,
      )
      const plan = (disposition: MigrationAudioPlan['disposition'], incomingHash: string) => {
        if (!input.onGroupPlan) return
        context.plans.push({
          id: entry.binding.id,
          wordId: entry.binding.wordId,
          slot: pronunciationSlot(accent),
          disposition,
          incomingHash,
          previousAssetId: current?.asset.objectDeletedAt ? undefined : current?.asset.id,
          previousHash: current?.asset.sha256,
        })
      }
      const prepared = await prepare(entry, entry.packageObjectKey)
      if (unchanged(current, entry.binding.sourceTextHash, prepared.asset.sha256)) {
        plan('unchanged', prepared.asset.sha256)
        record((result) => {
          result.audio.unchanged += 1
        })
        return
      }
      const jobId = await ensureJob()
      const importItemId = randomUUID()
      const slotInstanceKey = pronunciationSlot(accent)
      const sourceTextHash = entry.binding.sourceTextHash
      await tx.insert(ttsImportItems).values({
        id: importItemId,
        ttsImportJobId: jobId,
        manifestItemId: entry.binding.id,
        wordId,
        ...reading,
        slotInstanceKey,
        sourceTextHash,
        status: 'running',
      })
      const asset = await resolveAsset(prepared, importItemId, record)
      await appendWordPronunciation(tx, current?.binding, {
        wordId,
        accent,
        ...reading,
        sourceTextHash,
        audioAssetId: asset.id,
        boundByTtsImportItemId: importItemId,
      })
      await tx
        .update(ttsImportItems)
        .set({
          status: 'succeeded',
          outcome: 'succeeded',
          resultCode: 'CONTENT_MIGRATED',
          mediaObjectKey: asset.objectKey,
          mediaSha256: asset.sha256,
          audioAssetId: asset.id,
          completedAt: new Date(),
        })
        .where(eq(ttsImportItems.id, importItemId))
      itemCount += 1
      record((result) => {
        result.audio.bound += 1
        result.audio[current && !current.asset.objectDeletedAt ? 'replaced' : 'filled'] += 1
      })
      plan(current && !current.asset.objectDeletedAt ? 'replaced' : 'filled', prepared.asset.sha256)
      changedSlots.push({ wordId, slotInstanceKey, readingKey: reading.readingKey })
    },
    async finish(): Promise<void> {
      await cancelQueuedAudio()
      if (!job) return
      await tx
        .update(ttsImportJobs)
        .set({ itemCount, succeededCount: itemCount, updatedAt: new Date() })
        .where(inArray(ttsImportJobs.id, [job.id]))
    },
  }
}
