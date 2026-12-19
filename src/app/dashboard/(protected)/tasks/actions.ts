'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  cancelGenerationRunByOperator,
  regenerateGenerationRunsWithNoteByOperator,
  repeatGenerationRunsByOperator,
  retryGenerationRunByOperator,
  retryGenerationRunsByOperator,
} from '@/modules/content/generation/batch-service'
import {
  continueStoppedGenerationRuns,
  pauseGenerationBatch,
} from '@/modules/content/generation/repetition-checkpoint'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'

export type TaskActionState = {
  success?: string
  /** Status word for a success without per-item results, such as 已暂停; 已完成 by default. */
  statusLabel?: string
  error?: string
  fieldErrors?: Record<string, string[]>
  jobId?: string
  runId?: string
  items?: Array<{ sourceRunId: string; runId?: string; error?: string }>
}

async function actor(): Promise<ContentActor> {
  const session = await requireAdminPermission({ generationConfig: ['write'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

function actionError(error: unknown): TaskActionState {
  unstable_rethrow(error)
  if (error instanceof ContentServiceError) {
    return { error: error.message, fieldErrors: error.fieldErrors }
  }
  return { error: '操作暂时不可用，请刷新后重试。' }
}

function refreshTasks() {
  revalidatePath('/dashboard/tasks')
}

export async function cancelProductionRunAction(runId: string): Promise<TaskActionState> {
  try {
    const run = await cancelGenerationRunByOperator(runId, await actor())
    refreshTasks()
    return { success: '任务已取消', runId: run.id }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

export async function retryProductionRunAction(input: {
  sourceRunId: string
  idempotencyKey: string
}): Promise<TaskActionState> {
  try {
    const run = await retryGenerationRunByOperator(input, await actor())
    refreshTasks()
    return {
      success: run.created ? '已创建重试任务，可在执行记录中查看' : '已恢复同一次重试任务',
      runId: run.runId,
      jobId: run.jobId,
    }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

export async function retryBatchFailedRunsAction(input: {
  sourceRunIds: string[]
  idempotencyKey: string
}): Promise<TaskActionState> {
  try {
    const items = await retryGenerationRunsByOperator(input, await actor())
    const succeeded = items.filter((item) => item.runId).length
    refreshTasks()
    return {
      items,
      ...(succeeded
        ? { success: `已提交 ${succeeded} 项重试，${items.length - succeeded} 项未提交` }
        : { error: '本次重试未提交，请查看各项原因。' }),
    }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

export async function regenerateRunsWithNoteAction(input: {
  sourceRunIds: string[]
  note: string
  idempotencyKey: string
}): Promise<TaskActionState> {
  try {
    const items = await regenerateGenerationRunsWithNoteByOperator(input, await actor())
    const succeeded = items.filter((item) => item.runId).length
    refreshTasks()
    return {
      items,
      ...(succeeded
        ? { success: `已提交 ${succeeded} 项重新生成，${items.length - succeeded} 项未提交` }
        : { error: '本次重新生成未提交，请查看各项原因。' }),
    }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

/** One task-center operation for a single run, selected runs or the current page. */
export async function repeatGenerationRunsAction(input: {
  sourceRunIds: string[]
  note?: string
  modelVersionId?: string
  idempotencyKey: string
}): Promise<TaskActionState> {
  try {
    const operator = await actor()
    const items = await repeatGenerationRunsByOperator(input, operator)
    const succeeded = items.filter((item) => item.runId).length
    refreshTasks()
    return {
      items,
      ...(succeeded
        ? {
            success: `已提交 ${succeeded} 项生成，${items.length - succeeded} 项未提交`,
          }
        : { error: '本次操作未提交，请查看各项原因。' }),
    }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

/** Stops the queued runs of a batch until an operator continues it (ADR 0110). */
export async function pauseGenerationBatchAction(input: {
  batchId: string
}): Promise<TaskActionState> {
  try {
    const { pausedRunCount } = await pauseGenerationBatch(input, await actor())
    refreshTasks()
    return { success: `${pausedRunCount} 个排队任务`, statusLabel: '已暂停' }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}

/** Requeues the runs the repetition checkpoint stopped or an operator paused (ADR 0110). */
export async function continueStoppedRunsAction(input: {
  batchId: string
  idempotencyKey: string
}): Promise<TaskActionState> {
  try {
    const items = await continueStoppedGenerationRuns(input, await actor())
    const submitted = items.filter((item) => item.runId).length
    refreshTasks()
    return {
      items,
      ...(submitted
        ? {
            success: `已重新排队 ${submitted} 项生成${items.length > submitted ? `，${items.length - submitted} 项未提交` : ''}`,
          }
        : { error: '本次继续生成未提交，请查看各项原因。' }),
    }
  } catch (error) {
    refreshTasks()
    return actionError(error)
  }
}
