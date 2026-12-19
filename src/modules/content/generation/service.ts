import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  approvedGenerationSchemes,
  backgroundJobs,
  generationBatches,
  generationBatchPurposes,
  generationRunStages,
  generationRuns,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  generationInputSchema,
  generationInputV2Schema,
  upgradeGenerationInputToV2,
} from '@/modules/content/generation/contracts'
import { explicitContentModelSelectionSchema } from '@/modules/content/generation/execution-model-contracts'
import { resolveExplicitContentModelSelection } from '@/modules/content/generation/execution-model-service'
import { resolveLegacyContentOwnership } from '@/modules/content/generation/legacy-content-ownership'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { lockThemeForExistingContent } from '@/modules/content/theme-service'

import { loadApprovedGenerationScheme } from './approved-execution-service'
import { renderContentGenerationExecution } from './execution-prompt-renderer'

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

const frozenRetryRequestSchema = z.strictObject({
  sourceRunId: z.uuid(),
  sourceInputHash: sha256Schema,
  sourceInput: generationInputSchema,
  regenerationKey: z.string().trim().min(1).max(120),
  modelSelection: explicitContentModelSelectionSchema.optional(),
  operationKind: z.literal('regenerate').optional(),
  /** Present only for regeneration with an operator note; replaces the rendered task prompt. */
  regeneration: z
    .strictObject({
      task: z.string().min(1).max(120_000),
      renderedPromptHash: sha256Schema,
      executionSnapshotHash: sha256Schema,
      operatorNote: z.strictObject({ text: z.string().trim().min(1).max(500), hash: sha256Schema }),
    })
    .optional(),
})

function assertGenerationWrite(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { generationConfig: ['write'] })) {
    throw new ContentServiceError('只有管理员可以发起内容生成', 'INSUFFICIENT_PERMISSION')
  }
}

function validationError(error: z.ZodError) {
  return new ContentServiceError('内容生成请求格式不正确', 'VALIDATION_FAILED', {
    generation: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
  })
}

function isUniqueViolation(error: unknown) {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate.code === '23505' || candidate.cause?.code === '23505'
}

function generationRunIdempotencyKey(input: z.infer<typeof generationInputSchema>) {
  return stableGenerationHash({
    wordId: input.word.wordId,
    approvedGenerationSchemeId: input.scheme.approvedGenerationSchemeId,
    schemeHash: input.scheme.schemeHash,
    inputHash: input.inputHash,
    regenerationKey: input.requestedBy.regenerationKey,
  })
}

async function findRunByIdempotencyKey(idempotencyKey: string, handle: DbHandle = db) {
  const [row] = await handle
    .select({ runId: generationRuns.id, jobId: backgroundJobs.id })
    .from(generationRuns)
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .where(eq(generationRuns.idempotencyKey, idempotencyKey))
    .limit(1)
  return row
}

async function findRetryByRequest(
  request: z.infer<typeof frozenRetryRequestSchema>,
  handle: DbHandle,
) {
  const [row] = await handle
    .select({
      runId: generationRuns.id,
      jobId: backgroundJobs.id,
      inputSnapshot: generationRuns.inputSnapshot,
    })
    .from(generationRuns)
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .where(
      and(
        eq(generationRuns.retryOfGenerationRunId, request.sourceRunId),
        eq(generationRuns.regenerationKey, request.regenerationKey),
      ),
    )
    .limit(1)
  if (!row) return undefined
  const frozen = generationInputSchema.parse(row.inputSnapshot)
  if (
    frozen.retryOf?.sourceInputHash !== request.sourceInputHash ||
    (request.sourceInput.schemaVersion === 'generation-input.v2' &&
      frozen.promptTemplates.task !==
        (request.regeneration?.task ?? request.sourceInput.promptTemplates.task)) ||
    frozen.execution.modelVersionId !==
      (request.modelSelection?.modelVersionId ?? request.sourceInput.execution.modelVersionId) ||
    frozen.operatorNote?.hash !==
      (request.regeneration?.operatorNote.hash ?? request.sourceInput.operatorNote?.hash)
  )
    throw new ContentServiceError('重试请求标识已用于不同的生成要求', 'CONFLICT')
  return { runId: row.runId, jobId: row.jobId }
}

async function insertRun(
  input: z.infer<typeof generationInputSchema>,
  actor: ContentActor,
  tx: DbTransaction,
  generationBatchId: string | null,
  relations: {
    originGenerationBatchId: string
    retryOfGenerationRunId: string | null
  },
) {
  const owner = input.scheme.theme
  if (!owner)
    throw new ContentServiceError('执行输入缺少内容主题，不能猜测历史归属', 'INVALID_STATE')
  const [group] = await tx
    .select()
    .from(generationBatchPurposes)
    .where(eq(generationBatchPurposes.id, input.batch.purposeGroupId))
  const theme = await lockThemeForExistingContent(owner.themeId, actor, tx)
  if (
    !group ||
    !theme ||
    group.themeId !== owner.themeId ||
    group.themeScopeRevisionId !== owner.themeScopeRevisionId
  )
    throw new ContentServiceError('执行输入与内容归属不一致', 'CONFLICT')
  const idempotencyKey = generationRunIdempotencyKey(input)
  const existing = await findRunByIdempotencyKey(idempotencyKey, tx)
  if (existing) return { ...existing, created: false }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`content:${input.word.wordId}:${group.purposeId}:${owner.themeId}`}, 0))`,
  )
  const concurrent = await findRunByIdempotencyKey(idempotencyKey, tx)
  if (concurrent) return { ...concurrent, created: false }
  const [active] = await tx
    .select({ id: generationRuns.id })
    .from(generationRuns)
    .innerJoin(
      generationBatchPurposes,
      eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
    )
    .where(
      and(
        eq(generationRuns.wordId, input.word.wordId),
        eq(generationBatchPurposes.purposeId, group.purposeId),
        eq(generationBatchPurposes.themeId, owner.themeId),
        inArray(generationRuns.status, ['pending', 'running']),
      ),
    )
    .limit(1)
  if (active)
    throw new ContentServiceError('该词条在相同用途与主题下已有排队或执行中的任务', 'CONFLICT')
  const [run] = await tx
    .insert(generationRuns)
    .values({
      wordId: input.word.wordId,
      generationBatchId,
      batchPurposeId: input.batch.purposeGroupId,
      originGenerationBatchId: relations.originGenerationBatchId,
      retryOfGenerationRunId: relations.retryOfGenerationRunId,
      approvedGenerationSchemeId: input.scheme.approvedGenerationSchemeId,
      schemeHash: input.scheme.schemeHash,
      idempotencyKey,
      regenerationKey: input.requestedBy.regenerationKey,
      inputSchemaVersion: input.schemaVersion,
      inputHash: input.inputHash,
      inputSnapshot: input,
      systemPolicyVersion: input.execution.platformPolicyVersion,
      promptBundleVersionId: input.scheme.approvedGenerationSchemeId,
      routingPolicyVersionId: input.routingSnapshot.routingPolicyVersionId,
      operatorNote: input.operatorNote?.text ?? null,
      operatorNoteHash: input.operatorNote?.hash ?? null,
      requestedByAdminUserId: actor.adminUserId,
    })
    .returning({ id: generationRuns.id })
  if (!run) throw new ContentServiceError('创建 Approved Scheme Run 失败', 'INVALID_STATE')
  await tx.insert(generationRunStages).values({ generationRunId: run.id, stage: 'content' })
  const [job] = await tx
    .insert(backgroundJobs)
    .values({
      type: 'content_generation',
      generationRunId: run.id,
      payload: { generationRunId: run.id },
      maxAttempts: input.routingSnapshot.executionPolicy.maxJobAttempts,
    })
    .returning({ id: backgroundJobs.id })
  if (!job) throw new ContentServiceError('创建 Approved Scheme Job 失败', 'INVALID_STATE')
  await appendAuditLog(
    actor,
    {
      action: 'generation_run.created',
      targetType: 'generation_run',
      targetId: run.id,
      metadata: {
        wordId: input.word.wordId,
        generationBatchId,
        approvedGenerationSchemeId: input.scheme.approvedGenerationSchemeId,
        schemeHash: input.scheme.schemeHash,
        themeId: input.scheme.theme?.themeId,
        themeScopeRevisionId: input.scheme.theme?.themeScopeRevisionId,
        selectionSnapshotId: input.execution.selectionSnapshotId,
        providerVersionId: input.execution.providerVersionId,
        modelVersionId: input.execution.modelVersionId,
        executionSnapshotHash: input.execution.snapshotHash,
        retrySourceRunId: input.retryOf?.sourceRunId,
        inputHash: input.inputHash,
        mock: input.execution.providerProtocol === 'mock',
      },
    },
    tx,
  )
  return { runId: run.id, jobId: job.id, created: true }
}

export async function enqueueApprovedGenerationRunWithTransaction(
  rawInput: unknown,
  actor: ContentActor,
  tx: DbTransaction,
) {
  assertGenerationWrite(actor)
  const input = generationInputSchema.safeParse(rawInput)
  if (!input.success) throw validationError(input.error)
  const parsed = input.data
  const { createdAt: _createdAt, inputHash, ...snapshotWithoutEnvelope } = parsed
  if (stableGenerationHash(snapshotWithoutEnvelope) !== inputHash) {
    throw new ContentServiceError('Approved Scheme 执行快照 hash 不一致', 'CONFLICT')
  }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`approved-scheme:${parsed.scheme.approvedGenerationSchemeId}`}, 0))`,
  )
  // Each purpose group freezes its own member selection; the Run must cite that group's snapshot.
  const [frozen] = await tx
    .select({
      scheme: approvedGenerationSchemes,
      batch: generationBatches,
      groupSelectionSnapshotId: generationBatchPurposes.selectionSnapshotId,
    })
    .from(approvedGenerationSchemes)
    .innerJoin(
      generationBatches,
      eq(generationBatches.approvedGenerationSchemeId, approvedGenerationSchemes.id),
    )
    .innerJoin(
      generationBatchPurposes,
      and(
        eq(generationBatchPurposes.generationBatchId, generationBatches.id),
        eq(generationBatchPurposes.id, parsed.batch.purposeGroupId),
      ),
    )
    .where(eq(generationBatches.id, parsed.batch.generationBatchId))
    .limit(1)
    .for('update')
  const modelSelection = {
    providerVersionId: parsed.execution.providerVersionId,
    modelVersionId: parsed.execution.modelVersionId,
    provider: parsed.routingSnapshot.content.provider,
    model: parsed.routingSnapshot.content.model,
    protocol: parsed.execution.providerProtocol,
    temperature: parsed.routingSnapshot.content.temperature,
    timeoutMs: parsed.routingSnapshot.content.timeoutMs,
    maxOutputTokens: parsed.routingSnapshot.content.maxOutputTokens,
    ...(parsed.routingSnapshot.content.thinking
      ? { thinking: parsed.routingSnapshot.content.thinking }
      : {}),
  }
  if (
    !frozen ||
    frozen.scheme.schemeHash !== parsed.scheme.schemeHash ||
    frozen.groupSelectionSnapshotId !== parsed.execution.selectionSnapshotId ||
    frozen.batch.modelSelectionHash !== stableGenerationHash(modelSelection)
  ) {
    throw new ContentServiceError('Batch、Scheme、Selection 或模型冻结事实不一致', 'CONFLICT')
  }
  return insertRun(parsed, actor, tx, frozen.batch.id, {
    originGenerationBatchId: frozen.batch.id,
    retryOfGenerationRunId: null,
  })
}

export async function enqueueGenerationRetryFromFrozenSnapshot(
  rawInput: unknown,
  actor: ContentActor,
) {
  assertGenerationWrite(actor)
  const parsed = frozenRetryRequestSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError(parsed.error)
  const source = parsed.data.sourceInput
  const { createdAt: _createdAt, inputHash, ...sourceWithoutEnvelope } = source
  if (
    inputHash !== parsed.data.sourceInputHash ||
    stableGenerationHash(sourceWithoutEnvelope) !== inputHash
  ) {
    throw new ContentServiceError('来源 Run 的冻结输入哈希不一致', 'CONFLICT')
  }
  let regeneration = parsed.data.regeneration
  const modelSelection = parsed.data.modelSelection
  const previous = await findRetryByRequest(parsed.data, db)
  if (previous) return { ...previous, created: false }
  const legacyOwnership = source.scheme.theme ? null : await resolveLegacyContentOwnership(source)
  let executionInput = source
  if (source.schemaVersion === 'generation-input.v1') {
    const upgraded = source.scheme.theme
      ? upgradeGenerationInputToV2(source)
      : generationInputV2Schema.parse({
          ...Object.fromEntries(
            Object.entries(sourceWithoutEnvelope).filter(([key]) => key !== 'source'),
          ),
          schemaVersion: 'generation-input.v2',
          scheme: { ...source.scheme, theme: legacyOwnership?.theme },
          createdAt: source.createdAt,
          inputHash: source.inputHash,
        })
    // The renderer strips the frozen source line; see source-free-prompt.ts.
    const approvedScheme = await loadApprovedGenerationScheme(
      source.scheme.approvedGenerationSchemeId,
    )
    const purposeCode = source.scheme.targetPurposes[0]
    if (!purposeCode) throw new ContentServiceError('历史任务缺少学习用途', 'INVALID_STATE')
    const rendered = renderContentGenerationExecution({
      executionId: parsed.data.sourceRunId,
      approvedScheme,
      purposeCode,
      selection: {
        snapshotId: source.execution.selectionSnapshotId,
        selectionHash: source.execution.selectionHash,
        wordIds: source.execution.selectionWordIds,
      },
      word: { ...source.word, reviewedContexts: source.approvedContexts },
      modelSelection: modelSelection ?? {
        ...source.routingSnapshot.content,
        providerVersionId: source.execution.providerVersionId,
        modelVersionId: source.execution.modelVersionId,
        protocol: source.execution.providerProtocol,
      },
      // A plain retry keeps the note the failed run was regenerated with (#91).
      ...(regeneration
        ? { operatorNote: regeneration.operatorNote.text }
        : source.operatorNote
          ? { operatorNote: source.operatorNote.text }
          : {}),
      createdAt: source.createdAt,
    })
    const stage = rendered.stages.find((candidate) => candidate.stage === 'content')
    if (!stage) throw new ContentServiceError('历史任务缺少内容生成 Prompt', 'INVALID_STATE')
    if (regeneration) {
      regeneration = {
        ...regeneration,
        task: stage.renderedUser,
        renderedPromptHash: stableGenerationHash(stage.renderedUser),
        executionSnapshotHash: rendered.snapshotHash,
      }
    }
    const { operatorNote: _replacedOperatorNote, ...withoutNote } = upgraded
    executionInput = {
      // A regeneration brings its own note below; a plain retry keeps the frozen one.
      ...(regeneration ? withoutNote : upgraded),
      promptTemplates: {
        ...upgraded.promptTemplates,
        systemPolicy: stage.renderedSystem,
        task: stage.renderedUser,
      },
      promptSnapshot: {
        ...upgraded.promptSnapshot,
        systemPolicyVersion: rendered.policy.platformVersion,
        content: {
          ...upgraded.promptSnapshot.content,
          taskPromptVersionId: stage.taskPromptVersionId,
          renderedPromptHash: stableGenerationHash(stage.renderedUser),
        },
      },
      execution: {
        ...upgraded.execution,
        snapshotHash: rendered.snapshotHash,
        platformPolicyVersion: rendered.policy.platformVersion,
        platformPolicyHash: rendered.policy.platformHash,
        domainPolicyVersion: rendered.policy.domainVersion,
        domainPolicyHash: rendered.policy.domainHash,
      },
    }
  }
  const {
    createdAt: _executionCreatedAt,
    inputHash: _executionInputHash,
    scheme: { tts: _historicalTts, ...scheme },
    ...executionWithoutEnvelope
  } = executionInput
  const snapshotWithoutEnvelope = {
    ...executionWithoutEnvelope,
    scheme,
    ...(modelSelection
      ? {
          routingSnapshot: {
            ...executionInput.routingSnapshot,
            routingPolicyVersionId: `explicit-model.${modelSelection.modelVersionId}`,
            content: {
              provider: modelSelection.provider,
              model: modelSelection.model,
              temperature: modelSelection.temperature,
              timeoutMs: modelSelection.timeoutMs,
              maxOutputTokens: modelSelection.maxOutputTokens,
              ...(modelSelection.thinking ? { thinking: modelSelection.thinking } : {}),
            },
          },
          execution: {
            ...executionInput.execution,
            providerVersionId: modelSelection.providerVersionId,
            modelVersionId: modelSelection.modelVersionId,
            providerProtocol: modelSelection.protocol,
            snapshotHash:
              regeneration?.executionSnapshotHash ??
              (source.schemaVersion === 'generation-input.v1'
                ? executionInput.execution.snapshotHash
                : stableGenerationHash({
                    sourceSnapshotHash: source.execution.snapshotHash,
                    modelSelection,
                  })),
          },
        }
      : {}),
    ...(regeneration
      ? {
          promptTemplates: { ...executionInput.promptTemplates, task: regeneration.task },
          promptSnapshot: {
            ...executionInput.promptSnapshot,
            content: {
              ...executionInput.promptSnapshot.content,
              renderedPromptHash: regeneration.renderedPromptHash,
            },
          },
          execution: {
            ...executionInput.execution,
            ...(modelSelection
              ? {
                  providerVersionId: modelSelection.providerVersionId,
                  modelVersionId: modelSelection.modelVersionId,
                  providerProtocol: modelSelection.protocol,
                }
              : {}),
            snapshotHash: regeneration.executionSnapshotHash,
          },
          operatorNote: regeneration.operatorNote,
        }
      : {}),
    retryOf: {
      sourceRunId: parsed.data.sourceRunId,
      sourceInputHash: parsed.data.sourceInputHash,
    },
    requestedBy: {
      adminUserId: actor.adminUserId,
      trigger: 'regenerate' as const,
      regenerationKey: parsed.data.regenerationKey,
    },
  }
  const input = generationInputSchema.parse({
    ...snapshotWithoutEnvelope,
    createdAt: new Date().toISOString(),
    inputHash: stableGenerationHash(snapshotWithoutEnvelope),
  })
  const idempotencyKey = generationRunIdempotencyKey(input)
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`approved-scheme:${input.scheme.approvedGenerationSchemeId}`}, 0))`,
      )
      const previous = await findRetryByRequest(parsed.data, tx)
      if (previous) return { ...previous, created: false }
      const existing = await findRunByIdempotencyKey(idempotencyKey, tx)
      if (existing) return { ...existing, created: false }
      const [frozen] = await tx
        .select({
          schemeHash: approvedGenerationSchemes.schemeHash,
          sourceInputHash: generationRuns.inputHash,
          sourceInputSnapshot: generationRuns.inputSnapshot,
          sourceApprovedSchemeId: generationRuns.approvedGenerationSchemeId,
          sourceGenerationBatchId: generationRuns.generationBatchId,
          sourceOriginGenerationBatchId: generationRuns.originGenerationBatchId,
        })
        .from(approvedGenerationSchemes)
        .innerJoin(
          generationRuns,
          eq(generationRuns.approvedGenerationSchemeId, approvedGenerationSchemes.id),
        )
        .where(eq(generationRuns.id, parsed.data.sourceRunId))
        .limit(1)
        .for('update')
      if (
        !frozen ||
        frozen.schemeHash !== input.scheme.schemeHash ||
        frozen.sourceInputHash !== parsed.data.sourceInputHash ||
        frozen.sourceApprovedSchemeId !== input.scheme.approvedGenerationSchemeId ||
        stableGenerationHash(generationInputSchema.parse(frozen.sourceInputSnapshot)) !==
          stableGenerationHash(source)
      ) {
        throw new ContentServiceError('来源 Run 的不可变 Scheme 快照已损坏', 'CONFLICT')
      }
      const originGenerationBatchId =
        frozen.sourceOriginGenerationBatchId ?? frozen.sourceGenerationBatchId
      if (!originGenerationBatchId) {
        throw new ContentServiceError('来源 Run 缺少原始 Batch 关系', 'CONFLICT')
      }
      if (legacyOwnership) {
        const current = await resolveLegacyContentOwnership(source, tx)
        if (stableGenerationHash(current) !== stableGenerationHash(legacyOwnership))
          throw new ContentServiceError('历史任务的主题映射已变化，请刷新后重试', 'CONFLICT')
      }
      if (modelSelection) {
        const currentModel = await resolveExplicitContentModelSelection(
          modelSelection.modelVersionId,
          tx,
        )
        if (stableGenerationHash(currentModel) !== stableGenerationHash(modelSelection)) {
          throw new ContentServiceError('所选模型配置已变化，请刷新后重试', 'CONFLICT')
        }
      }
      const created = await insertRun(input, actor, tx, null, {
        originGenerationBatchId,
        retryOfGenerationRunId: parsed.data.sourceRunId,
      })
      if (created.created) {
        const [batch] = await tx
          .select({ modelSelection: generationBatches.modelSelection })
          .from(generationBatches)
          .where(eq(generationBatches.id, originGenerationBatchId))
          .limit(1)
        const sourceModel = {
          provider: source.routingSnapshot.content.provider,
          model: source.routingSnapshot.content.model,
          modelVersionId: source.execution.modelVersionId,
        }
        const selectedModel = {
          provider: input.routingSnapshot.content.provider,
          model: input.routingSnapshot.content.model,
          modelVersionId: input.execution.modelVersionId,
        }
        const originalSelection = explicitContentModelSelectionSchema.safeParse(
          batch?.modelSelection,
        )
        const schemeModel = originalSelection.success
          ? {
              provider: originalSelection.data.provider,
              model: originalSelection.data.model,
              modelVersionId: originalSelection.data.modelVersionId,
            }
          : null
        await appendAuditLog(
          actor,
          {
            action:
              regeneration || parsed.data.operationKind === 'regenerate'
                ? 'generation_run.operator_regenerated'
                : 'generation_run.operator_retried',
            targetType: 'generation_run',
            targetId: created.runId,
            metadata: {
              sourceRunId: parsed.data.sourceRunId,
              sourceBatchId: originGenerationBatchId,
              frozenApprovedSchemeId: input.scheme.approvedGenerationSchemeId,
              ...(legacyOwnership
                ? {
                    ownershipMappingAuditId: legacyOwnership.mappingAuditId,
                    themeId: legacyOwnership.theme.themeId,
                    themeScopeRevisionId: legacyOwnership.theme.themeScopeRevisionId,
                  }
                : {}),
              ...(regeneration
                ? {
                    operatorNote: regeneration.operatorNote.text,
                    operatorNoteHash: regeneration.operatorNote.hash,
                  }
                : { frozenInputHash: parsed.data.sourceInputHash }),
              sourceModel,
              selectedModel,
              modelChanged: sourceModel.modelVersionId !== selectedModel.modelVersionId,
              schemeModel,
            },
          },
          tx,
        )
      }
      return created
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const duplicate = await findRunByIdempotencyKey(idempotencyKey)
    if (duplicate) return { ...duplicate, created: false }
    throw new ContentServiceError('该词条已有正在处理的生成任务', 'CONFLICT')
  }
}
