import { JOB_LOCK_STALE_MS, startJobLockRenewal } from '@/lib/job-lock-renewal'
import { logger } from '@/lib/logger'
import type { ContentGenerationAdapter } from '@/modules/content/generation/adapter'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import type { ContentPackageV2 } from '@/modules/content/generation/content-package-v2'
import type { GeneratedContentOutput } from '@/modules/content/generation/contracts'
import { GenerationJobLeaseLostError } from '@/modules/content/generation/job-lease'
import type { ClaimedGenerationRun } from '@/modules/content/generation/repository'
import {
  GenerationExecutionLimitError,
  type GenerationStage,
  type GenerationUsageBaseline,
  runGenerationStages,
  type StageRunnerCallbacks,
  stableGenerationCallId,
} from '@/modules/content/generation/stage-runner'
import type { GenerationValidationError } from '@/modules/content/generation/validation'

export type ContentGenerationProcessorRepository = {
  claimNext(
    workerId: string,
    now: Date,
    generationRunId?: string,
  ): Promise<ClaimedGenerationRun | null>
  loadResumeState(claim: ClaimedGenerationRun): Promise<{
    content: GeneratedContentOutput | null
    recoveryBlockedStage?: GenerationStage
    previousUsage?: GenerationUsageBaseline
  }>
  renewLock(claim: ClaimedGenerationRun): Promise<boolean>
  createCallbacks(claim: ClaimedGenerationRun): StageRunnerCallbacks
  persistDraft(claim: ClaimedGenerationRun, packageValue: ContentPackageV2): Promise<unknown>
  fail(
    claim: ClaimedGenerationRun,
    failure: {
      stage: GenerationStage
      code: string
      message: string
      errors?: GenerationValidationError[]
    },
  ): Promise<void>
  reschedule(
    claim: ClaimedGenerationRun,
    failure: { stage: GenerationStage; code: string; message: string },
    availableAt: Date,
  ): Promise<void>
  /** Requeues a Run whose Provider could not be reached, without spending its attempt. */
  deferUnreachable(
    claim: ClaimedGenerationRun,
    failure: { stage: GenerationStage; code: string; message: string },
    now: Date,
  ): Promise<Date>
  interrupt(claim: ClaimedGenerationRun, availableAt: Date): Promise<'rescheduled' | 'failed'>
  cancel(
    claim: ClaimedGenerationRun,
    failure: { stage: GenerationStage; code: string; message: string },
  ): Promise<void>
}

async function loadDatabaseRepository(): Promise<ContentGenerationProcessorRepository> {
  const repository = await import('@/modules/content/generation/repository')
  return {
    claimNext: (workerId, now, generationRunId) =>
      repository.claimNextGenerationJob(workerId, now, JOB_LOCK_STALE_MS, generationRunId),
    renewLock: (claim) => repository.renewGenerationJobLock(claim),
    loadResumeState: repository.loadGenerationResumeState,
    createCallbacks: repository.createGenerationPersistenceCallbacks,
    persistDraft: repository.persistGeneratedDraft,
    fail: repository.failGenerationRun,
    reschedule: repository.rescheduleGenerationRun,
    deferUnreachable: repository.deferUnreachableGenerationRun,
    cancel: repository.cancelGenerationRun,
    interrupt: repository.interruptGenerationRun,
  }
}

export type ContentGenerationProcessorResult =
  | { status: 'idle' }
  | { status: 'succeeded' | 'failed' | 'rescheduled' | 'cancelled' | 'superseded'; runId: string }

function retryDelayMs(claim: ClaimedGenerationRun): number {
  const policy = claim.input.routingSnapshot.executionPolicy
  return Math.min(
    policy.retryBackoffMaxMs,
    2 ** Math.max(1, claim.attempt) * policy.retryBackoffBaseMs,
  )
}

export async function processNextContentGenerationJob(input: {
  workerId: string
  provider: ContentGenerationAdapter
  repository?: ContentGenerationProcessorRepository
  now?: Date
  signal?: AbortSignal
  /** Worker drain deadline; unlike an explicit cancellation, this is recoverable. */
  shutdownSignal?: AbortSignal
  generationRunId?: string
  /** Runs once the claim has marked the Run running, before any provider call. */
  onClaimed?: (runId: string) => Promise<void>
}): Promise<ContentGenerationProcessorResult> {
  if (input.shutdownSignal?.aborted) return { status: 'idle' }
  const repository = input.repository ?? (await loadDatabaseRepository())
  const now = input.now ?? new Date()
  const claim = await repository.claimNext(input.workerId, now, input.generationRunId)
  if (!claim) return { status: 'idle' }

  let activeStage: GenerationStage = 'content'
  let answeredCalls = 0
  const trackingProvider: ContentGenerationAdapter = {
    async generate(request, options) {
      activeStage = 'content'
      const result = await input.provider.generate(request, options)
      answeredCalls += 1
      return result
    },
  }

  const stopLockRenewal = startJobLockRenewal({
    renew: () => repository.renewLock(claim),
    context: { runId: claim.runId, jobId: claim.jobId, workerId: claim.workerId },
  })
  const interrupt = async () => {
    const status = await repository.interrupt(claim, new Date(Date.now() + retryDelayMs(claim)))
    return { status, runId: claim.runId }
  }
  try {
    await input.onClaimed?.(claim.runId)
    if (input.shutdownSignal?.aborted) return await interrupt()
    const resume = await repository.loadResumeState(claim)
    activeStage = 'content'
    if (claim.exhausted && !resume.content) {
      await repository.fail(claim, {
        stage: activeStage,
        code: 'JOB_ATTEMPTS_EXHAUSTED',
        message: 'Stale job reached its maximum attempts and cannot invoke the provider again',
      })
      return { status: 'failed', runId: claim.runId }
    }
    if (resume.recoveryBlockedStage) {
      await repository.fail(claim, {
        stage: resume.recoveryBlockedStage,
        code: 'PROVIDER_CALL_OUTCOME_UNKNOWN',
        message: 'Recovered provider call cannot be safely repeated without risking duplicate cost',
      })
      return { status: 'failed', runId: claim.runId }
    }
    const result = await runGenerationStages(claim.input, trackingProvider, {
      signal: input.signal,
      shutdownSignal: input.shutdownSignal,
      callbacks: repository.createCallbacks(claim),
      resumeContent: resume.content ?? undefined,
      previousUsage: resume.previousUsage,
      createCallId: (operation) =>
        stableGenerationCallId({ runId: claim.runId, attempt: claim.attempt, operation }),
    })
    if (result.status === 'failed') {
      const firstError = result.errors[0]
      await repository.fail(claim, {
        stage: result.stage,
        code: firstError?.code ?? 'VALIDATION_FAILED',
        message: firstError?.message ?? 'Content validation failed',
        errors: result.errors,
      })
      return { status: 'failed', runId: claim.runId }
    }

    if (input.signal?.aborted) {
      await repository.cancel(claim, {
        stage: activeStage,
        code: 'PROVIDER_CANCELLED',
        message: 'Content generation was cancelled before Draft persistence',
      })
      return { status: 'cancelled', runId: claim.runId }
    }
    await repository.persistDraft(claim, result.package)
    return { status: 'succeeded', runId: claim.runId }
  } catch (error) {
    try {
      if (error instanceof GenerationJobLeaseLostError)
        return { status: 'superseded', runId: claim.runId }
      if (input.shutdownSignal?.aborted) return await interrupt()
      if (error instanceof GenerationExecutionLimitError) {
        await repository.fail(claim, {
          stage: error.stage,
          code: error.code,
          message: error.message,
        })
        return { status: 'failed', runId: claim.runId }
      }
      if (!(error instanceof ProviderGenerationError)) {
        // An unexpected error is not retried automatically: a stale reclaim would resume the
        // same stored content and hit it again. Record it so the run leaves the running state.
        logger.error(
          { err: error, runId: claim.runId },
          'Content generation run failed unexpectedly',
        )
        await repository.fail(claim, {
          stage: activeStage,
          code: 'UNEXPECTED_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
        return { status: 'failed', runId: claim.runId }
      }
      const failure = {
        stage: activeStage,
        code: `PROVIDER_${error.category.toUpperCase()}`,
        message: error.message,
      }
      if (error.category === 'cancelled' || input.signal?.aborted) {
        await repository.cancel(claim, failure)
        return { status: 'cancelled', runId: claim.runId }
      }
      // Deferring only helps a Run that can start over. Once a call of this attempt was answered,
      // its unsaved candidate cannot be replayed without paying again, so the usual rules apply.
      if (error.unreachable && answeredCalls === 0) {
        await repository.deferUnreachable(
          claim,
          { stage: activeStage, code: 'PROVIDER_UNREACHABLE', message: error.message },
          new Date(),
        )
        return { status: 'rescheduled', runId: claim.runId }
      }
      if (error.retryable && claim.attempt < claim.maxAttempts) {
        const availableAt = new Date(now.getTime() + retryDelayMs(claim))
        await repository.reschedule(claim, failure, availableAt)
        return { status: 'rescheduled', runId: claim.runId }
      }
      await repository.fail(claim, failure)
      return { status: 'failed', runId: claim.runId }
    } catch (writeError) {
      if (writeError instanceof GenerationJobLeaseLostError)
        return { status: 'superseded', runId: claim.runId }
      throw writeError
    }
  } finally {
    stopLockRenewal()
  }
}
