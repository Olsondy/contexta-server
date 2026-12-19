import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generationInputSchema } from '@/modules/content/generation/contracts'
import { enqueueGenerationRetryFromFrozenSnapshot } from '@/modules/content/generation/service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { validGenerationInputV1, validGenerationInputV2 } from './fixtures/generation-input'

const mocks = vi.hoisted(() => ({ rows: [] as unknown[] }))

vi.mock('@/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({ limit: async () => mocks.rows }),
        }),
      }),
    }),
  },
}))

const actor = { adminUserId: 'admin-test', role: 'admin' as const, requestId: 'retry-test' }
const sourceRunId = '00000000-0000-4000-8000-000000000012'

function request(version: 'v1' | 'v2') {
  const input = version === 'v1' ? validGenerationInputV1() : validGenerationInputV2()
  const { inputHash: _inputHash, createdAt, ...body } = input
  const sourceInput = generationInputSchema.parse({
    ...body,
    createdAt,
    inputHash: stableGenerationHash(body),
  })
  return {
    sourceRunId,
    sourceInputHash: sourceInput.inputHash,
    sourceInput,
    regenerationKey: 'same-request',
  }
}

function savedRetry(input: ReturnType<typeof request>, task: string, note?: string) {
  return {
    runId: '00000000-0000-4000-8000-000000000013',
    jobId: '00000000-0000-4000-8000-000000000014',
    inputSnapshot: {
      ...validGenerationInputV2(),
      promptTemplates: { ...input.sourceInput.promptTemplates, task },
      retryOf: { sourceRunId, sourceInputHash: input.sourceInputHash },
      ...(note ? { operatorNote: { text: note, hash: stableGenerationHash(note) } } : {}),
    },
  }
}

beforeEach(() => {
  mocks.rows = []
})

describe('source-free retry request idempotency', () => {
  it('returns the same v2 run for repeated requests against a v1 source despite the transformed prompt', async () => {
    const input = request('v1')
    const row = savedRetry(input, 'Source-free task rendered from the historical scheme')
    mocks.rows = [row]
    const original = structuredClone(input.sourceInput)
    await expect(enqueueGenerationRetryFromFrozenSnapshot(input, actor)).resolves.toEqual({
      runId: row.runId,
      jobId: row.jobId,
      created: false,
    })
    await expect(enqueueGenerationRetryFromFrozenSnapshot(input, actor)).resolves.toEqual({
      runId: row.runId,
      jobId: row.jobId,
      created: false,
    })
    expect(input.sourceInput).toEqual(original)
  })

  it('retains exact frozen-prompt checks for a v2 retry', async () => {
    const input = request('v2')
    mocks.rows = [savedRetry(input, input.sourceInput.promptTemplates.task)]
    await expect(enqueueGenerationRetryFromFrozenSnapshot(input, actor)).resolves.toMatchObject({
      created: false,
    })
    mocks.rows = [savedRetry(input, 'A different task')]
    await expect(enqueueGenerationRetryFromFrozenSnapshot(input, actor)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('rejects a repeated v1 request with a different operator note', async () => {
    const input = request('v1')
    mocks.rows = [savedRetry(input, 'Source-free rendered task', 'Original note')]
    await expect(enqueueGenerationRetryFromFrozenSnapshot(input, actor)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })
})
