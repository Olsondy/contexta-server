import { and, eq, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { db, sql } from '@/db/client'
import { contentTransferRuns } from '@/db/schema'
import { logger } from '@/lib/logger'

export class TransferStopped extends Error {}

export async function claimTransferRun(runId: string, scope: SQL | undefined) {
  const [run] = await db
    .update(contentTransferRuns)
    .set({ status: 'running', startedAt: new Date(), heartbeatAt: new Date(), progress: 5 })
    .where(and(eq(contentTransferRuns.id, runId), eq(contentTransferRuns.status, 'pending'), scope))
    .returning({ packageId: contentTransferRuns.packageId })
  if (!run) return null
  const activeRun = and(
    eq(contentTransferRuns.id, runId),
    eq(contentTransferRuns.status, 'running'),
  )
  let progress = 5
  let stopped = false
  let heartbeat: Promise<void> | undefined
  const timer = setInterval(() => {
    if (heartbeat) return
    heartbeat = db
      .update(contentTransferRuns)
      .set({ progress, heartbeatAt: new Date() })
      .where(activeRun)
      .returning({ id: contentTransferRuns.id })
      .then((rows) => {
        stopped = rows.length === 0
      })
      .catch((error: unknown) => {
        logger.error({ err: error, runId }, 'Unable to update content transfer heartbeat')
      })
      .finally(() => {
        heartbeat = undefined
      })
  }, 2_000)
  return {
    packageId: run.packageId,
    activeRun,
    setProgress(value: number) {
      if (stopped) throw new TransferStopped()
      progress = value
    },
    async close() {
      clearInterval(timer)
      await heartbeat
    },
  }
}

export async function runTransferProcess(run: (id: string) => Promise<void>) {
  const parentStopped = () => process.exit(1)
  process.once('disconnect', parentStopped)
  try {
    await run(z.uuid().parse(process.argv[2]))
  } catch (error) {
    logger.error({ err: error }, 'Content transfer process stopped')
    process.exitCode = 1
  } finally {
    await sql.end({ timeout: 5 })
    process.off('disconnect', parentStopped)
    if (process.connected) process.disconnect?.()
  }
}
