import { z } from 'zod'
import { db } from '@/db/client'
import { ttsJobBatches } from '@/db/schema'
import type { DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  ttsContentSlotKeySchema,
  ttsContentSlotKeys,
} from '@/modules/content/generation/tts-capabilities'
import { getWordbookPublishOverview } from '@/modules/content/release/wordbook-publishing'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { createManualTtsJob } from './service'

/** A job holds at most this many revisions; a batch is split into as many jobs as it needs. */
const JOB_REVISION_LIMIT = 100

const bulkTtsInputSchema = z.strictObject({
  revisionIds: z.array(z.uuid()).min(1).max(5000),
  mode: z.enum(['fill_missing', 'replace']),
  slotKeys: z.array(ttsContentSlotKeySchema).min(1).max(ttsContentSlotKeys.length).optional(),
  scope: z.enum(['wordbook', 'selection']),
  wordbookId: z.uuid().optional(),
})

export type TtsBatchResult = {
  batchId: string | null
  jobCount: number
  revisionCount: number
  itemCount: number
  /** Slots skipped because their accent is set to not generate. */
  skippedItemCount: number
  /** Why some chunks created no job; a batch with no job at all throws instead. */
  errors: string[]
}

/** Thrown inside a chunk's transaction to undo a batch row that ended up without a job. */
class EmptyBatchChunk extends Error {}

/**
 * Creates one bulk audio operation (#273): a batch row and as many jobs as the revisions need.
 * The batch row commits with the first job that is created, so a batch never stands empty; each
 * later job commits on its own, and a later job failing leaves the earlier ones.
 */
export async function createTtsJobBatch(
  rawInput: unknown,
  actor: ContentActor,
): Promise<TtsBatchResult> {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权生成内容音频', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = bulkTtsInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('请选择要生成音频的内容版本', 'VALIDATION_FAILED')
  }
  const input = parsed.data
  if (input.scope === 'wordbook' && !input.wordbookId) {
    throw new ContentServiceError('请选择词本', 'VALIDATION_FAILED')
  }
  if (input.slotKeys && input.mode !== 'replace') {
    throw new ContentServiceError('只有替换音频可以指定音频种类', 'VALIDATION_FAILED')
  }
  const revisionIds = [...new Set(input.revisionIds)]
  const result: TtsBatchResult = {
    batchId: null,
    jobCount: 0,
    revisionCount: 0,
    itemCount: 0,
    skippedItemCount: 0,
    errors: [],
  }
  let activeJobId: string | null = null
  for (let start = 0; start < revisionIds.length; start += JOB_REVISION_LIMIT) {
    const chunk = revisionIds.slice(start, start + JOB_REVISION_LIMIT)
    try {
      await db.transaction(async (tx) => {
        const batchId = result.batchId ?? (await insertBatch(input, revisionIds.length, actor, tx))
        const job = await createManualTtsJob(
          {
            revisionIds: chunk,
            mode: input.mode,
            ...(input.slotKeys ? { slotKeys: input.slotKeys } : {}),
          },
          actor,
          { transaction: tx, batchId },
        )
        if (!job.created) {
          activeJobId ??= job.jobId
          if (!result.batchId) throw new EmptyBatchChunk()
          return
        }
        result.batchId = batchId
        result.jobCount += 1
        result.revisionCount += job.revisionCount
        result.itemCount += job.itemCount
        result.skippedItemCount += job.skippedItemCount
      })
    } catch (error) {
      if (error instanceof EmptyBatchChunk) continue
      if (!(error instanceof ContentServiceError)) throw error
      result.errors.push(error.message)
    }
  }
  if (result.jobCount === 0 && !activeJobId) {
    throw new ContentServiceError(result.errors[0] ?? '没有需要处理的音频', 'INVALID_STATE')
  }
  return { ...result, errors: [...new Set(result.errors)] }
}

async function insertBatch(
  input: z.infer<typeof bulkTtsInputSchema>,
  revisionCount: number,
  actor: ContentActor,
  tx: DbTransaction,
): Promise<string> {
  const [batch] = await tx
    .insert(ttsJobBatches)
    .values({
      scope: input.scope,
      wordbookId: input.wordbookId,
      mode: input.mode,
      slotKeys: input.slotKeys ?? null,
      revisionCount,
      requestedByAdminUserId: actor.adminUserId,
    })
    .returning({ id: ttsJobBatches.id })
  if (!batch) throw new ContentServiceError('创建音频批次失败', 'INVALID_STATE')
  return batch.id
}

/** Replaces the chosen kinds of audio on the latest revision of every wordbook member. */
export async function replaceWordbookAudio(
  wordbookId: string,
  rawSlotKeys: unknown,
  actor: ContentActor,
): Promise<TtsBatchResult> {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权生成内容音频', 'INSUFFICIENT_PERMISSION')
  }
  const parsedKinds = z.array(ttsContentSlotKeySchema).min(1).safeParse(rawSlotKeys)
  if (!parsedKinds.success) {
    throw new ContentServiceError('请选择要替换的音频', 'VALIDATION_FAILED')
  }
  const kinds = new Set(parsedKinds.data)
  const plan = await getWordbookPublishOverview(wordbookId, actor)
  if (plan.wordbookBlockers.includes('wordbook_archived')) {
    throw new ContentServiceError('词本已归档，不能替换音频', 'INVALID_STATE')
  }
  const revisionIds = plan.entries.flatMap((entry) =>
    entry.inWordbook &&
    entry.latestRevisionId &&
    !entry.blockers.includes('word_archived') &&
    entry.audioSlots.some((slot) => kinds.has(slot.slotKey))
      ? [entry.latestRevisionId]
      : [],
  )
  if (revisionIds.length === 0) {
    throw new ContentServiceError('本词本没有需要替换的音频', 'INVALID_STATE')
  }
  return createTtsJobBatch(
    { revisionIds, mode: 'replace', slotKeys: [...kinds], scope: 'wordbook', wordbookId },
    actor,
  )
}
