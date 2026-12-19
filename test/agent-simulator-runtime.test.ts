import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationTaskBatchDto } from '@/modules/content/generation/task-center-service'
import { parseCommand } from '../scripts/agent-simulator/contracts'
import { executeCommand, resolveApprovalInput } from '../scripts/agent-simulator/runtime'

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  taskCenter: vi.fn(),
  artifact: vi.fn(),
  processJob: vi.fn(),
  provider: vi.fn(),
  cancel: vi.fn(),
  regenerate: vi.fn(),
  retry: vi.fn(),
  approve: vi.fn(),
  sendTurn: vi.fn(),
}))

vi.mock('@/db/client', () => ({ db: { select: mocks.select } }))
vi.mock('@/modules/auth/roles', () => ({ hasAdminPermission: () => true }))
vi.mock('@/modules/content/generation/approved-scheme-service', () => ({
  approveGenerationSchemeProposal: mocks.approve,
}))
vi.mock('@/modules/content/generation/batch-service', () => ({
  cancelGenerationRunByOperator: mocks.cancel,
  regenerateGenerationRunsWithNoteByOperator: mocks.regenerate,
  refreshGenerationBatchForRun: vi.fn(),
  retryGenerationRunByOperator: mocks.retry,
}))
vi.mock('@/modules/content/generation/configurable-scheme-agent-service', () => ({
  submitConfigurableClarificationAnswers: vi.fn(),
}))
vi.mock('@/modules/content/generation/content-generation-provider', () => ({
  GovernedContentGenerationProvider: mocks.provider,
}))
vi.mock('@/modules/content/generation/execution-model-service', () => ({
  listSelectableContentModels: vi.fn(),
}))
vi.mock('@/modules/content/generation/processor', () => ({
  processNextContentGenerationJob: mocks.processJob,
}))
vi.mock('@/modules/content/generation/scheme-agent-service', () => ({
  createSchemeAgentConversation: vi.fn(),
}))
vi.mock('@/modules/content/generation/scheme-turn-model-service', () => ({
  listSelectableSchemeTurnModels: vi.fn(),
}))
vi.mock('@/modules/content/generation/task-center-service', () => ({
  getGenerationTaskCenter: mocks.taskCenter,
  getConversationArtifactBatch: mocks.artifact,
}))
vi.mock('@/modules/content/revision-content-service', () => ({
  getRevisionEditableContent: vi.fn(),
}))
vi.mock('@/modules/content/service', async () => ({
  ...(await import('@/modules/content/service-contracts')),
  createContentSource: vi.fn(),
  createWord: vi.fn(),
  getContentSource: vi.fn(),
  listActiveContentSourceOptions: vi.fn(),
}))
vi.mock('../scripts/agent-simulator/conversation', () => ({
  inspectConversation: vi.fn(),
  sendTurn: mocks.sendTurn,
}))

const actor = { adminUserId: randomUUID(), role: 'admin' as const }
const batchId = randomUUID()
const purposes = [{ name: '学术阅读', memberCount: 2, reusedCount: 2, succeededCount: 0 }]

function givenBatch(
  status: GenerationTaskBatchDto['status'],
  runs: Array<{ runId: string; status: string }> = [],
) {
  mocks.taskCenter.mockResolvedValue({
    selectedBatch: { id: batchId, approvedSchemeId: randomUUID(), status, runs, retries: [] },
  })
  mocks.artifact.mockResolvedValue({ purposes })
}

beforeEach(() => vi.resetAllMocks())

function approvalInput() {
  const command = parseCommand('approve', {
    proposalId: randomUUID(),
    expectedContentHash: 'a'.repeat(64),
    title: 'Academic reading',
    purposes: [
      {
        purposeCode: 'purpose-0123456789abcdef01234567',
        createPurpose: false,
        name: '学术阅读',
        titleEn: 'Academic Reading',
        selection: { mode: 'explicit_words', lemmas: ['analyze'] },
      },
    ],
  })
  if (command.name !== 'approve') throw new Error('Unexpected command')
  return command.input
}

describe('agent simulator service orchestration', () => {
  it('uses the confirmation defaults when audio options are omitted', async () => {
    expect(await resolveApprovalInput(approvalInput(), actor)).toMatchObject({
      automaticTts: { enabled: true },
    })
    expect(mocks.select).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'passes an explicit operator audio choice %s without rewriting it',
    async (enabled) => {
      const input = { ...approvalInput(), automaticTts: { enabled } }
      expect(await resolveApprovalInput(input, actor)).toEqual(input)
      expect(mocks.select).not.toHaveBeenCalled()
    },
  )

  it('delegates inherited audio to the official approval service and reports its effective result', async () => {
    const input = approvalInput()
    mocks.approve.mockResolvedValue({
      proposal: { id: input.proposalId },
      result: {
        id: 'scheme',
        execution: { batch: { id: batchId, autoTtsEnabled: false }, groups: [], runs: [] },
      },
    })
    const result = await executeCommand(
      { name: 'approve', input },
      actor,
      new AbortController().signal,
    )
    expect(mocks.approve).toHaveBeenCalledWith({ ...input, automaticTts: { enabled: true } }, actor)
    expect(result.data).toMatchObject({ automaticTts: { requested: true, enabled: false } })
  })

  it('forwards conversation requirements without injecting audio or content settings', async () => {
    const input = {
      conversationId: randomUUID(),
      messageId: randomUUID(),
      modelVersionId: randomUUID(),
      text: 'Use the Agent settings.',
    }
    const signal = new AbortController().signal
    mocks.sendTurn.mockResolvedValue({ data: {} })
    await executeCommand({ name: 'turn', input }, actor, signal)
    expect(mocks.sendTurn).toHaveBeenCalledWith(input, actor, signal)
    expect(mocks.approve).not.toHaveBeenCalled()
  })
  it('accepts a fully reused zero-run batch without loading snapshots or calling a provider', async () => {
    givenBatch('succeeded')
    const result = await executeCommand(
      { name: 'process', input: { batchId } },
      actor,
      new AbortController().signal,
    )
    expect(result).toEqual({
      data: { batchId, batchStatus: 'succeeded', purposes, runs: [] },
      pending: false,
    })
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.provider).not.toHaveBeenCalled()
    expect(mocks.processJob).not.toHaveBeenCalled()
  })

  it('does not mistake an empty unfinished batch for successful reuse', async () => {
    givenBatch('pending')
    const result = await executeCommand(
      { name: 'process', input: { batchId } },
      actor,
      new AbortController().signal,
    )
    expect(result.pending).toBe(true)
    expect(mocks.processJob).not.toHaveBeenCalled()
  })

  it('reads terminal results without reparsing historical execution snapshots', async () => {
    givenBatch('failed', [{ runId: randomUUID(), status: 'failed' }])
    const result = await executeCommand(
      { name: 'process', input: { batchId } },
      actor,
      new AbortController().signal,
    )
    expect(result.pending).toBe(true)
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.provider).not.toHaveBeenCalled()
  })

  it('rejects another batch run before touching execution state', async () => {
    givenBatch('running', [{ runId: randomUUID(), status: 'pending' }])
    await expect(
      executeCommand(
        { name: 'process', input: { batchId, runIds: [randomUUID()] } },
        actor,
        new AbortController().signal,
      ),
    ).rejects.toThrow('不属于')
    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.processJob).not.toHaveBeenCalled()
  })

  it('delegates cancellation and reports partial regeneration failure', async () => {
    const runId = randomUUID()
    mocks.cancel.mockResolvedValue({ id: runId, status: 'cancelled' })
    await executeCommand({ name: 'cancel', input: { runId } }, actor, new AbortController().signal)
    expect(mocks.cancel).toHaveBeenCalledWith(runId, actor)
    const input = {
      sourceRunIds: [runId, randomUUID()],
      note: '例句更口语化',
      idempotencyKey: randomUUID(),
    }
    const items = [
      { sourceRunId: runId, runId: randomUUID() },
      { sourceRunId: input.sourceRunIds[1], error: '任务仍在运行' },
    ]
    mocks.regenerate.mockResolvedValue(items)
    expect(
      await executeCommand({ name: 'regenerate', input }, actor, new AbortController().signal),
    ).toEqual({ data: items, pending: true })
    expect(mocks.regenerate).toHaveBeenCalledWith(input, actor)
  })

  it('forwards an explicitly selected retry model to the audited service', async () => {
    const input = {
      sourceRunId: randomUUID(),
      idempotencyKey: randomUUID(),
      modelVersionId: randomUUID(),
    }
    mocks.retry.mockResolvedValue({ runId: randomUUID(), created: true })
    await executeCommand({ name: 'retry', input }, actor, new AbortController().signal)
    expect(mocks.retry).toHaveBeenCalledWith(input, actor)
    expect(mocks.processJob).not.toHaveBeenCalled()
  })
})
