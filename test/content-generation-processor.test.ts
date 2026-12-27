import { describe, expect, it, vi } from 'vitest'
import { JOB_LOCK_RENEW_INTERVAL_MS } from '@/lib/job-lock-renewal'
import { logger } from '@/lib/logger'
import {
  type ContentGenerationAdapter,
  type ProviderGenerateOptions,
  ProviderGenerationError,
  type ProviderGenerationRequest,
  type ProviderGenerationResult,
} from '@/modules/content/generation/adapter'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import {
  type ContentGenerationProcessorRepository,
  processNextContentGenerationJob,
} from '@/modules/content/generation/processor'
import { validGenerationInput } from './fixtures/generation-input'

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

const inputSnapshot = validGenerationInput

function fakeRepository(
  attempt = 1,
  exhausted = false,
): ContentGenerationProcessorRepository & {
  state: string
  failureCode: string | null
  persistedQuestionCount: number
  nextAvailableAt: Date | null
  renewals: number
  deferrals: number
} {
  const claim = {
    runId: '00000000-0000-4000-8000-000000000010',
    jobId: '00000000-0000-4000-8000-000000000011',
    workerId: 'test-worker',
    attempt,
    maxAttempts: 3,
    exhausted,
    input: inputSnapshot(),
  }
  return {
    state: 'pending',
    failureCode: null,
    persistedQuestionCount: 0,
    nextAvailableAt: null,
    renewals: 0,
    deferrals: 0,
    async claimNext() {
      this.state = 'running'
      return claim
    },
    async renewLock() {
      this.renewals += 1
      return true
    },
    async loadResumeState() {
      return { content: null }
    },
    createCallbacks() {
      return {}
    },
    async persistDraft(_claim, packageValue) {
      this.state = 'succeeded'
      this.persistedQuestionCount =
        packageValue.modules.find((module) => module.moduleType === 'practice-set')?.payload
          .questions.length ?? 0
    },
    async fail(_claim, failure) {
      this.state = 'failed'
      this.failureCode = failure.code
    },
    async reschedule(_claim, _failure, availableAt) {
      this.state = 'pending'
      this.nextAvailableAt = availableAt
    },
    async deferUnreachable(_claim, failure, now) {
      this.state = 'pending'
      this.failureCode = failure.code
      this.deferrals += 1
      this.nextAvailableAt = new Date(now.getTime() + 30_000)
      return this.nextAvailableAt
    },
    async interrupt(_claim, availableAt) {
      this.state = attempt < 3 ? 'pending' : 'failed'
      this.failureCode = attempt < 3 ? 'WORKER_INTERRUPTED' : 'JOB_ATTEMPTS_EXHAUSTED'
      this.nextAvailableAt = availableAt
      return attempt < 3 ? 'rescheduled' : 'failed'
    },
    async cancel() {
      this.state = 'cancelled'
    },
  }
}

class ThrowingProvider implements ContentGenerationAdapter {
  constructor(private readonly error: ProviderGenerationError) {}

  async generate(
    _request: ProviderGenerationRequest,
    _options: ProviderGenerateOptions,
  ): Promise<ProviderGenerationResult> {
    throw this.error
  }
}

describe('content generation job processor', () => {
  it('returns idle without invoking a provider when no job is claimable', async () => {
    const repository = fakeRepository()
    repository.claimNext = async () => null

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
    })

    expect(result).toEqual({ status: 'idle' })
    expect(repository.state).toBe('pending')
  })

  it('persists one complete package on success', async () => {
    const repository = fakeRepository()

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
    })

    expect(result).toMatchObject({ status: 'succeeded' })
    expect(repository.state).toBe('succeeded')
    expect(repository.persistedQuestionCount).toBe(10)
  })

  it('keeps renewing the job lock while a slow run is still executing', async () => {
    vi.useFakeTimers()
    try {
      const repository = fakeRepository()
      const mock = new MockAgentContentGenerationProvider()
      let release: () => void = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const slowProvider: ContentGenerationAdapter = {
        async generate(request, options) {
          await gate
          return mock.generate(request, options)
        },
      }

      const running = processNextContentGenerationJob({
        workerId: 'test-worker',
        provider: slowProvider,
        repository,
      })
      await vi.advanceTimersByTimeAsync(6 * JOB_LOCK_RENEW_INTERVAL_MS)
      release()
      const result = await running
      const renewalsWhileRunning = repository.renewals
      await vi.advanceTimersByTimeAsync(3 * JOB_LOCK_RENEW_INTERVAL_MS)

      expect(result).toMatchObject({ status: 'succeeded' })
      expect(renewalsWhileRunning).toBe(6)
      expect(repository.renewals).toBe(renewalsWhileRunning)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails the run instead of leaving it running when an unexpected error is thrown', async () => {
    const repository = fakeRepository()
    repository.persistDraft = async () => {
      throw new TypeError('unexpected persistence defect')
    }

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(repository.state).toBe('failed')
    expect(repository.failureCode).toBe('UNEXPECTED_ERROR')
  })

  it('passes every validation error and its field path through terminal failure', async () => {
    const repository = fakeRepository()
    const failure = vi.spyOn(repository, 'fail')
    const mock = new MockAgentContentGenerationProvider()
    const generate = vi.fn(
      async (request: ProviderGenerationRequest, options: ProviderGenerateOptions) => ({
        ...(await mock.generate(request, options)),
        value: { schemaVersion: 'generated-content.v1', lexical: 'invalid', exercise: 'invalid' },
      }),
    )

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: { generate },
      repository,
    })

    expect(result.status).toBe('failed')
    expect(generate).toHaveBeenCalledTimes(2)
    expect(failure).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        code: 'SCHEMA_INVALID',
        errors: [
          expect.objectContaining({ code: 'SCHEMA_INVALID', path: 'lexical' }),
          expect.objectContaining({ code: 'SCHEMA_INVALID', path: 'exercise' }),
        ],
      }),
    )
    expect(repository.persistedQuestionCount).toBe(0)
    // Validation messages may quote generated text, so the log keeps only codes and paths.
    const [fields] = vi.mocked(logger.error).mock.lastCall ?? []
    expect(fields).toMatchObject({
      code: 'SCHEMA_INVALID',
      issueCount: 2,
      issues: [
        { code: 'SCHEMA_INVALID', path: 'lexical' },
        { code: 'SCHEMA_INVALID', path: 'exercise' },
      ],
    })
    expect(JSON.stringify(fields)).not.toMatch(/"(message|reason)"/)
  })

  it('reschedules a retryable provider failure with bounded backoff', async () => {
    const repository = fakeRepository(1)
    const now = new Date('2026-08-22T00:00:00.000Z')

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new ThrowingProvider(
        new ProviderGenerationError({
          message: 'temporarily unavailable',
          category: 'unavailable',
          retryable: true,
        }),
      ),
      repository,
      now,
    })

    expect(result).toMatchObject({ status: 'rescheduled' })
    expect(repository.state).toBe('pending')
    expect(repository.nextAvailableAt?.toISOString()).toBe('2026-08-22T00:00:02.000Z')
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        code: 'PROVIDER_UNAVAILABLE',
        reason: 'temporarily unavailable',
        attempt: 1,
        maxAttempts: 3,
        retryAt: '2026-08-22T00:00:02.000Z',
      }),
      'Content generation will retry',
    )
  })

  it('fails terminally when a retryable error reaches the maximum job attempt', async () => {
    const repository = fakeRepository(3)

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new ThrowingProvider(
        new ProviderGenerationError({
          message: 'still unavailable',
          category: 'unavailable',
          retryable: true,
        }),
      ),
      repository,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(repository.state).toBe('failed')
    expect(logger.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PROVIDER_UNAVAILABLE', reason: 'still unavailable' }),
      'Content generation failed',
    )
  })

  it.each([1, 3])(
    'defers an unreachable Provider without spending the attempt (attempt %s)',
    async (attempt) => {
      const repository = fakeRepository(attempt)

      const result = await processNextContentGenerationJob({
        workerId: 'test-worker',
        provider: new ThrowingProvider(
          new ProviderGenerationError({
            message: 'Content generation Provider cannot be reached',
            category: 'unavailable',
            retryable: true,
            unreachable: true,
          }),
        ),
        repository,
      })

      expect(result).toMatchObject({ status: 'rescheduled' })
      expect(repository.state).toBe('pending')
      expect(repository.failureCode).toBe('PROVIDER_UNREACHABLE')
      expect(repository.deferrals).toBe(1)
    },
  )

  it('keeps the attempt rules for a Provider that answered with an outage', async () => {
    const repository = fakeRepository(3)

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new ThrowingProvider(
        new ProviderGenerationError({
          message: 'upstream returned 503',
          category: 'unavailable',
          retryable: true,
        }),
      ),
      repository,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(repository.deferrals).toBe(0)
  })

  it.each([1, 3])(
    'recovers a shutdown interruption within attempt limits (attempt %s)',
    async (attempt) => {
      const repository = fakeRepository(attempt)
      const shutdown = new AbortController()
      const provider = {
        async generate() {
          shutdown.abort()
          throw new DOMException('Aborted', 'AbortError')
        },
      }
      const result = await processNextContentGenerationJob({
        workerId: 'test-worker',
        repository,
        provider,
        shutdownSignal: shutdown.signal,
      })
      expect(result.status).toBe(attempt < 3 ? 'rescheduled' : 'failed')
      expect(repository.state).toBe(attempt < 3 ? 'pending' : 'failed')
      expect(repository.persistedQuestionCount).toBe(0)
    },
  )

  it('does not claim after the shutdown deadline', async () => {
    const repository = fakeRepository()
    const shutdown = new AbortController()
    shutdown.abort()
    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      repository,
      provider: new MockAgentContentGenerationProvider(),
      shutdownSignal: shutdown.signal,
    })
    expect(result.status).toBe('idle')
    expect(repository.state).toBe('pending')
  })

  it('persists a completed valid result even when the drain deadline just elapsed', async () => {
    const repository = fakeRepository()
    const shutdown = new AbortController()
    const mock = new MockAgentContentGenerationProvider()
    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      repository,
      provider: {
        async generate(request, options) {
          const result = await mock.generate(request, options)
          shutdown.abort()
          return result
        },
      },
      shutdownSignal: shutdown.signal,
    })
    expect(result.status).toBe('succeeded')
    expect(repository.persistedQuestionCount).toBe(10)
  })

  it('marks cancellation and never persists a Draft', async () => {
    const repository = fakeRepository()
    const controller = new AbortController()
    controller.abort()

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
      signal: controller.signal,
    })

    expect(result).toMatchObject({ status: 'cancelled' })
    expect(repository.state).toBe('cancelled')
    expect(repository.persistedQuestionCount).toBe(0)
  })

  it('terminally fails a stale job recovered after its final allowed attempt', async () => {
    const repository = fakeRepository(3, true)

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(repository.state).toBe('failed')
    expect(repository.persistedQuestionCount).toBe(0)
  })

  it('does not repeat a provider call whose recovered outcome is unresolved', async () => {
    const repository = fakeRepository(2)
    repository.loadResumeState = async () => ({
      content: null,
      recoveryBlockedStage: 'content',
    })

    const result = await processNextContentGenerationJob({
      workerId: 'test-worker',
      provider: new MockAgentContentGenerationProvider(),
      repository,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(repository.failureCode).toBe('PROVIDER_CALL_OUTCOME_UNKNOWN')
    expect(repository.persistedQuestionCount).toBe(0)
  })
})
