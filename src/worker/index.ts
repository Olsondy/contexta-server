import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { getServerEnvironment } from '@/config/env'
import { getWorkerEnvironment } from '@/config/worker-env'
import { sql } from '@/db/client'
import { logger } from '@/lib/logger'
import { initializeBusinessCalendarRuntime } from '@/modules/business-calendar/runtime'
import { refreshGenerationBatchForRun } from '@/modules/content/generation/batch-service'
import { GovernedContentGenerationProvider } from '@/modules/content/generation/content-generation-provider'
import { runOutputCheckpoint } from '@/modules/content/generation/output-checkpoint'
import { processNextContentGenerationJob } from '@/modules/content/generation/processor'
import { runRepetitionCheckpoint } from '@/modules/content/generation/repetition-checkpoint'
import { backfillContentQuality } from '@/modules/content/quality/report-service'
import { processNextTtsBulkExportJob } from '@/modules/content/tts/export-service'
import { processNextTtsImportJob } from '@/modules/content/tts/import-processor'
import { processNextTtsJob } from '@/modules/content/tts/processor'
import { processNextTtsVoicePreparation } from '@/modules/content/tts/voice-preparation'
import { getPurchaseService } from '@/modules/purchases/production'
import { runWorkerLoop } from '@/worker/run-loop'
import { createWorkerShutdown, workerShutdownReason } from '@/worker/shutdown'

const serverEnv = getServerEnvironment()
const workerEnv = getWorkerEnvironment()
const instanceId = randomUUID()
const activeRuns = new Set<string>()
const workerLogger = logger.child({ instanceId, pid: process.pid, workerId: workerEnv.WORKER_ID })
let forceExitTimer: ReturnType<typeof setTimeout> | undefined
const shutdown = createWorkerShutdown({
  graceMs: workerEnv.WORKER_SHUTDOWN_GRACE_MS,
  onInterrupt(reason) {
    workerLogger.warn({ reason, runIds: [...activeRuns] }, 'Worker interrupting active work')
    // Leave abandoned locks for recovery if a processor cannot settle after abort.
    forceExitTimer = setTimeout(() => {
      workerLogger.error({ runIds: [...activeRuns] }, 'Worker forced exit after drain deadline')
      process.exit(1)
    }, 10_000)
    forceExitTimer.unref()
  },
})
const provider = new GovernedContentGenerationProvider()

async function runWorker() {
  await initializeBusinessCalendarRuntime()
  workerLogger.info(
    {
      workerId: workerEnv.WORKER_ID,
      appEnvironment: serverEnv.APP_ENV,
      pollIntervalMs: workerEnv.WORKER_POLL_INTERVAL_MS,
      concurrency: workerEnv.WORKER_CONCURRENCY,
    },
    'Contexta worker started',
  )

  const results = await Promise.allSettled(
    Array.from({ length: workerEnv.WORKER_CONCURRENCY }, (_, index) =>
      (() => {
        const workerId = `${workerEnv.WORKER_ID}:${instanceId}:${index + 1}`
        let nextProcessor = index % 7
        return runWorkerLoop({
          pollIntervalMs: workerEnv.WORKER_POLL_INTERVAL_MS,
          signal: shutdown.intakeSignal,
          processOnce: async () => {
            const processors = [
              async () => {
                const result = await processNextContentGenerationJob({
                  workerId,
                  provider,
                  shutdownSignal: shutdown.executionSignal,
                  // A claimed Run turns its queued Batch into an executing one.
                  onClaimed: async (runId) => {
                    activeRuns.add(runId)
                    await refreshGenerationBatchForRun(runId).catch((error: unknown) =>
                      workerLogger.warn(
                        { workerId, runId, err: error },
                        'Generation batch refresh failed',
                      ),
                    )
                  },
                })
                if (result.status !== 'idle') {
                  activeRuns.delete(result.runId)
                  await refreshGenerationBatchForRun(result.runId)
                }
                if (result.status === 'succeeded') {
                  // A failed checkpoint leaves the run as it is; the group's next one checks again.
                  await runRepetitionCheckpoint(result.runId)
                    .then((outcome) => {
                      if (outcome.status === 'stopped') {
                        workerLogger.warn(
                          {
                            workerId,
                            runId: result.runId,
                            checkpoint: outcome.checkpoint,
                            repetition: outcome.stop,
                            cancelledRunCount: outcome.cancelledRunIds.length,
                          },
                          'Repetition checkpoint stopped queued runs',
                        )
                      }
                    })
                    .catch((error: unknown) =>
                      workerLogger.warn(
                        { workerId, runId: result.runId, err: error },
                        'Repetition checkpoint failed',
                      ),
                    )
                }
                if (result.status === 'succeeded' || result.status === 'failed') {
                  await runOutputCheckpoint(result.runId)
                    .then((outcome) => {
                      if (outcome.status === 'stopped') {
                        workerLogger.warn(
                          {
                            workerId,
                            runId: result.runId,
                            output: outcome.stop,
                            cancelledRunCount: outcome.cancelledRunIds.length,
                          },
                          'Output checkpoint stopped queued runs',
                        )
                      }
                    })
                    .catch((error: unknown) =>
                      workerLogger.warn(
                        { workerId, runId: result.runId, err: error },
                        'Output checkpoint failed',
                      ),
                    )
                }
                return result
              },
              () => processNextTtsJob({ workerId, signal: shutdown.executionSignal }),
              () => processNextTtsBulkExportJob({ workerId }),
              () => processNextTtsImportJob({ workerId }),
              () => processNextTtsVoicePreparation({ signal: shutdown.executionSignal }),
              () => backfillContentQuality(),
              () => getPurchaseService().processNext(workerId, shutdown.executionSignal),
            ]
            const processorNames = [
              'content-generation',
              'tts',
              'tts-bulk-export',
              'tts-import',
              'tts-voice-preparation',
              'content-quality-backfill',
              'virtual-payment-reconciliation',
            ]
            for (let offset = 0; offset < processors.length; offset += 1) {
              if (shutdown.intakeSignal.aborted) return { status: 'idle' }
              const processorIndex = (nextProcessor + offset) % processors.length
              const result = await processors[processorIndex]?.()
              if (result && result.status !== 'idle') {
                const processor = processorNames[processorIndex] ?? ''
                // These two log their own outcome, with the reason when a job fails or retries.
                if (processor !== 'content-generation' && processor !== 'tts') {
                  const level =
                    result.status === 'failed'
                      ? 'error'
                      : result.status === 'rescheduled'
                        ? 'warn'
                        : 'info'
                  workerLogger[level]({ workerId, processor, ...result }, 'Worker job processed')
                }
                nextProcessor = (processorIndex + 1) % processors.length
                return result
              }
            }
            return { status: 'idle' }
          },
        }).catch((error: unknown) => {
          shutdown.request('Worker loop failed')
          throw error
        })
      })(),
    ),
  )

  const failure = results.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
  workerLogger.info({ workerId: workerEnv.WORKER_ID }, 'Contexta worker stopped')
}

function requestShutdown(signal: string) {
  workerLogger.info({ signal, runIds: [...activeRuns] }, 'Worker shutdown requested; draining')
  shutdown.request(signal)
}

process.on('SIGINT', requestShutdown)
process.on('SIGTERM', requestShutdown)
// Under the dev watcher the drain request arrives over IPC; the channel must not keep the process up.
process.channel?.unref()
process.on('message', (message: unknown) => {
  const reason = workerShutdownReason(message)
  if (reason) requestShutdown(reason)
})
// A watcher that dies leaves no one to stop this process, so drain instead of running orphaned.
process.once('disconnect', () => requestShutdown('Worker watcher disconnected'))

runWorker()
  .catch((error: unknown) => {
    workerLogger.fatal({ err: error }, 'Contexta worker crashed')
    process.exitCode = 1
    // Stop other slots if one loop failed; process exit leaves their locks recoverable.
    shutdown.request('Worker loop failed')
    shutdown.request('Worker loop failed')
  })
  .finally(async () => {
    shutdown.dispose()
    await sql.end({ timeout: 5 })
    clearTimeout(forceExitTimer)
  })
