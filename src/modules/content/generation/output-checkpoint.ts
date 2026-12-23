import { asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  contentQualityReports,
  generationBatches,
  generationProviderCalls,
  generationRuns,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction, systemAuditActor } from '@/modules/audit/service'
import { refreshGenerationBatchStatus } from '@/modules/content/generation/batch-service'
import {
  cancelQueuedRuns,
  isOutputStopped,
  isResumableStop,
  OUTPUT_STOP_CODE,
} from '@/modules/content/generation/repetition-checkpoint'

/**
 * Generation-time output checkpoint (ADR 0122). A model that silently gets worse shows up as
 * unreadable replies, repairs and low grades. Once too many of a purpose group's latest words went
 * wrong, its queued runs are cancelled the way the repetition checkpoint cancels them.
 */

export const OUTPUT_CHECKPOINT_WINDOW = 10
export const OUTPUT_CHECKPOINT_BAD_LIMIT = 4

const LOW_GRADES: readonly string[] = ['C', 'D', 'F']

export type OutputStop = {
  badCount: number
  sampleCount: number
  /** Average reasoning tokens per call; null when the Provider does not report them. */
  averageReasoningTokens: number | null
}

export type OutputCheckpointOutcome =
  | { status: 'skipped' | 'passed' }
  | { status: 'stopped'; stop: OutputStop; cancelledRunIds: string[] }

type CheckedRun = Pick<
  typeof generationRuns.$inferSelect,
  | 'id'
  | 'status'
  | 'createdAt'
  | 'startedAt'
  | 'completedAt'
  | 'lastError'
  | 'wordRevisionId'
  | 'retryOfGenerationRunId'
>

/** The model answered but the answer was rejected; timeouts and lost workers judge nothing. */
function outputRejected(run: Pick<CheckedRun, 'status' | 'lastError'>): boolean {
  const errors = run.lastError?.errors
  return run.status === 'failed' && Array.isArray(errors) && errors.length > 0
}

/**
 * The latest judged runs of a group. Runs started before the group's last output stop was
 * continued are left out: the operator continued because the model recovered, so neither the old
 * failures nor retries that tried it in between may stop the group again.
 */
export function outputWindowOf<Run extends CheckedRun>(runs: readonly Run[]): Run[] {
  const stopped = runs.filter(isOutputStopped)
  const stoppedIds = new Set(stopped.map((run) => run.id))
  const cutoff = Math.max(
    0,
    ...stopped.map((run) => run.completedAt?.getTime() ?? 0),
    ...runs
      .filter((run) => stoppedIds.has(run.retryOfGenerationRunId ?? ''))
      .map((run) => run.createdAt.getTime()),
  )
  return runs
    .filter(
      (run) =>
        (run.status === 'succeeded' || outputRejected(run)) &&
        (run.startedAt ?? run.completedAt ?? new Date(0)).getTime() > cutoff,
    )
    .sort(
      (left, right) =>
        (right.completedAt?.getTime() ?? 0) - (left.completedAt?.getTime() ?? 0) ||
        right.id.localeCompare(left.id),
    )
    .slice(0, OUTPUT_CHECKPOINT_WINDOW)
}

async function judgeWindow(tx: DbTransaction, runs: readonly CheckedRun[]): Promise<OutputStop> {
  const calls = await tx
    .select({
      runId: generationProviderCalls.generationRunId,
      operation: generationProviderCalls.operation,
      reasoningTokens: generationProviderCalls.reasoningTokens,
    })
    .from(generationProviderCalls)
    .where(
      inArray(
        generationProviderCalls.generationRunId,
        runs.map((run) => run.id),
      ),
    )
  const revisionIds = runs.flatMap((run) => run.wordRevisionId ?? [])
  const reports = revisionIds.length
    ? await tx
        .select({
          revisionId: contentQualityReports.wordRevisionId,
          grade: contentQualityReports.grade,
        })
        .from(contentQualityReports)
        .where(inArray(contentQualityReports.wordRevisionId, revisionIds))
        .orderBy(asc(contentQualityReports.createdAt), asc(contentQualityReports.id))
    : []
  // The first report grades what the model wrote; later ones may follow an operator's edits.
  const grades = new Map<string, string>()
  for (const report of reports) {
    if (!grades.has(report.revisionId)) grades.set(report.revisionId, report.grade)
  }
  const repaired = new Set(
    calls.flatMap((call) => (call.operation === 'content_repair' ? (call.runId ?? []) : [])),
  )
  const reasoning = calls.flatMap((call) => call.reasoningTokens ?? [])
  return {
    badCount: runs.filter(
      (run) =>
        run.status === 'failed' ||
        repaired.has(run.id) ||
        LOW_GRADES.includes(grades.get(run.wordRevisionId ?? '') ?? ''),
    ).length,
    sampleCount: runs.length,
    averageReasoningTokens: reasoning.length
      ? Math.round(reasoning.reduce((sum, value) => sum + value, 0) / reasoning.length)
      : null,
  }
}

/** Runs after every finished content run. Errors are the caller's to log; the next run checks again. */
export async function runOutputCheckpoint(runId: string): Promise<OutputCheckpointOutcome> {
  const [run] = await db
    .select({
      status: generationRuns.status,
      batchPurposeId: generationRuns.batchPurposeId,
      batchId: generationRuns.generationBatchId,
      originBatchId: generationRuns.originGenerationBatchId,
    })
    .from(generationRuns)
    .where(eq(generationRuns.id, runId))
    .limit(1)
  const batchId = run?.batchId ?? run?.originBatchId
  if (!run || !batchId || (run.status !== 'succeeded' && run.status !== 'failed')) {
    return { status: 'skipped' }
  }
  const { batchPurposeId } = run
  const outcome = await db.transaction(async (tx): Promise<OutputCheckpointOutcome> => {
    // Batch status refresh takes the same lock, so concurrent checkpoints cancel once.
    await tx
      .select({ id: generationBatches.id })
      .from(generationBatches)
      .where(eq(generationBatches.id, batchId))
      .for('update')
    const groupRuns = await tx
      .select({
        id: generationRuns.id,
        status: generationRuns.status,
        createdAt: generationRuns.createdAt,
        startedAt: generationRuns.startedAt,
        completedAt: generationRuns.completedAt,
        lastError: generationRuns.lastError,
        wordRevisionId: generationRuns.wordRevisionId,
        retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
      })
      .from(generationRuns)
      .where(eq(generationRuns.batchPurposeId, batchPurposeId))
    const window = outputWindowOf(groupRuns)
    if (window.length < OUTPUT_CHECKPOINT_BAD_LIMIT) return { status: 'passed' }
    const stop = await judgeWindow(tx, window)
    if (stop.badCount < OUTPUT_CHECKPOINT_BAD_LIMIT) return { status: 'passed' }
    const cancelled = await cancelQueuedRuns(
      tx,
      eq(generationRuns.batchPurposeId, batchPurposeId),
      groupRuns.filter(isResumableStop).map((item) => item.id),
      { code: OUTPUT_STOP_CODE, message: 'Stopped by the output checkpoint', output: stop },
    )
    if (cancelled.length === 0) return { status: 'passed' }
    await appendAuditLog(
      systemAuditActor,
      {
        action: 'generation_batch.output_stopped',
        targetType: 'generation_batch',
        targetId: batchId,
        metadata: { batchPurposeId, output: stop, cancelledRunCount: cancelled.length },
      },
      tx,
    )
    return { status: 'stopped', stop, cancelledRunIds: cancelled.map((item) => item.id) }
  })
  if (outcome.status === 'stopped') await refreshGenerationBatchStatus(batchId)
  return outcome
}

export type OutputStopSummary = {
  batchPurposeId: string
  stop: OutputStop
  stoppedCount: number
}

/** Output stops nobody has continued yet, per purpose group. */
export function summarizeOutputStops(
  runs: ReadonlyArray<
    Pick<
      typeof generationRuns.$inferSelect,
      'id' | 'status' | 'lastError' | 'retryOfGenerationRunId' | 'batchPurposeId'
    >
  >,
): OutputStopSummary[] {
  const retried = new Set(runs.flatMap((run) => run.retryOfGenerationRunId ?? []))
  const groups = new Map<string, OutputStopSummary>()
  for (const run of runs) {
    if (!isOutputStopped(run) || retried.has(run.id)) continue
    const stop = run.lastError?.output as OutputStop | undefined
    if (!stop || typeof stop.badCount !== 'number') continue
    const current = groups.get(run.batchPurposeId)
    groups.set(run.batchPurposeId, {
      batchPurposeId: run.batchPurposeId,
      stop: current?.stop ?? stop,
      stoppedCount: (current?.stoppedCount ?? 0) + 1,
    })
  }
  return [...groups.values()]
}
