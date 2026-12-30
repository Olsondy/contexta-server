import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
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
import { getObjectStorageProvider } from '@/modules/object-storage'
import { ContentMigrationError, migrationFailureDiagnostic } from '../content-migration/failure'
import { importContentMigrationPackage } from '../content-migration/import-package'
import { checkTransferPackage } from './check-package'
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
    await mkdir(directory, { mode: 0o700, recursive: true })
    const { bavail, bsize } = await statfs(directory)
    if (bavail * bsize < record.size)
      throw new ContentMigrationError('服务器暂存空间不足，请释放空间后重新检查。')
    const archive = join(directory, 'package.ctxa')
    const object = await multipart.read(importObjectKey(environment, packageId))
    if (object.size !== record.size) {
      await object.stream.cancel()
      throw new ContentMigrationError('存储中的内容包长度与接收记录不一致。')
    }
    let bytes = 0
    const digest = createHash('sha256')
    const expectedSize = record.size
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        try {
          bytes += chunk.length
          if (bytes > expectedSize) throw new ContentMigrationError('内容包超过接收时的大小。')
          digest.update(chunk)
          run.setProgress(5 + Math.floor((30 * bytes) / expectedSize))
          callback(null, chunk)
        } catch (error) {
          callback(error as Error)
        }
      },
    })
    await pipeline(
      Readable.fromWeb(object.stream as NodeReadableStream<Uint8Array>),
      verify,
      createWriteStream(archive, { mode: 0o600 }),
    )
    if (bytes !== record.size) throw new ContentMigrationError('内容包下载不完整，请重新检查。')
    const sha256 = digest.digest('hex')
    if (record.recordedHash && record.recordedHash !== sha256)
      throw new ContentMigrationError('内容包整包校验不符，请重新上传。')
    checkedHash = sha256
    const { pkg, clips } = await checkTransferPackage(archive, (done, total) => {
      run.setProgress(35 + Math.floor((35 * done) / total))
    })
    run.setProgress(70)
    const books: Array<{ code: string; filename: string }> = []
    const report = await importContentMigrationPackage({
      database: db,
      adminEmail: record.admin.email,
      storage,
      package: pkg,
      dryRun: true,
      async onGroupPlan(plan, tx) {
        const preview = await buildPreviewBook(pkg.manifest, plan, tx)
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
