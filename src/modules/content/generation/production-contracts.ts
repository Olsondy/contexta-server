import { z } from 'zod'
import { MAX_PRODUCTION_BATCH_WORDS } from '@/modules/content/generation/production-limits'

export const generationBatchSkipRulesSchema = z.strictObject({
  archivedWord: z.literal(true),
  archivedSource: z.literal(true),
  missingLicenseBasis: z.literal(true),
  activeRun: z.literal(true),
  existingRevision: z.enum(['warn', 'skip']).default('warn'),
})

export const batchProposalBodySchema = z.strictObject({
  schemaVersion: z.literal('batch-proposal.v2'),
  approvedGenerationSchemeId: z.uuid(),
  modelVersionId: z.uuid(),
  selectionSnapshotId: z.uuid(),
  selection: z.strictObject({
    wordIds: z.array(z.uuid()).min(1).max(MAX_PRODUCTION_BATCH_WORDS),
    query: z.record(z.string(), z.unknown()).default({}),
    selectionHash: z.string().regex(/^[a-f0-9]{64}$/i),
  }),
  skipRules: generationBatchSkipRulesSchema,
})

export const batchPreflightSchema = z.object({
  selectedWordCount: z.number().int().nonnegative(),
  eligibleWordIds: z.array(z.uuid()).max(MAX_PRODUCTION_BATCH_WORDS),
  /** Per purpose, eligible members that reuse approved content instead of creating a Run. */
  purposeReuse: z
    .array(
      z.strictObject({
        purposeCode: z.string().min(1),
        wordIds: z.array(z.uuid()).max(MAX_PRODUCTION_BATCH_WORDS),
      }),
    )
    .max(8)
    .default([]),
  skipped: z.array(z.strictObject({ wordId: z.uuid(), lemma: z.string(), reason: z.string() })),
  warnings: z.array(z.strictObject({ wordId: z.uuid(), lemma: z.string(), reason: z.string() })),
  members: z.array(
    z.strictObject({
      wordId: z.uuid(),
      lemma: z.string(),
      outcome: z.enum(['eligible', 'skipped', 'warning']),
      reason: z.string().nullable(),
      activeRun: z
        .strictObject({
          id: z.uuid(),
          status: z.enum(['pending', 'running']),
          createdAt: z.string(),
        })
        .nullable(),
      latestRevision: z
        .strictObject({
          id: z.uuid(),
          number: z.number().int().positive(),
          status: z.enum(['draft', 'in_review', 'approved']),
          updatedAt: z.string(),
        })
        .nullable(),
    }),
  ),
  checkedAt: z.string(),
  factsHash: z.string().regex(/^[a-f0-9]{64}$/i),
})

export type BatchProposalBody = z.infer<typeof batchProposalBodySchema>
export type BatchPreflight = z.infer<typeof batchPreflightSchema>

export function deriveProductionBatchCounts(input: {
  selectedWordCount: number
  skippedWordCount: number
  runStatuses: string[]
}) {
  const statusCount = (status: string) =>
    input.runStatuses.filter((candidate) => candidate === status).length
  const classifiedRuns = input.runStatuses.filter((status) =>
    ['pending', 'running', 'succeeded', 'failed', 'cancelled'].includes(status),
  ).length
  return {
    total: input.selectedWordCount,
    queued: statusCount('pending'),
    running: statusCount('running'),
    succeeded: statusCount('succeeded'),
    failed: statusCount('failed'),
    cancelled: statusCount('cancelled'),
    skipped: input.skippedWordCount,
    unknown: Math.max(0, input.selectedWordCount - input.skippedWordCount - classifiedRuns),
  }
}

export type GenerationRunStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type GenerationBatchStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'partially_succeeded'
  | 'failed'
  | 'cancelled'

/** One attempt of a word task: the initial Run, a retry or a regeneration with an operator note. */
export type GenerationTaskAttempt = {
  id: string
  batchPurposeId: string
  wordId: string
  status: GenerationRunStatus
  createdAt: Date
  retryOfGenerationRunId: string | null
  operatorNote: string | null
  regenerationKey?: string
}

export type GenerationTaskSummary = {
  key: string
  status: GenerationRunStatus
  /** The latest attempt is a failed regeneration while an earlier draft remains. */
  latestRegenerationFailed: boolean
}

const latestFirst = (left: GenerationTaskAttempt, right: GenerationTaskAttempt) =>
  right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id)

/**
 * A word task is one (purpose, word) of a Batch; every retry and regeneration is another attempt
 * of it. An active attempt makes the task active; otherwise a task that ever produced a draft
 * stays generated, and only a task that never succeeded takes its latest attempt's outcome.
 */
export function summarizeGenerationTasks(
  attempts: readonly GenerationTaskAttempt[],
): GenerationTaskSummary[] {
  const tasks = new Map<string, GenerationTaskAttempt[]>()
  for (const attempt of attempts) {
    const key = `${attempt.batchPurposeId}:${attempt.wordId}`
    tasks.set(key, [...(tasks.get(key) ?? []), attempt])
  }
  return [...tasks.entries()].map(([key, chain]) => {
    const [latest] = [...chain].sort(latestFirst)
    const has = (status: GenerationRunStatus) => chain.some((item) => item.status === status)
    const status: GenerationRunStatus = has('running')
      ? 'running'
      : has('pending')
        ? 'pending'
        : has('succeeded')
          ? 'succeeded'
          : (latest?.status ?? 'pending')
    return {
      key,
      status,
      latestRegenerationFailed:
        status === 'succeeded' && latest?.status === 'failed' && isRegenerationAttempt(latest),
    }
  })
}

export function deriveGenerationBatchStatus(
  taskStatuses: readonly GenerationRunStatus[],
): GenerationBatchStatus | null {
  if (taskStatuses.length === 0) return null
  const count = (status: GenerationRunStatus) =>
    taskStatuses.filter((candidate) => candidate === status).length
  if (count('running') > 0) return 'running'
  if (count('pending') > 0) return 'pending'
  const succeeded = count('succeeded')
  if (succeeded === taskStatuses.length) return 'succeeded'
  if (succeeded > 0) return 'partially_succeeded'
  return count('cancelled') === taskStatuses.length ? 'cancelled' : 'failed'
}

export function countGenerationAttempts(attempts: readonly GenerationTaskAttempt[]) {
  return {
    retries: attempts.filter((item) => item.retryOfGenerationRunId && !isRegenerationAttempt(item))
      .length,
    regenerations: attempts.filter(isRegenerationAttempt).length,
  }
}

export function isRegenerationAttempt(
  attempt: Pick<GenerationTaskAttempt, 'operatorNote' | 'regenerationKey'>,
) {
  return (
    attempt.operatorNote !== null ||
    Boolean(attempt.regenerationKey?.startsWith('manual-regenerate:'))
  )
}
