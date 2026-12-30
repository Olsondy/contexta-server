import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db, sql } from '@/db/client'
import { contentTransferPackages, contentTransferRuns } from '@/db/schema'
import { logger } from '@/lib/logger'
import { exportArtifact } from '@/modules/content-transfer/artifacts'
import { exportSelectionSchema } from '@/modules/content-transfer/contracts'
import { discardIncompleteExport, exportRunScope } from '@/modules/content-transfer/repository'
import { getResourceStorageProvider } from '@/modules/object-storage'
import { writeContentMigrationArchive } from '../content-migration/archive'
import { exportContentMigrationPackage } from '../content-migration/export-package'

class ExportStopped extends Error {}

async function pack(runId: string) {
  const environment = getServerEnvironment().APP_ENV
  if (environment !== 'local' && environment !== 'test')
    throw new Error('Content export is unavailable')
  const [run] = await db
    .update(contentTransferRuns)
    .set({
      status: 'running',
      startedAt: new Date(),
      heartbeatAt: new Date(),
      progress: 5,
    })
    .where(
      and(
        eq(contentTransferRuns.id, runId),
        eq(contentTransferRuns.status, 'pending'),
        exportRunScope(environment),
      ),
    )
    .returning({ packageId: contentTransferRuns.packageId })
  if (!run) return
  const activeRun = and(
    eq(contentTransferRuns.id, runId),
    eq(contentTransferRuns.status, 'running'),
  )
  const artifact = exportArtifact(environment, run.packageId)
  const staging = join(artifact.directory, 'staging')
  let progress = 5
  let stopped = false
  let wordCount = 0
  let pendingHeartbeat: Promise<void> | undefined
  const timer = setInterval(() => {
    if (pendingHeartbeat) return
    pendingHeartbeat = db
      .update(contentTransferRuns)
      .set({ progress, heartbeatAt: new Date() })
      .where(activeRun)
      .returning({ id: contentTransferRuns.id })
      .then((rows) => {
        if (rows.length === 0) stopped = true
      })
      .catch((error: unknown) => {
        logger.error({ err: error, runId }, 'Unable to update content export heartbeat')
      })
      .finally(() => {
        pendingHeartbeat = undefined
      })
  }, 2_000)
  const checkLease = () => {
    if (stopped) throw new ExportStopped()
  }

  try {
    const [pkg] = await db
      .select()
      .from(contentTransferPackages)
      .where(eq(contentTransferPackages.id, run.packageId))
      .limit(1)
    if (!pkg) throw new Error('Content export package missing')
    const selection = exportSelectionSchema.parse(pkg.selection)
    const storage = await getResourceStorageProvider('content', db)
    await mkdir(staging, { mode: 0o700, recursive: true })
    const result = await exportContentMigrationPackage({
      database: db,
      storage,
      outputDirectory: staging,
      sourceEnvironment: environment,
      wordbookCodes: pkg.wordbooks.map((book) => book.code),
      statuses: selection.statuses,
      audioSlots: selection.audioSlots,
      skipAudio: selection.audioSlots.length === 0,
      skipMissingAudio: true,
      audioFormat: 'mp3',
      audioWorkerUrl: new URL(
        import.meta.url.endsWith('.ts')
          ? '../content-migration/audio-worker.ts'
          : '../content-migration/audio-worker.js',
        import.meta.url,
      ),
      onRevisionWordCount(count) {
        wordCount = count
      },
      onAudioProgress(completed, total) {
        checkLease()
        progress = total ? 20 + Math.floor((65 * completed) / total) : 85
      },
    })
    checkLease()
    if (result.revisions === 0) throw new Error('No matching content revisions at pack time')
    progress = 90
    const { sha256 } = await writeContentMigrationArchive(staging, artifact.archive)
    const { size } = await stat(artifact.archive)
    await rm(staging, { recursive: true, force: true })
    await rm(`${artifact.archive}.sha256`, { force: true })
    await db.transaction(async (tx) => {
      const [finished] = await tx
        .update(contentTransferRuns)
        .set({ status: 'succeeded', progress: 100, completedAt: new Date() })
        .where(activeRun)
        .returning({ id: contentTransferRuns.id })
      if (!finished) throw new ExportStopped()
      await tx
        .update(contentTransferPackages)
        .set({
          sha256,
          byteSize: size,
          summary: {
            // The source rows also contain members without a selected revision.
            wordCount,
            audioCount: result.audioObjects,
            missingAudioCount: result.missingAudio.length,
          },
        })
        .where(eq(contentTransferPackages.id, run.packageId))
    })
  } catch (error) {
    if (!(error instanceof ExportStopped)) {
      logger.error({ err: error, runId }, 'Content export packing failed')
      await db
        .update(contentTransferRuns)
        .set({
          status: 'failed',
          completedAt: new Date(),
          failureReason: '内容打包失败，请重试。',
        })
        .where(activeRun)
    }
    await discardIncompleteExport(environment, run.packageId)
  } finally {
    clearInterval(timer)
    await pendingHeartbeat
  }
}

function parentStopped() {
  // Web will reconcile this lease on restart. Keep successful artifacts immutable.
  process.exit(1)
}
process.once('disconnect', parentStopped)
try {
  await pack(z.uuid().parse(process.argv[2]))
} catch (error) {
  logger.error({ err: error }, 'Content export process stopped')
  process.exitCode = 1
} finally {
  await sql.end({ timeout: 5 })
  process.off('disconnect', parentStopped)
  if (process.connected) process.disconnect?.()
}
