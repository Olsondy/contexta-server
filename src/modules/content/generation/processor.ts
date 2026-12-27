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

type GenerationFailure = Parameters<ContentGenerationProcessorRepository['fail']>[1]

/**
 * Validation messages can quote generated text, so those failures log only codes and field paths.
 * Other failure messages are written by our own code and safe to print.
 */
function failureLogFields(failure: GenerationFailure) {
  return {
    stage: failure.stage,
    code: failure.code,
    ...(failure.errors
      ? {
          issueCount: failure.errors.length,
          issues: failure.errors.slice(0, 5).map(({ code, path }) => ({ code, path })),
        }
      : { reason: failure.message }),
  }
}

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

  const startedAt = Date.now()
  const runContext = {
    runId: claim.runId,
    jobId: claim.jobId,
    workerId: claim.workerId,
    word: claim.input.word.normalizedLemma,
    attempt: claim.attempt,
    maxAttempts: claim.maxAttempts,
  }
  const outcomeContext = () => ({ ...runContext, durationMs: Date.now() - startedAt })
  logger.info(runContext, 'Content generation started')
  const fail = async (failure: GenerationFailure) => {
    await repository.fail(claim, failure)
    logger.error({ ...outcomeContext(), ...failureLogFields(failure) }, 'Content generation failed')
    return { status: 'failed' as const, runId: claim.runId }
  }
  const cancel = async (failure: GenerationFailure) => {
    await repository.cancel(claim, failure)
    logger.info(
      { ...outcomeContext(), ...failureLogFields(failure) },
      'Content generation cancelled',
    )
    return { status: 'cancelled' as const, runId: claim.runId }
  }
  const rescheduled = (failure: GenerationFailure, retryAt: Date) => {
    logger.warn(
      { ...outcomeContext(), ...failureLogFields(failure), retryAt: retryAt.toISOString() },
      'Content generation will retry',
    )
    return { status: 'rescheduled' as const, runId: claim.runId }
  }
  const superseded = () => {
    logger.warn(outcomeContext(), 'Content generation lost its job to another Worker')
    return { status: 'superseded' as const, runId: claim.runId }
  }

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
    const retryAt = new Date(Date.now() + retryDelayMs(claim))
    const status = await repository.interrupt(claim, retryAt)
    if (status === 'failed') {
      logger.error(outcomeContext(), 'Content generation interrupted on its last attempt')
    } else {
      logger.warn(
        { ...outcomeContext(), retryAt: retryAt.toISOString() },
        'Content generation interrupted and will resume',
      )
    }
    return { status, runId: claim.runId }
  }
  try {
    await input.onClaimed?.(claim.runId)
    if (input.shutdownSignal?.aborted) return await interrupt()
    const resume = await repository.loadResumeState(claim)
    activeStage = 'content'
    if (claim.exhausted && !resume.content) {
      return await fail({
        stage: activeStage,
        code: 'JOB_ATTEMPTS_EXHAUSTED',
        message: 'Stale job reached its maximum attempts and cannot invoke the provider again',
      })
    }
    if (resume.recoveryBlockedStage) {
      return await fail({
        stage: resume.recoveryBlockedStage,
        code: 'PROVIDER_CALL_OUTCOME_UNKNOWN',
        message: 'Recovered provider call cannot be safely repeated without risking duplicate cost',
      })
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
      return await fail({
        stage: result.stage,
        code: firstError?.code ?? 'VALIDATION_FAILED',
        message: firstError?.message ?? 'Content validation failed',
        errors: result.errors,
      })
    }

    if (input.signal?.aborted) {
      return await cancel({
        stage: activeStage,
        code: 'PROVIDER_CANCELLED',
        message: 'Content generation was cancelled before Draft persistence',
      })
    }
    await repository.persistDraft(claim, result.package)
    logger.info(outcomeContext(), 'Content generation succeeded')
    return { status: 'succeeded', runId: claim.runId }
  } catch (error) {
    try {
      if (error instanceof GenerationJobLeaseLostError) return superseded()
      if (input.shutdownSignal?.aborted) return await interrupt()
      if (error instanceof GenerationExecutionLimitError) {
        return await fail({ stage: error.stage, code: error.code, message: error.message })
      }
      if (!(error instanceof ProviderGenerationError)) {
        // An unexpected error is not retried automatically: a stale reclaim would resume the
        // same stored content and hit it again. Record it so the run leaves the running state.
        logger.error(
          { ...outcomeContext(), err: error },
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
        return await cancel(failure)
      }
      // Deferring only helps a Run that can start over. Once a call of this attempt was answered,
      // its unsaved candidate cannot be replayed without paying again, so the usual rules apply.
      if (error.unreachable && answeredCalls === 0) {
        const unreachable = { ...failure, code: 'PROVIDER_UNREACHABLE' }
        return rescheduled(
          unreachable,
          await repository.deferUnreachable(claim, unreachable, new Date()),
        )
      }
      if (error.retryable && claim.attempt < claim.maxAttempts) {
        const availableAt = new Date(now.getTime() + retryDelayMs(claim))
        await repository.reschedule(claim, failure, availableAt)
        return rescheduled(failure, availableAt)
      }
      return await fail(failure)
    } catch (writeError) {
      if (writeError instanceof GenerationJobLeaseLostError) return superseded()
      throw writeError
    }
  } finally {
    stopLockRenewal()
  }
}
