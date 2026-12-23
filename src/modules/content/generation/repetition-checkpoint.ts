import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  backgroundJobs,
  generationBatches,
  generationRuns,
  revisionContentModules,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction, systemAuditActor } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  cancelGenerationRunInTransaction,
  refreshGenerationBatchStatus,
  retryGenerationRunByOperator,
} from '@/modules/content/generation/batch-service'
import {
  inspectRepetition,
  type RepetitionStop,
  repetitionInputOf,
  repetitionStopOf,
} from '@/modules/content/quality/repetition'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'

/**
 * Generation-time repetition checkpoint (ADR 0110). Every eighth word of a batch purpose group to
 * succeed compares the group's generated content; past the stop threshold, the group's queued
 * runs are cancelled so a collapsing wordbook stops costing model calls. An operator can stop a
 * batch's queued runs the same way by pausing it; continue requeues both kinds of stop.
 */

export const REPETITION_CHECKPOINT_INTERVAL = 8
export const REPETITION_STOP_CODE = 'REPETITION_GUARD_STOPPED'
export const OPERATOR_PAUSE_CODE = 'OPERATOR_PAUSED'
export const OUTPUT_STOP_CODE = 'OUTPUT_GUARD_STOPPED'

type GroupRun = Pick<
  typeof generationRuns.$inferSelect,
  | 'id'
  | 'wordId'
  | 'status'
  | 'completedAt'
  | 'retryOfGenerationRunId'
  | 'wordRevisionId'
  | 'lastError'
>

export type RepetitionCheckpointOutcome =
  | { status: 'skipped' }
  | { status: 'passed'; checkpoint: number }
  | { status: 'stopped'; checkpoint: number; stop: RepetitionStop; cancelledRunIds: string[] }

export function isRepetitionStopped(run: Pick<GroupRun, 'status' | 'lastError'>): boolean {
  return run.status === 'cancelled' && run.lastError?.code === REPETITION_STOP_CODE
}

export function isOperatorPaused(run: Pick<GroupRun, 'status' | 'lastError'>): boolean {
  return run.status === 'cancelled' && run.lastError?.code === OPERATOR_PAUSE_CODE
}

/** Stopped by the output checkpoint (ADR 0122). */
export function isOutputStopped(run: Pick<GroupRun, 'status' | 'lastError'>): boolean {
  return run.status === 'cancelled' && run.lastError?.code === OUTPUT_STOP_CODE
}

/** Any stop that continue requeues. */
export function isResumableStop(run: Pick<GroupRun, 'status' | 'lastError'>): boolean {
  return isRepetitionStopped(run) || isOutputStopped(run) || isOperatorPaused(run)
}

/** Continuing these judged nothing about repetition, so a later stop may cancel their retries. */
function isPausedOrOutputStopped(run: Pick<GroupRun, 'status' | 'lastError'>): boolean {
  return isOperatorPaused(run) || isOutputStopped(run)
}

/**
 * Cancels the queued runs a stop applies to: a task's own first attempt, or the plain retry that
 * continued a stopped one. Retries and regenerations an operator asked for keep running.
 */
export async function cancelQueuedRuns(
  tx: DbTransaction,
  scope: SQL | undefined,
  continuedRunIds: readonly string[],
  reason: { code: string; message: string } & Record<string, unknown>,
) {
  const queued = await tx
    .select({ run: generationRuns, job: backgroundJobs })
    .from(generationRuns)
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .where(
      and(
        scope,
        eq(generationRuns.status, 'pending'),
        continuedRunIds.length
          ? or(
              isNull(generationRuns.retryOfGenerationRunId),
              inArray(generationRuns.retryOfGenerationRunId, [...continuedRunIds]),
            )
          : isNull(generationRuns.retryOfGenerationRunId),
        or(eq(backgroundJobs.status, 'pending'), eq(backgroundJobs.status, 'running')),
      ),
    )
    .for('update', { of: backgroundJobs })
  const cancelled: Array<{ id: string; batchPurposeId: string }> = []
  for (const row of queued) {
    const result = await cancelGenerationRunInTransaction(tx, row, reason)
    if (result) cancelled.push({ id: result.id, batchPurposeId: result.batchPurposeId })
  }
  return cancelled
}

const completedFirst = (left: GroupRun, right: GroupRun) =>
  (left.completedAt?.getTime() ?? 0) - (right.completedAt?.getTime() ?? 0) ||
  left.id.localeCompare(right.id)

/**
 * The checkpoint a finished run owns: the run must be its word's first success, and that success
 * must be the 8th, 16th… of the group in completion order. Ranking by completion, rather than
 * counting at the moment a worker finishes, keeps concurrent finishes from skipping a checkpoint.
 */
export function checkpointOwnedBy(runs: readonly GroupRun[], runId: string): number | null {
  const firstSuccess = new Map<string, GroupRun>()
  for (const run of [...runs].filter((item) => item.status === 'succeeded').sort(completedFirst)) {
    if (!firstSuccess.has(run.wordId)) firstSuccess.set(run.wordId, run)
  }
  const ranked = [...firstSuccess.values()].sort(completedFirst)
  const rank = ranked.findIndex((run) => run.id === runId) + 1
  return rank > 0 && rank % REPETITION_CHECKPOINT_INTERVAL === 0 ? rank : null
}

/** An operator who continued a stopped group has judged it; later checkpoints do not stop it again. */
export function groupWasContinued(runs: readonly GroupRun[]): boolean {
  const stopped = new Set(runs.filter(isRepetitionStopped).map((run) => run.id))
  return runs.some((run) => run.retryOfGenerationRunId && stopped.has(run.retryOfGenerationRunId))
}

/** Latest successful revision of every word in the group. */
function sampleRevisionIds(runs: readonly GroupRun[]): string[] {
  const latest = new Map<string, GroupRun>()
  for (const run of [...runs].filter((item) => item.status === 'succeeded').sort(completedFirst)) {
    latest.set(run.wordId, run)
  }
  return [...latest.values()].flatMap((run) => (run.wordRevisionId ? [run.wordRevisionId] : []))
}

async function loadGroupRuns(batchPurposeId: string): Promise<GroupRun[]> {
  return db
    .select({
      id: generationRuns.id,
      wordId: generationRuns.wordId,
      status: generationRuns.status,
      completedAt: generationRuns.completedAt,
      retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
      wordRevisionId: generationRuns.wordRevisionId,
      lastError: generationRuns.lastError,
    })
    .from(generationRuns)
    .where(eq(generationRuns.batchPurposeId, batchPurposeId))
}

/**
 * Runs after a content generation run finishes. Errors are the caller's to log; they never change
 * the run, and the next checkpoint of the group checks again.
 */
export async function runRepetitionCheckpoint(runId: string): Promise<RepetitionCheckpointOutcome> {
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
  if (run?.status !== 'succeeded' || !batchId) {
    return { status: 'skipped' }
  }
  const groupRuns = await loadGroupRuns(run.batchPurposeId)
  const checkpoint = checkpointOwnedBy(groupRuns, runId)
  if (checkpoint === null || groupWasContinued(groupRuns)) return { status: 'skipped' }

  const revisionIds = sampleRevisionIds(groupRuns)
  const moduleRows = revisionIds.length
    ? await db
        .select({
          wordRevisionId: revisionContentModules.wordRevisionId,
          moduleType: revisionContentModules.moduleType,
          payload: revisionContentModules.payload,
        })
        .from(revisionContentModules)
        .where(inArray(revisionContentModules.wordRevisionId, revisionIds))
    : []
  const stop = repetitionStopOf(
    inspectRepetition(
      revisionIds.map((revisionId) =>
        repetitionInputOf(moduleRows.filter((row) => row.wordRevisionId === revisionId)),
      ),
    ),
  )
  if (!stop) return { status: 'passed', checkpoint }

  const batchPurposeId = run.batchPurposeId
  const cancelledRunIds = await db.transaction(async (tx) => {
    // Batch status refresh takes the same lock, so concurrent checkpoints cancel once.
    await tx
      .select({ id: generationBatches.id })
      .from(generationBatches)
      .where(eq(generationBatches.id, batchId))
      .for('update')
    const cancelled = (
      await cancelQueuedRuns(
        tx,
        eq(generationRuns.batchPurposeId, batchPurposeId),
        groupRuns.filter(isPausedOrOutputStopped).map((item) => item.id),
        {
          code: REPETITION_STOP_CODE,
          message: 'Stopped by the repetition checkpoint',
          checkpoint,
          repetition: stop,
        },
      )
    ).map((item) => item.id)
    if (cancelled.length > 0) {
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'generation_batch.repetition_stopped',
          targetType: 'generation_batch',
          targetId: batchId,
          metadata: {
            batchPurposeId,
            checkpoint,
            repetition: stop,
            cancelledRunCount: cancelled.length,
          },
        },
        tx,
      )
    }
    return cancelled
  })
  if (cancelledRunIds.length === 0) return { status: 'passed', checkpoint }
  await refreshGenerationBatchStatus(batchId)
  return { status: 'stopped', checkpoint, stop, cancelledRunIds }
}

export type RepetitionStopSummary = {
  batchPurposeId: string
  stop: RepetitionStop
  stoppedCount: number
  continued: boolean
}

/** Repetition stops of a batch's purpose groups, read from the runs the checkpoint cancelled. */
export function summarizeRepetitionStops(
  runs: ReadonlyArray<
    Pick<GroupRun, 'id' | 'status' | 'lastError' | 'retryOfGenerationRunId'> & {
      batchPurposeId: string
    }
  >,
): RepetitionStopSummary[] {
  const groups = new Map<string, RepetitionStopSummary>()
  const retried = new Set(runs.flatMap((run) => run.retryOfGenerationRunId ?? []))
  for (const run of runs) {
    if (!isRepetitionStopped(run)) continue
    const stop = run.lastError?.repetition as RepetitionStop | undefined
    if (!stop || typeof stop.value !== 'number') continue
    const current = groups.get(run.batchPurposeId)
    groups.set(run.batchPurposeId, {
      batchPurposeId: run.batchPurposeId,
      stop: current?.stop ?? stop,
      stoppedCount: (current?.stoppedCount ?? 0) + 1,
      continued: (current?.continued ?? false) || retried.has(run.id),
    })
  }
  return [...groups.values()]
}

function assertCanStopOrContinue(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { generationConfig: ['write'] })) {
    throw new ContentServiceError(
      '只有管理员可以确认、取消或重试生成任务',
      'INSUFFICIENT_PERMISSION',
    )
  }
}

function batchAttempts(batchId: string) {
  return or(
    eq(generationRuns.generationBatchId, batchId),
    eq(generationRuns.originGenerationBatchId, batchId),
  )
}

/** Paused runs of a batch that nobody has continued yet. */
export function countPausedRuns(
  runs: ReadonlyArray<Pick<GroupRun, 'id' | 'status' | 'lastError' | 'retryOfGenerationRunId'>>,
): number {
  const retried = new Set(runs.flatMap((run) => run.retryOfGenerationRunId ?? []))
  return runs.filter((run) => isOperatorPaused(run) && !retried.has(run.id)).length
}

/**
 * Stops a batch's queued runs on an operator's request, the way the checkpoint stops a group.
 * Running runs finish; continue requeues the paused ones.
 */
export async function pauseGenerationBatch(rawInput: unknown, actor: ContentActor) {
  assertCanStopOrContinue(actor)
  const parsed = z.strictObject({ batchId: z.uuid() }).safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('暂停参数不正确', 'VALIDATION_FAILED')
  const { batchId } = parsed.data
  const cancelled = await db.transaction(async (tx) => {
    const [batch] = await tx
      .select({ id: generationBatches.id })
      .from(generationBatches)
      .where(eq(generationBatches.id, batchId))
      .for('update')
    if (!batch) throw new ContentServiceError('生成批次不存在', 'NOT_FOUND')
    const paused = await tx
      .select({
        id: generationRuns.id,
        status: generationRuns.status,
        lastError: generationRuns.lastError,
      })
      .from(generationRuns)
      .where(batchAttempts(batchId))
    const result = await cancelQueuedRuns(
      tx,
      batchAttempts(batchId),
      paused.filter(isResumableStop).map((run) => run.id),
      { code: OPERATOR_PAUSE_CODE, message: 'Paused by an administrator' },
    )
    if (result.length === 0) throw new ContentServiceError('没有排队中的任务', 'INVALID_STATE')
    const groups = new Map<string, number>()
    for (const run of result)
      groups.set(run.batchPurposeId, (groups.get(run.batchPurposeId) ?? 0) + 1)
    await appendAuditLog(
      actor,
      {
        action: 'generation_batch.operator_paused',
        targetType: 'generation_batch',
        targetId: batchId,
        metadata: {
          pausedRunCount: result.length,
          groups: [...groups].map(([batchPurposeId, count]) => ({ batchPurposeId, count })),
        },
      },
      tx,
    )
    return result
  })
  await refreshGenerationBatchStatus(batchId)
  return { pausedRunCount: cancelled.length }
}

const continueInputSchema = z.strictObject({
  batchId: z.uuid(),
  idempotencyKey: z.uuid(),
})

/**
 * Requeues every run a checkpoint stopped or an operator paused in a batch, with the frozen
 * prompt and model. Continuing a repetition stop turns the checkpoint off for that purpose group;
 * continuing an output stop or a pause does not. Runs an operator cancelled one by one stay cancelled.
 */
export async function continueStoppedGenerationRuns(rawInput: unknown, actor: ContentActor) {
  assertCanStopOrContinue(actor)
  const parsed = continueInputSchema.safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('继续生成参数不正确', 'VALIDATION_FAILED')
  const { batchId, idempotencyKey } = parsed.data
  const batchRuns = await db
    .select({
      id: generationRuns.id,
      batchPurposeId: generationRuns.batchPurposeId,
      status: generationRuns.status,
      lastError: generationRuns.lastError,
      retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
    })
    .from(generationRuns)
    .where(batchAttempts(batchId))
  const retried = new Set(batchRuns.flatMap((run) => run.retryOfGenerationRunId ?? []))
  const stopped = batchRuns.filter((run) => isResumableStop(run) && !retried.has(run.id))
  if (stopped.length === 0) {
    throw new ContentServiceError('没有已停止或已暂停的任务', 'INVALID_STATE')
  }
  const items: Array<{ sourceRunId: string; runId?: string; error?: string }> = []
  for (const run of stopped) {
    try {
      const retry = await retryGenerationRunByOperator(
        { sourceRunId: run.id, idempotencyKey: `${idempotencyKey}:${run.id}` },
        actor,
      )
      items.push({ sourceRunId: run.id, runId: retry.runId })
    } catch (error) {
      items.push({
        sourceRunId: run.id,
        error:
          error instanceof ContentServiceError ? error.message : '重试暂时不可用，请稍后再试。',
      })
    }
  }
  const kinds = [
    { action: 'generation_batch.repetition_continued', matches: isRepetitionStopped },
    { action: 'generation_batch.output_continued', matches: isOutputStopped },
    { action: 'generation_batch.operator_continued', matches: isOperatorPaused },
  ] as const
  for (const { action, matches } of kinds) {
    for (const batchPurposeId of new Set(
      stopped.filter(matches).map((run) => run.batchPurposeId),
    )) {
      const groupItems = items.filter((item) =>
        stopped.some(
          (run) =>
            run.id === item.sourceRunId && run.batchPurposeId === batchPurposeId && matches(run),
        ),
      )
      await appendAuditLog(
        { adminUserId: actor.adminUserId, requestId: actor.requestId },
        {
          action,
          targetType: 'generation_batch',
          targetId: batchId,
          metadata: {
            batchPurposeId,
            requeuedRunCount: groupItems.filter((item) => item.runId).length,
            failedRunCount: groupItems.filter((item) => item.error).length,
          },
        },
      )
    }
  }
  return items
}
