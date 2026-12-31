import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  contentTransferPackages,
  contentTransferPreviews,
  contentTransferRuns,
  contentTransferUploads,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import type { PreviewBook } from '@/modules/content-transfer/import-contracts'
import {
  activeImportFilter,
  checkRunScope,
  discardCheckScratch,
  importScope,
  importScratch,
} from '@/modules/content-transfer/import-repository'
import { importObjectKey } from '@/modules/content-transfer/multipart'
import { pushHashMismatchReason } from '@/modules/content-transfer/push-contracts'
import { getObjectStorageProvider } from '@/modules/object-storage'
import { ContentMigrationError, migrationFailureDiagnostic } from '../content-migration/failure'
import { importContentMigrationPackage } from '../content-migration/import-package'
import { migrationTargetState } from '../content-migration/target-state'
import { checkTransferPackage } from './check-package'
import { downloadTransferArchive } from './download-archive'
import { buildPreviewBook } from './preview-details'
import { claimTransferRun, runTransferProcess, TransferStopped } from './run-process'

async function check(runId: string) {
  const environment = getServerEnvironment().APP_ENV
  if (environment === 'local') throw new Error('Content import unavailable')
  const run = await claimTransferRun(runId, checkRunScope(environment))
  if (!run) return
  const { packageId, activeRun } = run
  let checkedHash: string | undefined
  try {
    const [record] = await db
      .select({
        size: contentTransferPackages.byteSize,
        recordedHash: contentTransferPackages.sha256,
        storageBackend: contentTransferUploads.storageBackend,
        receivedAt: contentTransferUploads.receivedAt,
        admin: { email: adminUsers.email, role: adminUsers.role, banned: adminUsers.banned },
      })
      .from(contentTransferPackages)
      .innerJoin(
        contentTransferUploads,
        eq(contentTransferUploads.packageId, contentTransferPackages.id),
      )
      .innerJoin(adminUsers, eq(adminUsers.id, contentTransferPackages.requestedByAdminUserId))
      .where(
        and(
          importScope(environment),
          activeImportFilter(),
          eq(contentTransferPackages.id, packageId),
        ),
      )
    if (!record?.size || !record.receivedAt)
      throw new ContentMigrationError('内容包未接收完整或已过期。')
    if (record.admin.banned || !contentTransferAccess(environment, record.admin.role).canImport)
      throw new ContentMigrationError('上传者已失去内容导入权限，请由管理员重新上传。')
    const storage = getObjectStorageProvider(record.storageBackend)
    const multipart = storage.multipartTransfer
    if (!multipart) throw new ContentMigrationError('存储暂时不可用，请重新检查。')
    const directory = importScratch(environment, runId)
    const { archive, sha256 } = await downloadTransferArchive(
      directory,
      multipart,
      importObjectKey(environment, packageId),
      record.size,
      (fraction) => run.setProgress(5 + Math.floor(30 * fraction)),
    )
    if (record.recordedHash && record.recordedHash !== sha256)
      throw new ContentMigrationError(pushHashMismatchReason)
    checkedHash = sha256
    const { pkg, clips } = await checkTransferPackage(archive, (done, total) => {
      run.setProgress(35 + Math.floor((35 * done) / total))
    })
    run.setProgress(70)
    const books: Array<{ code: string; filename: string }> = []
    const targets = new Map<string | null, Awaited<ReturnType<typeof migrationTargetState>>>()
    const report = await importContentMigrationPackage({
      database: db,
      adminEmail: record.admin.email,
      storage,
      package: pkg,
      dryRun: true,
      async onBaseline(groups, tx) {
        for (const group of groups)
          targets.set(group.wordbookCode, await migrationTargetState(tx, group))
      },
      async onGroupPlan(plan, tx) {
        const target = targets.get(plan.wordbookCode)
        const preview = {
          ...(await buildPreviewBook(pkg.manifest, plan, tx)),
          targetDigest: target?.digest,
          ownDigest: target?.ownDigest,
        }
        const filename = join(directory, `preview-${books.length}.json`)
        await writeFile(filename, JSON.stringify(preview), { mode: 0o600 })
        books.push({ code: preview.code, filename })
        run.setProgress(
          Math.min(95, 70 + Math.floor((25 * books.length) / (pkg.manifest.wordbooks.length + 1))),
        )
      },
    })
    const snapshots = pkg.manifest.wordbooks.map((book) => ({
      id: book.id,
      name: String(book.name),
      code: book.code,
      wordCount: pkg.manifest.wordbookWords.filter((member) => member.wordbookId === book.id)
        .length,
    }))
    await db.transaction(async (tx) => {
      const [finished] = await tx
        .update(contentTransferRuns)
        .set({ status: 'succeeded', progress: 100, completedAt: new Date() })
        .where(activeRun)
        .returning({ id: contentTransferRuns.id })
      if (!finished) throw new TransferStopped()
      await tx
        .update(contentTransferPackages)
        .set({ sha256, wordbooks: snapshots })
        .where(eq(contentTransferPackages.id, packageId))
      await tx
        .update(contentTransferUploads)
        .set({
          sourceEnvironment: pkg.manifest.sourceEnvironment,
          exportedAt: new Date(pkg.manifest.exportedAt),
          report: { ...report, ttsImportJobId: null, ttsImportJobIds: [] },
          clips,
        })
        .where(eq(contentTransferUploads.packageId, packageId))
      await tx
        .delete(contentTransferPreviews)
        .where(eq(contentTransferPreviews.packageId, packageId))
      for (const [position, book] of books.entries()) {
        const preview = JSON.parse(await readFile(book.filename, 'utf8')) as PreviewBook
        await tx
          .insert(contentTransferPreviews)
          .values({ packageId, bookCode: book.code, position, preview })
      }
    })
  } catch (error) {
    if (!(error instanceof TransferStopped)) {
      logger.error({ runId, ...migrationFailureDiagnostic(error) }, 'Content package check failed')
      await db.transaction(async (tx) => {
        const [failed] = await tx
          .update(contentTransferRuns)
          .set({
            status: 'failed',
            completedAt: new Date(),
            failureReason:
              error instanceof ContentMigrationError
                ? error.message.slice(0, 1500)
                : '无法校验内容包字段或目标环境暂时不可用，请重新检查。',
          })
          .where(activeRun)
          .returning({ id: contentTransferRuns.id })
        if (failed && checkedHash)
          await tx
            .update(contentTransferPackages)
            .set({ sha256: checkedHash })
            .where(eq(contentTransferPackages.id, packageId))
      })
    }
  } finally {
    await run.close()
    await discardCheckScratch(environment, runId)
  }
}

await runTransferProcess(check)
