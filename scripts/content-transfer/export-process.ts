import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { contentTransferPackages, contentTransferRuns } from '@/db/schema'
import { logger } from '@/lib/logger'
import { exportArtifact } from '@/modules/content-transfer/artifacts'
import { exportSelectionSchema } from '@/modules/content-transfer/contracts'
import { interruptExpiredPushes } from '@/modules/content-transfer/push-runs'
import { discardIncompleteExport, exportRunScope } from '@/modules/content-transfer/repository'
import { getResourceStorageProvider } from '@/modules/object-storage'
import { ArchiveTooLargeError, writeContentMigrationArchive } from '../content-migration/archive'
import { exportContentMigrationPackage } from '../content-migration/export-package'

import { claimTransferRun, runTransferProcess, TransferStopped } from './run-process'
import { sendPush } from './send-push'

async function pack(runId: string) {
  const environment = getServerEnvironment().APP_ENV
  if (environment !== 'local' && environment !== 'test')
    throw new Error('Content export is unavailable')
  const run = await claimTransferRun(runId, exportRunScope(environment))
  if (!run) return
  const { activeRun } = run
  const artifact = exportArtifact(environment, run.packageId)
  const staging = join(artifact.directory, 'staging')
  let wordCount = 0
  let pushRunId: string | undefined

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
      sourceEnvironment: 'local',
      wordbookCodes: pkg.wordbooks.map((book) => book.code),
      statuses: selection.statuses,
      audioSlots: selection.audioSlots,
      skipAudio: selection.audioSlots.length === 0,
      skipMissingAudio: true,
      includeExpectedAudio: true,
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
        run.setProgress(total ? 20 + Math.floor((65 * completed) / total) : 85)
      },
    })
    if (result.revisions === 0) throw new Error('No matching content revisions at pack time')
    run.setProgress(90)
    const { sha256 } = await writeContentMigrationArchive(staging, artifact.archive)
    const { size } = await stat(artifact.archive)
    await rm(staging, { recursive: true, force: true })
    await rm(`${artifact.archive}.sha256`, { force: true })
    pushRunId = await db.transaction(async (tx) => {
      const [finished] = await tx
        .update(contentTransferRuns)
        .set({ status: 'succeeded', progress: 100, completedAt: new Date() })
        .where(activeRun)
        .returning({ id: contentTransferRuns.id })
      if (!finished) throw new TransferStopped()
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
      const [push] = await tx
        .update(contentTransferRuns)
        .set({ heartbeatAt: new Date() })
        .where(
          and(
            eq(contentTransferRuns.packageId, run.packageId),
            eq(contentTransferRuns.kind, 'push'),
            eq(contentTransferRuns.status, 'pending'),
          ),
        )
        .returning({ id: contentTransferRuns.id })
      return push?.id
    })
  } catch (error) {
    if (!(error instanceof TransferStopped)) {
      logger.error({ err: error, runId }, 'Content export packing failed')
      await db
        .update(contentTransferRuns)
        .set({
          status: 'failed',
          completedAt: new Date(),
          failureReason:
            error instanceof ArchiveTooLargeError ? error.message : '内容打包失败，请重试。',
        })
        .where(activeRun)
    }
    await discardIncompleteExport(environment, run.packageId)
    await interruptExpiredPushes(environment)
  } finally {
    await run.close()
  }
  if (pushRunId) await sendPush(pushRunId)
}

await runTransferProcess(pack)
