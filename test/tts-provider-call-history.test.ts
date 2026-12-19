import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import type { ClaimedTtsJob } from '@/modules/content/tts/repository'
import { startTtsProviderCall } from '@/modules/content/tts/repository'

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  calls: [] as Array<Record<string, unknown>>,
}))
vi.mock('@/db/client', () => {
  const tx = { select: mocks.select, insert: mocks.insert }
  return { db: { transaction: (work: (value: typeof tx) => Promise<unknown>) => work(tx) } }
})
vi.mock('@/modules/audit/service', () => ({ appendAuditLog: vi.fn() }))

const claim: ClaimedTtsJob = {
  jobId: 'job',
  workerId: 'worker',
  attempt: 1,
  maxAttempts: 3,
  requestedByAdminUserId: 'admin',
  trigger: 'automatic',
  execution: defaultFakeTtsExecutionSnapshot,
  items: [],
}
const item: ClaimedTtsJob['items'][number] = {
  id: 'item',
  revisionId: 'revision',
  slotKey: 'word.pronunciation.us',
  slotInstanceKey: 'word.pronunciation.us',
  contentRef: null,
  sourceText: 'word',
  sourceTextHash: 'a'.repeat(64),
  language: 'en',
  accent: 'american',
  capabilityHash: 'b'.repeat(64),
  bindingMode: 'fill_missing',
  expectedBindingVersion: 0,
}
const input = { claim, item, voiceCode: 'voice', voiceVersionId: null, supplierVoiceId: 'voice' }

function query(rows: unknown[]) {
  return Object.assign(Promise.resolve(rows), {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    for: vi.fn().mockResolvedValue(rows),
  })
}
function ownedJob() {
  mocks.select
    .mockReturnValueOnce(query([{ id: claim.jobId }]))
    .mockReturnValueOnce(
      query([{ attempt: Math.max(0, ...mocks.calls.map((row) => Number(row.attempt))) }]),
    )
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.calls.length = 0
  mocks.insert.mockReturnValue({
    values(row: Record<string, unknown>) {
      return {
        async returning() {
          if (
            mocks.calls.some(
              (call) => call.ttsJobItemId === row.ttsJobItemId && call.attempt === row.attempt,
            )
          )
            throw new Error('duplicate item/attempt')
          mocks.calls.push(row)
          return [{ id: `call-${mocks.calls.length}`, startedAt: new Date() }]
        },
      }
    },
  })
})

describe('TTS provider call history after a provider outage', () => {
  it('preserves calls and allocates new numbers when job attempts are refunded and reused', async () => {
    for (let index = 0; index < 3; index += 1) {
      ownedJob()
      await startTtsProviderCall(input)
    }
    expect(mocks.calls.map((call) => call.attempt)).toEqual([1, 2, 3])
    expect(mocks.calls.every((call) => call.ttsJobId === claim.jobId)).toBe(true)
    expect(claim.attempt).toBe(1)
  })

  it('continues after existing outage history even when the retry budget has a lower attempt', async () => {
    mocks.calls.push({ ttsJobItemId: item.id, attempt: 6, status: 'failed' })
    ownedJob()
    await startTtsProviderCall({ ...input, claim: { ...claim, attempt: 2 } })
    expect(mocks.calls.map((call) => call.attempt)).toEqual([6, 7])
    expect(mocks.calls[0]?.status).toBe('failed')
  })

  it('retains the current job attempt as the lower bound when no prior call exists', async () => {
    ownedJob()
    await startTtsProviderCall({ ...input, claim: { ...claim, attempt: 3 } })
    expect(mocks.calls[0]?.attempt).toBe(3)
  })

  it('does not create a call when another worker owns the job', async () => {
    mocks.select.mockReturnValueOnce(query([]))
    await expect(startTtsProviderCall(input)).rejects.toThrow('TTS 任务租约已经失效')
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.calls).toEqual([])
  })
})
