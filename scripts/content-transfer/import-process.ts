import { and, desc, eq, or, sql } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  contentTransferImportDetails,
  contentTransferPackages,
  contentTransferPreviews,
  contentTransferRuns,
  contentTransferUploads,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import type { ContentMigrationImportReport } from '@/modules/content-transfer/import-contracts'
import {
  activeImportFilter,
  discardCheckScratch,
  importScope,
  importScratch,
} from '@/modules/content-transfer/import-repository'
import type {
  ImportBookResult,
  ImportCounts,
  ImportRunData,
} from '@/modules/content-transfer/import-run-contracts'
import {
  finishImportRun,
  importRunScope,
  saveImportData,
} from '@/modules/content-transfer/import-run-repository'
import { importObjectKey } from '@/modules/content-transfer/multipart'
import { pushHashMismatchReason } from '@/modules/content-transfer/push-contracts'
import { getObjectStorageProvider, getResourceStorageProvider } from '@/modules/object-storage'
import { readContentMigrationArchive } from '../content-migration/archive'
import { type MigrationHandle, withMigrationImportSession } from '../content-migration/database'
import { ContentMigrationError, migrationFailureDiagnostic } from '../content-migration/failure'
import type { MigrationAudioPlan } from '../content-migration/group-plan'
import {
  groupImportManifest,
  importContentMigrationPackage,
  type MigrationGroup,
} from '../content-migration/import-package'
import { migrationTargetDigest, migrationTargetState } from '../content-migration/target-state'
import { downloadTransferArchive } from './download-archive'
import { claimTransferRun, runTransferProcess } from './run-process'

class ArchiveChanged extends ContentMigrationError {}

class PreviewChanged extends ContentMigrationError {
  constructor(book?: string) {
    super(`${book ? `${book}：` : ''}线上内容在预览后有变化，请重新对比。`)
  }
}

function counts(report: ContentMigrationImportReport): ImportCounts {
  return {
    words: report.words.inserted,
    review: report.review.inReview,
    added: report.revisions.inserted,
    updated: report.revisions.updated,
    matched: report.revisions.matched,
    skipped: report.revisions.skippedChanged,
    filled: report.audio.filled,
    replaced: report.audio.replaced,
    members: report.wordbookWords.inserted,
    conflicts: report.conflicts,
  }
}

type AudioChange = Pick<MigrationAudioPlan, 'id' | 'disposition' | 'previousHash'>
const audioChangeKey = ({ id, disposition, previousHash }: AudioChange) =>
  `${id}:${disposition}:${previousHash ?? ''}`

/** Every audio change the preview listed, in any wordbook: selecting fewer books moves a shared one. */
async function previewedAudioChanges(tx: MigrationHandle, packageId: string) {
  const changes = await tx.execute<AudioChange>(sql`
    select distinct clip->>'id' as id, clip->>'disposition' as disposition,
      clip->>'previousHash' as "previousHash"
    from ${contentTransferPreviews},
      jsonb_array_elements(${contentTransferPreviews.preview}->'words') word,
      jsonb_array_elements(word->'audio') clip
    where ${contentTransferPreviews.packageId} = ${packageId}`)
  return new Set(changes.map(audioChangeKey))
}

async function currentAdmin(tx: MigrationHandle, actorId: string, lock = false) {
  const query = tx
    .select({ email: adminUsers.email, banned: adminUsers.banned, role: adminUsers.role })
    .from(adminUsers)
    .where(eq(adminUsers.id, actorId))
  const [actor] = await (lock ? query.for('share') : query)
  if (
    !actor ||
    actor.banned ||
    !contentTransferAccess(getServerEnvironment().APP_ENV, actor.role).canImport
  )
    throw new ContentMigrationError('执行者已失去内容导入权限，请由管理员重新开始。')
  return actor.email
}

async function importPackage(runId: string) {
  const environment = getServerEnvironment().APP_ENV
  if (environment === 'local') throw new Error('Content import unavailable')
  const run = await claimTransferRun(
    runId,
    or(importRunScope(environment, 'plan'), importRunScope(environment, 'import')),
  )
  if (!run) return
  const { packageId } = run
  const [details] = await db
    .select({ kind: contentTransferRuns.kind, detail: contentTransferImportDetails })
    .from(contentTransferRuns)
    .innerJoin(
      contentTransferImportDetails,
      eq(contentTransferImportDetails.runId, contentTransferRuns.id),
    )
    .where(eq(contentTransferRuns.id, runId))
  if (!details || (details.kind !== 'plan' && details.kind !== 'import')) {
    await run.close()
    throw new Error('Invalid import run')
  }
  const {
    kind,
    detail: { actorId, data },
  } = details
  const directory = importScratch(environment, runId, 'imports')
  try {
    await withMigrationImportSession(db, async (session) => {
      const [record] = await session.database
        .select({
          size: contentTransferPackages.byteSize,
          sha256: contentTransferPackages.sha256,
          storageBackend: contentTransferUploads.storageBackend,
        })
        .from(contentTransferPackages)
        .innerJoin(contentTransferUploads, eq(contentTransferUploads.packageId, packageId))
        .where(
          and(
            eq(contentTransferPackages.id, packageId),
            importScope(environment),
            activeImportFilter(),
          ),
        )
      if (!record?.size || record.sha256 !== data.sha256)
        throw new ContentMigrationError('内容包已过期或校验信息已变更，请重新检查。')
      const [latestCheck] = await session.database
        .select({ id: contentTransferRuns.id, status: contentTransferRuns.status })
        .from(contentTransferRuns)
        .where(
          and(eq(contentTransferRuns.packageId, packageId), eq(contentTransferRuns.kind, 'check')),
        )
        .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
        .limit(1)
      if (latestCheck?.status !== 'succeeded' || latestCheck.id !== data.checkId)
        throw new PreviewChanged()
      const email = await currentAdmin(session.database, actorId)
      const transfer = getObjectStorageProvider(record.storageBackend).multipartTransfer
      if (!transfer) throw new ContentMigrationError('暂时无法读取内容包，请重试。')
      if (kind === 'import') await saveImportData(db, runId, { ...data, stage: 'verify' })
      const { archive, sha256 } = await downloadTransferArchive(
        directory,
        transfer,
        importObjectKey(environment, packageId),
        record.size,
        (fraction) => run.setProgress(5 + Math.floor(25 * fraction)),
      )
      if (sha256 !== data.sha256) throw new ArchiveChanged(pushHashMismatchReason)
      const pkg = await readContentMigrationArchive(archive)
      if (pkg.manifest.sourceEnvironment !== 'local')
        throw new ContentMigrationError('只能接收从本地导出的内容包。')
      const storage = await getResourceStorageProvider('content', session.database)
      const selection = new Map(
        data.selection.map(({ code, forceRevisionIds }) => [
          code || null,
          new Set(forceRevisionIds),
        ]),
      )
      const input = { database: db, adminEmail: email, package: pkg, storage }

      if (kind === 'plan') {
        const previews = await session.database
          .select({
            code: contentTransferPreviews.bookCode,
            name: sql<string>`${contentTransferPreviews.preview}->>'name'`,
            target: sql<string | null>`${contentTransferPreviews.preview}->>'targetDigest'`,
            own: sql<string | null>`${contentTransferPreviews.preview}->>'ownDigest'`,
          })
          .from(contentTransferPreviews)
          .where(eq(contentTransferPreviews.packageId, packageId))
        const expected = new Map(previews.map((book) => [book.code, book]))
        const baselines = new Map<string, string>()
        const sharedChanged = new Set<string>()
        const prepared: ImportBookResult[] = []
        await importContentMigrationPackage(
          {
            ...input,
            dryRun: true,
            async onBaseline(groups, tx) {
              for (const group of groups) {
                const code = group.wordbookCode ?? ''
                const book = expected.get(code)
                const target = await migrationTargetState(tx, group)
                if (!book?.target) throw new PreviewChanged(book?.name)
                if (book.target !== target.digest) {
                  if (book.own !== target.ownDigest || selection.get(group.wordbookCode)?.size)
                    throw new PreviewChanged(book.name)
                  sharedChanged.add(code)
                }
                baselines.set(code, target.digest)
              }
            },
            async onGroupPlan(plan, tx) {
              const code = plan.wordbookCode ?? ''
              if (!sharedChanged.has(code)) return
              // Another import changed shared audio. Go on only if nothing beyond the preview is written.
              const previewed = await previewedAudioChanges(tx, packageId)
              if (
                plan.audio.some(
                  (clip) =>
                    clip.disposition !== 'unchanged' && !previewed.has(audioChangeKey(clip)),
                )
              )
                throw new PreviewChanged(expected.get(code)?.name)
            },
            dashboard: {
              runId,
              actorId,
              selection,
              async afterGroup(group, report) {
                const code = group.wordbookCode ?? ''
                const book = expected.get(code)
                const targetDigest = baselines.get(code)
                if (!book || !targetDigest) throw new PreviewChanged(book?.name)
                prepared.push({
                  code,
                  name: book.name,
                  targetDigest,
                  expected: counts(report),
                })
                run.setProgress(30 + Math.floor((60 * prepared.length) / selection.size))
              },
            },
          },
          session,
        )
        const totals = prepared
          .map(({ expected }) => expected)
          .reduce((total, next) => ({
            words: total.words + next.words,
            review: total.review + next.review,
            added: total.added + next.added,
            updated: total.updated + next.updated,
            matched: total.matched + next.matched,
            skipped: total.skipped + next.skipped,
            filled: total.filled + next.filled,
            replaced: total.replaced + next.replaced,
            members: total.members + next.members,
            conflicts: [...new Set([...total.conflicts, ...next.conflicts])],
          }))
        await saveImportData(session.database, runId, { ...data, totals, books: prepared })
      } else {
        await executeSelection(runId, data, actorId, run, input, selection, session)
      }
      await session.transaction((tx) => finishImportRun(tx, runId, kind, 'succeeded'))
    })
  } catch (error) {
    const diagnostic = migrationFailureDiagnostic(error)
    logger.error({ runId, ...diagnostic }, 'Content import did not finish')
    const needsPreview = error instanceof PreviewChanged || diagnostic.code === '40001'
    const reason =
      error instanceof ContentMigrationError
        ? error.message
        : needsPreview
          ? '线上内容在导入时发生变化，请重新对比。'
          : '导入处理失败，请重试。'
    await db.transaction(async (tx) => {
      if (kind === 'plan' && needsPreview)
        await saveImportData(tx, runId, { ...data, needsPreview })
      await finishImportRun(
        tx,
        runId,
        kind,
        'failed',
        reason.slice(0, 1500),
        needsPreview,
        error instanceof ArchiveChanged,
      )
    })
  } finally {
    await run.close()
    await discardCheckScratch(environment, runId, 'imports')
  }
}

async function executeSelection(
  runId: string,
  data: ImportRunData,
  actorId: string,
  run: NonNullable<Awaited<ReturnType<typeof claimTransferRun>>>,
  input: Pick<
    Parameters<typeof importContentMigrationPackage>[0],
    'database' | 'adminEmail' | 'package' | 'storage'
  >,
  selection: Map<string | null, Set<string>>,
  session: Parameters<typeof importContentMigrationPackage>[1],
) {
  for (const book of data.books) if (book.actual) selection.delete(book.code || null)
  const groups = new Map(
    groupImportManifest(input.package.manifest).map((group) => [group.wordbookCode ?? '', group]),
  )
  let admissible: Array<{ book: ImportBookResult; group: MigrationGroup }> = []
  await importContentMigrationPackage(
    {
      ...input,
      dashboard: {
        runId,
        actorId,
        selection,
        async starting(group) {
          data.currentBook = group.wordbookCode ?? ''
          data.stage = 'write'
          const done = data.books.filter((book) => book.actual).length
          run.setProgress(30 + Math.floor((65 * done) / data.books.length))
          await saveImportData(db, runId, data)
        },
        async beforeGroup(group, tx) {
          await currentAdmin(tx, actorId, true)
          const [available] = await tx
            .select({ id: contentTransferUploads.packageId })
            .from(contentTransferUploads)
            .where(and(eq(contentTransferUploads.packageId, run.packageId), activeImportFilter()))
          if (!available) throw new ContentMigrationError('内容包已过期，请重新上传。')
          admissible = []
          for (const book of data.books) {
            if (book.actual || book.failure) continue
            const pending = groups.get(book.code)
            if (!pending) throw new PreviewChanged(book.name)
            if (book.targetDigest === (await migrationTargetDigest(tx, pending))) {
              admissible.push({ book, group: pending })
            } else if (book.code === (group.wordbookCode ?? '')) {
              throw new PreviewChanged(book.name)
            }
          }
        },
        async afterGroup(group, report, tx) {
          for (const next of admissible) {
            if (next.book.code === (group.wordbookCode ?? '')) next.book.actual = counts(report)
            // Only advance a baseline that matched before our own transaction made changes.
            else next.book.targetDigest = await migrationTargetDigest(tx, next.group)
          }
          data.currentBook = undefined
          await saveImportData(tx, runId, data)
        },
      },
    },
    session,
  )
}

await runTransferProcess(importPackage)
