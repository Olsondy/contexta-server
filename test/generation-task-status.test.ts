import { describe, expect, it } from 'vitest'
import {
  countGenerationAttempts,
  deriveGenerationBatchStatus,
  type GenerationRunStatus,
  type GenerationTaskAttempt,
  summarizeGenerationTasks,
} from '@/modules/content/generation/production-contracts'

type Step = `${'first' | 'retry' | 'regen'}:${GenerationRunStatus}`

function attempts(tasks: Record<string, Step[]>): GenerationTaskAttempt[] {
  return Object.entries(tasks).flatMap(([wordId, steps]) =>
    steps.map((step, index) => {
      const [kind, status] = step.split(':') as ['first' | 'retry' | 'regen', GenerationRunStatus]
      return {
        id: `${wordId}-${index}`,
        batchPurposeId: 'purpose-1',
        wordId,
        status,
        createdAt: new Date(Date.UTC(2026, 9, 20, 10, index)),
        retryOfGenerationRunId: kind === 'first' ? null : `${wordId}-${index - 1}`,
        operatorNote: kind === 'regen' ? '例句更口语化' : null,
      }
    }),
  )
}

function batchStatus(tasks: Record<string, Step[]>) {
  return deriveGenerationBatchStatus(
    summarizeGenerationTasks(attempts(tasks)).map((task) => task.status),
  )
}

describe('word task status across attempts', () => {
  it('counts a cancelled task that a retry generated as generated', () => {
    expect(batchStatus({ back: ['first:cancelled', 'retry:succeeded'] })).toBe('succeeded')
  })

  it('completes a batch once every failed task was retried successfully', () => {
    expect(
      batchStatus({
        analyze: ['first:succeeded'],
        survey: ['first:failed', 'retry:succeeded'],
        variable: ['first:failed', 'retry:succeeded'],
      }),
    ).toBe('succeeded')
  })

  it('keeps a batch partially succeeded while a retried task still failed', () => {
    expect(
      batchStatus({
        analyze: ['first:succeeded'],
        variable: ['first:failed', 'retry:failed', 'retry:failed'],
      }),
    ).toBe('partially_succeeded')
  })

  it('reopens the batch while any retry or regeneration is active', () => {
    expect(
      batchStatus({ analyze: ['first:succeeded'], survey: ['first:failed', 'retry:pending'] }),
    ).toBe('pending')
    expect(batchStatus({ abstract: ['first:succeeded', 'regen:running'] })).toBe('running')
  })

  it('queues a batch while its tasks wait and none is executing', () => {
    expect(batchStatus({ statement: ['first:pending'], charity: ['first:pending'] })).toBe(
      'pending',
    )
    expect(batchStatus({ analyze: ['first:succeeded'], survey: ['first:pending'] })).toBe('pending')
    expect(batchStatus({ analyze: ['first:running'], survey: ['first:pending'] })).toBe('running')
  })

  it('keeps a generated task generated when its latest regeneration failed', () => {
    const tasks = summarizeGenerationTasks(
      attempts({ abandon: ['first:succeeded'], accurate: ['first:succeeded', 'regen:failed'] }),
    )
    expect(deriveGenerationBatchStatus(tasks.map((task) => task.status))).toBe('succeeded')
    expect(tasks.filter((task) => task.latestRegenerationFailed)).toHaveLength(1)
  })

  it('takes the latest outcome of a task that never succeeded', () => {
    expect(
      batchStatus({
        plan: ['first:succeeded'],
        ticket: ['first:cancelled', 'retry:succeeded'],
        weather: ['first:cancelled'],
      }),
    ).toBe('partially_succeeded')
    expect(batchStatus({ plan: ['first:cancelled'], route: ['first:cancelled'] })).toBe('cancelled')
    expect(batchStatus({ plan: ['first:cancelled', 'retry:failed'] })).toBe('failed')
  })

  it('counts retries and regenerations separately', () => {
    expect(
      countGenerationAttempts(
        attempts({
          survey: ['first:failed', 'retry:failed', 'retry:succeeded'],
          abstract: ['first:succeeded', 'regen:succeeded'],
        }),
      ),
    ).toEqual({ retries: 2, regenerations: 1 })
  })

  it('counts regeneration without a note and retains the earlier draft on failure', () => {
    const chain = attempts({ abstract: ['first:succeeded', 'regen:failed'] })
    const latest = chain[1]
    if (!latest) throw new Error('Expected regeneration attempt')
    latest.operatorNote = null
    latest.regenerationKey = 'manual-regenerate:source:request'
    expect(countGenerationAttempts(chain)).toEqual({ retries: 0, regenerations: 1 })
    expect(summarizeGenerationTasks(chain)[0]).toMatchObject({
      status: 'succeeded',
      latestRegenerationFailed: true,
    })
  })

  it('has no batch status without tasks', () => {
    expect(deriveGenerationBatchStatus([])).toBeNull()
  })
})
