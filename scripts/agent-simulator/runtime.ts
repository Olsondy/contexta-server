import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/db/client'
import { adminUsers, generationRuns, words } from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { approveGenerationSchemeProposal } from '@/modules/content/generation/approved-scheme-service'
import {
  cancelGenerationRunByOperator,
  refreshGenerationBatchForRun,
  regenerateGenerationRunsWithNoteByOperator,
  retryGenerationRunByOperator,
} from '@/modules/content/generation/batch-service'
import { submitConfigurableClarificationAnswers } from '@/modules/content/generation/configurable-scheme-agent-service'
import { GovernedContentGenerationProvider } from '@/modules/content/generation/content-generation-provider'
import { generationInputSchema } from '@/modules/content/generation/contracts'
import { listSelectableContentModels } from '@/modules/content/generation/execution-model-service'
import { processNextContentGenerationJob } from '@/modules/content/generation/processor'
import { runRepetitionCheckpoint } from '@/modules/content/generation/repetition-checkpoint'
import { createSchemeAgentConversation } from '@/modules/content/generation/scheme-agent-service'
import { listSelectableSchemeTurnModels } from '@/modules/content/generation/scheme-turn-model-service'
import {
  getConversationArtifactBatch,
  getGenerationTaskCenter,
} from '@/modules/content/generation/task-center-service'
import { getRevisionEditableContent } from '@/modules/content/revision-content-service'
import {
  type ContentActor,
  ContentServiceError,
  createContentSource,
  createWord,
  listActiveContentSourceOptions,
} from '@/modules/content/service'
import { normalizeLemma } from '@/modules/content/word-rules'
import { type Command, SimulatorError, selectBatchRuns } from './contracts'
import { inspectConversation, sendTurn } from './conversation'

export async function resolveActor(actorId?: string): Promise<ContentActor> {
  const candidates = await db
    .select({ id: adminUsers.id, role: adminUsers.role })
    .from(adminUsers)
    .where(
      and(
        eq(adminUsers.banned, false),
        actorId ? eq(adminUsers.id, actorId) : eq(adminUsers.role, 'admin'),
      ),
    )
    .limit(2)
  const actor = candidates[0]
  if (candidates.length !== 1 || !actor) {
    throw new SimulatorError(
      '无法唯一确定活动管理员；请用 --actor 指定已有且未停用的管理员用户 ID。',
    )
  }
  return { adminUserId: actor.id, role: actor.role, requestId: `agent-simulator:${randomUUID()}` }
}

async function readBatch(batchId: string, actor: ContentActor) {
  const { selectedBatch } = await getGenerationTaskCenter(actor, { page: 1, batchId })
  if (!selectedBatch) throw new SimulatorError('指定批次不存在。')
  const artifact = await getConversationArtifactBatch(selectedBatch.approvedSchemeId, actor)
  return { ...selectedBatch, purposes: artifact?.purposes ?? [] }
}

export async function resolveApprovalInput(
  input: Extract<Command, { name: 'approve' }>['input'],
  actor: ContentActor,
) {
  if (!hasAdminPermission(actor.role, { content: ['approve'] })) {
    throw new ContentServiceError('当前角色无权确认并执行内容方案', 'INSUFFICIENT_PERMISSION')
  }
  return input.audioSelection || input.automaticTts
    ? input
    : { ...input, automaticTts: { enabled: true } }
}

async function prepareWords(
  input: Extract<Command, { name: 'words' }>['input'],
  actor: ContentActor,
) {
  const lemmas = input.lemmas.map(normalizeLemma)
  if (new Set(lemmas).size !== lemmas.length) throw new SimulatorError('词条规范化后不能重复。')
  const existing = await db
    .select({ id: words.id, lemma: words.normalizedLemma, archivedAt: words.archivedAt })
    .from(words)
    .where(inArray(words.normalizedLemma, lemmas))
  if (existing.some((word) => word.archivedAt))
    throw new SimulatorError('所选词条中有已归档成员，请先在管理端处理。')
  const result = []
  for (const lemma of lemmas) {
    const word = existing.find((item) => item.lemma === lemma)
    const wordId = word?.id ?? (await createWord({ lemma }, actor)).wordId
    const item = { wordId, lemma, created: !word }
    result.push(item)
    process.stdout.write(`${JSON.stringify({ event: 'word_prepared', ...item })}\n`)
  }
  return result
}

async function processBatch(
  input: Extract<Command, { name: 'process' }>['input'],
  actor: ContentActor,
  signal: AbortSignal,
) {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权执行任务', 'INSUFFICIENT_PERMISSION')
  }
  const batch = await readBatch(input.batchId, actor)
  const selected = selectBatchRuns(batch, input.runIds)
  const runnable = selected.filter((run) => run.status === 'pending' || run.status === 'running')
  // Fully reused batches legitimately succeed without Runs. Terminal Runs are read-only here.
  if (runnable.length === 0) {
    return {
      data: {
        batchId: batch.id,
        batchStatus: batch.status,
        purposes: batch.purposes,
        runs: selected,
      },
      pending:
        selected.length === 0
          ? batch.status !== 'succeeded'
          : selected.some((run) => run.status !== 'succeeded'),
    }
  }
  const snapshots = await db
    .select({ id: generationRuns.id, input: generationRuns.inputSnapshot })
    .from(generationRuns)
    .where(
      inArray(
        generationRuns.id,
        runnable.map((run) => run.runId),
      ),
    )
  if (snapshots.length !== runnable.length) throw new SimulatorError('批次 Run 不完整。')
  for (const snapshot of snapshots) {
    const frozen = generationInputSchema.parse(snapshot.input)
    if (frozen.execution.providerProtocol === 'mock') {
      throw new SimulatorError('该批次包含 Mock Run；此入口只执行冻结的真实 Provider。')
    }
  }
  const provider = new GovernedContentGenerationProvider()
  for (const run of runnable) {
    if (signal.aborted) break
    // Terminal failures require an explicit retry command. Pending jobs retain their backoff.
    const result = await processNextContentGenerationJob({
      workerId: actor.requestId ?? `agent-simulator:${randomUUID()}`,
      generationRunId: run.runId,
      provider,
      signal,
    })
    if (result.status !== 'idle') await refreshGenerationBatchForRun(result.runId)
    const checkpoint =
      result.status === 'succeeded' ? await runRepetitionCheckpoint(result.runId) : undefined
    process.stdout.write(
      `${JSON.stringify({ event: 'run_processed', runId: run.runId, result, ...(checkpoint && checkpoint.status !== 'skipped' ? { checkpoint } : {}) })}\n`,
    )
  }
  const current = await readBatch(input.batchId, actor)
  const results = selectBatchRuns(
    current,
    selected.map((run) => run.runId),
  )
  return {
    data: {
      batchId: input.batchId,
      batchStatus: current.status,
      purposes: current.purposes,
      runs: results,
    },
    pending: results.some((run) => run.status !== 'succeeded'),
  }
}

export async function executeCommand(
  command: Command,
  actor: ContentActor,
  signal: AbortSignal,
): Promise<{ data: unknown; pending?: boolean }> {
  signal.throwIfAborted()
  switch (command.name) {
    case 'models': {
      const [models, contentModels] = await Promise.all([
        listSelectableSchemeTurnModels('local', actor),
        listSelectableContentModels(actor),
      ])
      return {
        data: models
          .filter((model) => model.protocol !== 'mock')
          .map((model) => ({
            ...model,
            supportsContentGeneration: contentModels.some(
              (content) => content.modelVersionId === model.modelVersionId,
            ),
          })),
      }
    }
    case 'sources':
      return { data: await listActiveContentSourceOptions(actor) }
    case 'source':
      return { data: await createContentSource(command.input, actor) }
    case 'words':
      return { data: await prepareWords(command.input, actor) }
    case 'start': {
      const conversation = await createSchemeAgentConversation({}, actor)
      return { data: { conversationId: conversation.id } }
    }
    case 'turn':
      return sendTurn(command.input, actor, signal)
    case 'answer':
      return { data: await submitConfigurableClarificationAnswers(command.input, actor) }
    case 'conversation':
      return { data: await inspectConversation(command.input.conversationId, actor) }
    case 'approve': {
      const input = await resolveApprovalInput(command.input, actor)
      const approved = await approveGenerationSchemeProposal(input, actor)
      return {
        data: {
          proposalId: approved.proposal.id,
          schemeId: approved.result.id,
          batchId: approved.result.execution.batch.id,
          automaticTts: {
            requested: input.audioSelection?.enabled ?? input.automaticTts?.enabled ?? true,
            enabled:
              approved.result.execution.batch.audioSelection?.enabled ??
              approved.result.execution.batch.autoTtsEnabled,
          },
          groups: approved.result.execution.groups,
          runs: approved.result.execution.runs,
        },
      }
    }
    case 'batch':
      return { data: await readBatch(command.input.batchId, actor) }
    case 'process':
      return processBatch(command.input, actor, signal)
    case 'retry':
      return { data: await retryGenerationRunByOperator(command.input, actor) }
    case 'cancel':
      return { data: await cancelGenerationRunByOperator(command.input.runId, actor) }
    case 'regenerate': {
      const items = await regenerateGenerationRunsWithNoteByOperator(command.input, actor)
      return { data: items, pending: items.some((item) => item.error !== undefined) }
    }
    case 'content': {
      const content = await getRevisionEditableContent(command.input.revisionId, actor)
      if (!content) throw new SimulatorError('指定 Revision 不存在。')
      return { data: content }
    }
  }
}
