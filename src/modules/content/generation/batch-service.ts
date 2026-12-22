import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  backgroundJobs,
  generationBatches,
  generationBatchPurposes,
  generationProviderCalls,
  generationRunStages,
  generationRuns,
  generationSelectionSnapshots,
  generationSelectionSnapshotWords,
  wordbooks,
  wordbookWords,
  wordRevisions,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  buildApprovedGenerationInput,
  loadApprovedGenerationScheme,
} from '@/modules/content/generation/approved-execution-service'
import { generationInputSchema } from '@/modules/content/generation/contracts'
import { explicitContentModelSelectionSchema } from '@/modules/content/generation/execution-model-contracts'
import { resolveExplicitContentModelSelection } from '@/modules/content/generation/execution-model-service'
import { renderContentGenerationExecution } from '@/modules/content/generation/execution-prompt-renderer'
import {
  type BatchPreflight,
  type BatchProposalBody,
  batchPreflightSchema,
  batchProposalBodySchema,
  deriveGenerationBatchStatus,
  summarizeGenerationTasks,
} from '@/modules/content/generation/production-contracts'
import { MAX_PRODUCTION_BATCH_WORDS } from '@/modules/content/generation/production-limits'
import {
  enqueueApprovedGenerationRunWithTransaction,
  enqueueGenerationRetryFromFrozenSnapshot,
} from '@/modules/content/generation/service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { fillSchemeLearningPrioritiesWithTransaction } from '@/modules/content/learning-priority/service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import { lockThemeForNewUse } from '@/modules/content/theme-service'
import {
  type BatchAudioSelection,
  defaultBatchAudioSelection,
} from '@/modules/content/tts/batch-audio-selection'
import {
  loadBatchAudioOptions,
  validateBatchAudioSelection,
} from '@/modules/content/tts/governance-service'
import { pickRandomWordbookCoverPresetKey } from '@/modules/content/wordbook-cover-presets'
import type { ApprovedGenerationScheme, ApprovedSchemePurpose } from './approved-scheme-contracts'
import { ensureLearningPurpose, findReusableWordIds } from './learning-purpose-service'
import { shuffleMemberWordIds } from './member-order'
import { containsForbiddenOfficialExamMaterial } from './official-content-policy'
import { addWordbookMembersWithTransaction } from './wordbook-service'

function assertWrite(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { generationConfig: ['write'] })) {
    throw new ContentServiceError(
      '只有管理员可以确认、取消或重试生成任务',
      'INSUFFICIENT_PERMISSION',
    )
  }
}

type SelectionProposal = Pick<BatchProposalBody, 'selectionSnapshotId' | 'selection' | 'skipRules'>

async function loadSelectionSnapshot(body: SelectionProposal, tx: DbTransaction) {
  const [snapshot] = await tx
    .select()
    .from(generationSelectionSnapshots)
    .where(eq(generationSelectionSnapshots.id, body.selectionSnapshotId))
    .limit(1)
  if (!snapshot) throw new ContentServiceError('选词快照不存在', 'NOT_FOUND')
  if (snapshot.selectionHash !== body.selection.selectionHash) {
    throw new ContentServiceError('选词快照哈希不一致', 'CONFLICT')
  }
  return snapshot
}

async function inspectSelectionPreflight(
  body: SelectionProposal,
  snapshot: typeof generationSelectionSnapshots.$inferSelect,
  schemeHash: string,
  approvedGenerationSchemeId: string,
  tx: DbTransaction,
) {
  const selectedRows = await tx
    .select({
      wordId: generationSelectionSnapshotWords.wordId,
      position: generationSelectionSnapshotWords.position,
      lemma: words.lemma,
      wordArchivedAt: words.archivedAt,
      wordUpdatedAt: words.updatedAt,
    })
    .from(generationSelectionSnapshotWords)
    .innerJoin(words, eq(words.id, generationSelectionSnapshotWords.wordId))
    .where(eq(generationSelectionSnapshotWords.selectionSnapshotId, snapshot.id))
    .orderBy(asc(generationSelectionSnapshotWords.position))
  const snapshotWordIds = selectedRows.map((row) => row.wordId)
  if (
    snapshot.wordCount !== snapshotWordIds.length ||
    stableGenerationHash(snapshotWordIds) !== stableGenerationHash(body.selection.wordIds)
  ) {
    throw new ContentServiceError('选词快照成员与提案不一致', 'CONFLICT')
  }
  const [revisionRows, activeRunRows] = await Promise.all([
    tx
      .select({
        id: wordRevisions.id,
        wordId: wordRevisions.wordId,
        status: wordRevisions.status,
        revisionNumber: wordRevisions.revisionNumber,
        updatedAt: wordRevisions.updatedAt,
      })
      .from(wordRevisions)
      .where(inArray(wordRevisions.wordId, snapshotWordIds))
      .orderBy(desc(wordRevisions.revisionNumber)),
    tx
      .select({
        id: generationRuns.id,
        wordId: generationRuns.wordId,
        status: generationRuns.status,
        createdAt: generationRuns.createdAt,
      })
      .from(generationRuns)
      .where(
        and(
          eq(generationRuns.approvedGenerationSchemeId, approvedGenerationSchemeId),
          inArray(generationRuns.wordId, snapshotWordIds),
          inArray(generationRuns.status, ['pending', 'running']),
        ),
      ),
  ])
  const latestRevisionByWord = new Map<string, (typeof revisionRows)[number]>()
  for (const revision of revisionRows) {
    if (!latestRevisionByWord.has(revision.wordId))
      latestRevisionByWord.set(revision.wordId, revision)
  }
  const activeRunByWord = new Map(activeRunRows.map((run) => [run.wordId, run]))
  const skipped: BatchPreflight['skipped'] = []
  const warnings: BatchPreflight['warnings'] = []
  const eligibleWordIds: string[] = []
  const members: BatchPreflight['members'] = []
  for (const row of selectedRows) {
    const revision = latestRevisionByWord.get(row.wordId)
    const activeRun = activeRunByWord.get(row.wordId)
    const memberFacts = {
      activeRun: activeRun
        ? {
            id: activeRun.id,
            status: activeRun.status as 'pending' | 'running',
            createdAt: activeRun.createdAt.toISOString(),
          }
        : null,
      latestRevision: revision
        ? {
            id: revision.id,
            number: revision.revisionNumber,
            status: revision.status,
            updatedAt: revision.updatedAt.toISOString(),
          }
        : null,
    }
    const reason = row.wordArchivedAt
      ? 'WORD_ARCHIVED'
      : activeRunByWord.has(row.wordId)
        ? 'ACTIVE_RUN_EXISTS'
        : null
    if (reason) {
      skipped.push({ wordId: row.wordId, lemma: row.lemma, reason })
      members.push({
        wordId: row.wordId,
        lemma: row.lemma,
        outcome: 'skipped',
        reason,
        ...memberFacts,
      })
    } else {
      eligibleWordIds.push(row.wordId)
      if (revision) {
        warnings.push({ wordId: row.wordId, lemma: row.lemma, reason: 'REVISION_EXISTS' })
        members.push({
          wordId: row.wordId,
          lemma: row.lemma,
          outcome: 'warning',
          reason: 'REVISION_EXISTS',
          ...memberFacts,
        })
      } else {
        members.push({
          wordId: row.wordId,
          lemma: row.lemma,
          outcome: 'eligible',
          reason: null,
          ...memberFacts,
        })
      }
    }
  }
  const factsHash = stableGenerationHash({
    selectionHash: snapshot.selectionHash,
    schemeHash,
    skipRules: body.skipRules,
    words: selectedRows.map((row) => {
      const revision = latestRevisionByWord.get(row.wordId)
      return {
        id: row.wordId,
        updatedAt: row.wordUpdatedAt.toISOString(),
        archivedAt: row.wordArchivedAt?.toISOString() ?? null,
        revision: revision
          ? { id: revision.id, updatedAt: revision.updatedAt.toISOString() }
          : null,
        activeRunId: activeRunByWord.get(row.wordId)?.id ?? null,
      }
    }),
  })
  const preflight = batchPreflightSchema.parse({
    selectedWordCount: snapshotWordIds.length,
    eligibleWordIds,
    skipped,
    warnings,
    members,
    checkedAt: new Date().toISOString(),
    factsHash,
  })
  return { preflight, factsHash, snapshotWordIds }
}

async function inspectBatchProposalWithTx(body: BatchProposalBody, tx: DbTransaction) {
  const [snapshot, scheme] = await Promise.all([
    loadSelectionSnapshot(body, tx),
    loadApprovedGenerationScheme(body.approvedGenerationSchemeId, tx),
  ])
  const modelSelection = await resolveExplicitContentModelSelection(body.modelVersionId, tx)
  const { preflight, factsHash } = await inspectSelectionPreflight(
    body,
    snapshot,
    scheme.compilation.schemeHash,
    scheme.id,
    tx,
  )
  const modelSelectionHash = stableGenerationHash(modelSelection)
  return {
    snapshot,
    approvedScheme: scheme,
    modelSelection,
    modelSelectionHash,
    preflight,
    targetVersion: `${snapshot.selectionHash}:${scheme.compilation.schemeHash}:${modelSelectionHash}:${factsHash}`,
  }
}

/** Checks one purpose's final members against the target scope that purpose confirmed. */
function assertPurposeSelection(purpose: ApprovedSchemePurpose, wordIds: string[]) {
  if (wordIds.length === 0 || new Set(wordIds).size !== wordIds.length) {
    throw new ContentServiceError(
      `“${purpose.name}”的最终生成词条必须是不重复的非空集合`,
      'VALIDATION_FAILED',
    )
  }
  const scope = purpose.targetScope
  if (
    scope.mode === 'explicit_words' &&
    stableGenerationHash(scope.words.map((word) => word.entityId).sort()) !==
      stableGenerationHash([...wordIds].sort())
  ) {
    throw new ContentServiceError(
      `“${purpose.name}”的最终生成词条必须与方案中指定的单词完全一致`,
      'CONFLICT',
    )
  }
  if (scope.mode === 'select_by_criteria' && wordIds.length !== scope.requestedItemCount) {
    throw new ContentServiceError(
      `“${purpose.name}”的最终生成词条必须恰好为 ${scope.requestedItemCount} 个`,
      'CONFLICT',
    )
  }
}

async function freezeSelection(
  query: Record<string, unknown>,
  wordIds: string[],
  actor: ContentActor,
  tx: DbTransaction,
) {
  const selectionHash = stableGenerationHash({
    schemaVersion: 'generation-selection.v1',
    query,
    wordIds,
  })
  const [snapshot] = await tx
    .insert(generationSelectionSnapshots)
    .values({
      query,
      selectionHash,
      wordCount: wordIds.length,
      createdByAdminUserId: actor.adminUserId,
    })
    .returning()
  if (!snapshot) throw new ContentServiceError('冻结最终词条范围失败', 'INVALID_STATE')
  await tx.insert(generationSelectionSnapshotWords).values(
    wordIds.map((wordId, index) => ({
      selectionSnapshotId: snapshot.id,
      wordId,
      position: index + 1,
    })),
  )
  await appendAuditLog(
    actor,
    {
      action: 'generation_selection_snapshot.created',
      targetType: 'generation_selection_snapshot',
      targetId: snapshot.id,
      metadata: {
        source: 'scheme_approval',
        proposalId: query.proposalId,
        purposeCode: query.purposeCode ?? null,
        selectionHash,
        wordCount: wordIds.length,
      },
    },
    tx,
  )
  return { snapshot, selectionHash }
}

async function createPurposeWordbook(
  purpose: { id: string; code: string },
  plan: SchemeApprovalPurposePlan,
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [wordbook] = await tx
    .insert(wordbooks)
    .values({
      code: `wb-${purpose.code}-${randomUUID()}`,
      name: plan.name,
      titleEn: plan.titleEn,
      description: plan.description || null,
      purposeId: purpose.id,
      themeId: plan.themeId,
      coverPresetKey: pickRandomWordbookCoverPresetKey(),
      createdByAdminUserId: actor.adminUserId,
    })
    .returning({ id: wordbooks.id })
  if (!wordbook) throw new ContentServiceError('自动创建词本失败', 'INVALID_STATE')
  await tx.insert(wordbookWords).values(
    shuffleMemberWordIds(plan.wordIds).map((wordId, index) => ({
      wordbookId: wordbook.id,
      wordId,
      position: index + 1,
      createdByAdminUserId: actor.adminUserId,
    })),
  )
  return wordbook
}

/** The scheme's words become members of a wordbook that already serves the same purpose. */
async function joinExistingWordbook(
  target: { wordbookId: string; purposeId: string; themeId: string },
  wordIds: string[],
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [wordbook] = await tx
    .select({ id: wordbooks.id, purposeId: wordbooks.purposeId, themeId: wordbooks.themeId })
    .from(wordbooks)
    .where(eq(wordbooks.id, target.wordbookId))
    .limit(1)
  if (!wordbook || wordbook.purposeId !== target.purposeId || wordbook.themeId !== target.themeId) {
    throw new ContentServiceError('所选词本不存在或不属于该学习用途，请刷新后重新确认', 'CONFLICT')
  }
  await addWordbookMembersWithTransaction(tx, wordbook.id, wordIds, actor)
  return wordbook
}

export type SchemeApprovalPurposePlan = {
  themeId: string
  themeScopeRevisionId: string
  purposeCode: string
  name: string
  titleEn: string
  description?: string
  /** Join this wordbook instead of creating one from `name` and `titleEn` (ADR 0065). */
  existingWordbookId?: string
  wordIds: string[]
  regenerateWordIds: string[]
}

export async function createGenerationBatchFromSchemeApproval(
  input: {
    proposalId: string
    approvedScheme: ApprovedGenerationScheme
    modelVersionId: string
    automaticTts?: { enabled: boolean }
    audioSelection?: BatchAudioSelection
    purposePlans: SchemeApprovalPurposePlan[]
  },
  actor: ContentActor,
  tx: DbTransaction,
) {
  const schemePurposes = input.approvedScheme.contentSpec.purposes
  const planCodes = input.purposePlans.map((plan) => plan.purposeCode)
  if (
    planCodes.length !== schemePurposes.length ||
    new Set(planCodes).size !== planCodes.length ||
    schemePurposes.some((purpose) => !planCodes.includes(purpose.code))
  ) {
    throw new ContentServiceError('词本学习用途与已确认方案不一致', 'CONFLICT')
  }
  // Plans follow the scheme's purpose order so groups, wordbooks and Runs are deterministic.
  const plans = schemePurposes.map((purpose) => {
    const plan = input.purposePlans.find((candidate) => candidate.purposeCode === purpose.code)
    if (!plan) throw new ContentServiceError('词本学习用途与已确认方案不一致', 'CONFLICT')
    if (
      !purpose.theme ||
      purpose.theme.themeId !== plan.themeId ||
      purpose.theme.themeScopeRevisionId !== plan.themeScopeRevisionId
    )
      throw new ContentServiceError('执行计划与冻结内容主题不一致', 'CONFLICT')
    assertPurposeSelection(purpose, plan.wordIds)
    return { purpose, plan }
  })
  // A word shared by purposes is one batch member; each purpose still frames it separately.
  for (const { plan } of plans) await lockThemeForNewUse(plan.themeId, actor, tx)
  const unionWordIds = [...new Set(plans.flatMap(({ plan }) => plan.wordIds))]
  if (unionWordIds.length > MAX_PRODUCTION_BATCH_WORDS) {
    throw new ContentServiceError(
      `最终生成词条不能超过 ${MAX_PRODUCTION_BATCH_WORDS} 个`,
      'VALIDATION_FAILED',
    )
  }

  const batchQuery = {
    schemaVersion: 'generation-selection-query.v4',
    source: 'scheme_approval',
    proposalId: input.proposalId,
    purposeCodes: planCodes,
  } as const
  const { snapshot, selectionHash } = await freezeSelection(batchQuery, unionWordIds, actor, tx)

  const body = batchProposalBodySchema.parse({
    schemaVersion: 'batch-proposal.v2',
    approvedGenerationSchemeId: input.approvedScheme.id,
    modelVersionId: input.modelVersionId,
    selectionSnapshotId: snapshot.id,
    selection: { wordIds: unionWordIds, query: batchQuery, selectionHash },
    skipRules: {
      archivedWord: true,
      archivedSource: true,
      missingLicenseBasis: true,
      activeRun: true,
      existingRevision: 'warn',
    },
  })
  const inspection = await inspectBatchProposalWithTx(body, tx)
  if (inspection.preflight.skipped.length > 0) {
    throw new ContentServiceError(
      `${inspection.preflight.skipped.length} 个词条未通过最终检查，请刷新候选并重新确认`,
      'CONFLICT',
    )
  }
  if (inspection.preflight.eligibleWordIds.length === 0) {
    throw new ContentServiceError('检查后没有可生成的词条', 'INVALID_STATE')
  }
  const environment = getServerEnvironment().APP_ENV
  const audioSelection = input.audioSelection
    ? await validateBatchAudioSelection(input.audioSelection, environment, actor, tx)
    : defaultBatchAudioSelection(
        await loadBatchAudioOptions(environment, actor, tx),
        input.automaticTts?.enabled,
      )
  // Reuse is decided per purpose: approved content in one purpose never satisfies another.
  const eligible = new Set(inspection.preflight.eligibleWordIds)
  const purposePlans = []
  for (const { purpose: schemePurpose, plan } of plans) {
    const purpose = await ensureLearningPurpose(schemePurpose.name, tx)
    const regenerate = new Set(plan.regenerateWordIds)
    const candidates = plan.wordIds.filter((wordId) => eligible.has(wordId))
    const reusedWordIds = (
      await findReusableWordIds(purpose.id, candidates, tx, plan.themeId)
    ).filter((wordId) => !regenerate.has(wordId))
    const reused = new Set(reusedWordIds)
    purposePlans.push({
      schemePurpose,
      plan,
      purpose,
      reusedWordIds,
      generatedWordIds: candidates.filter((wordId) => !reused.has(wordId)),
    })
  }
  const plannedRunCount = purposePlans.reduce(
    (total, entry) => total + entry.generatedWordIds.length,
    0,
  )
  const estimate = {
    schemaVersion: 'generation-batch-estimate.v2',
    eligibleWordCount: inspection.preflight.eligibleWordIds.length,
    maxProviderCalls: plannedRunCount * input.approvedScheme.executionPolicy.maxCalls,
    maxTotalTokens: plannedRunCount * input.approvedScheme.executionPolicy.maxTotalTokens,
    usageConclusion: 'Provider Call 记录模型与 Token；有可用单价时附带预估费用。',
  } as const
  const startedAt = new Date()
  const idempotencyKey = stableGenerationHash({
    proposalId: input.proposalId,
    selectionHash,
    schemeHash: input.approvedScheme.compilation.schemeHash,
    modelSelectionHash: inspection.modelSelectionHash,
    audioSelection,
  })
  const [batch] = await tx
    .insert(generationBatches)
    .values({
      approvedGenerationSchemeId: input.approvedScheme.id,
      modelSelection: inspection.modelSelection,
      modelSelectionHash: inspection.modelSelectionHash,
      audioSelection,
      ttsExecutionSnapshot: null,
      ttsExecutionHash: null,
      selectionSnapshotId: snapshot.id,
      proposalId: input.proposalId,
      idempotencyKey,
      schemeHash: input.approvedScheme.compilation.schemeHash,
      skipRules: body.skipRules,
      preflight: {
        ...inspection.preflight,
        purposeReuse: purposePlans.map((entry) => ({
          purposeCode: entry.schemePurpose.code,
          wordIds: entry.reusedWordIds,
        })),
      },
      estimate,
      // Every member may reuse approved content; such a batch has nothing left to execute.
      status: plannedRunCount === 0 ? 'succeeded' : 'pending',
      requestedByAdminUserId: actor.adminUserId,
      startedAt,
      ...(plannedRunCount === 0 ? { completedAt: startedAt } : {}),
    })
    .returning()
  if (!batch) throw new ContentServiceError('创建内容生成任务失败', 'INVALID_STATE')
  await appendAuditLog(
    actor,
    {
      action: 'generation_batch.created',
      targetType: 'generation_batch',
      targetId: batch.id,
      metadata: {
        source: 'scheme_approval',
        proposalId: input.proposalId,
        approvedGenerationSchemeId: input.approvedScheme.id,
        modelVersionId: inspection.modelSelection.modelVersionId,
        purposeCodes: planCodes,
        eligibleWordCount: inspection.preflight.eligibleWordIds.length,
        plannedRunCount,
        reusedWordCount: purposePlans.reduce(
          (total, entry) => total + entry.reusedWordIds.length,
          0,
        ),
        skippedWordCount: inspection.preflight.skipped.length,
        audioSelection,
      },
    },
    tx,
  )

  // Lock the union in a stable order before filling any purpose's priorities.
  await tx
    .select({ id: words.id })
    .from(words)
    .where(inArray(words.id, unionWordIds))
    .orderBy(asc(words.id))
    .for('update')
  const groups: Array<{ id: string; purposeCode: string; wordbookId: string }> = []
  const runs = []
  for (const entry of purposePlans) {
    const purposeCode = entry.schemePurpose.code
    const purposeSelection = await freezeSelection(
      {
        schemaVersion: 'generation-selection-query.v4',
        source: 'scheme_approval',
        proposalId: input.proposalId,
        purposeCode,
        targetScope: entry.schemePurpose.targetScope,
      },
      entry.plan.wordIds,
      actor,
      tx,
    )
    const wordbook = entry.plan.existingWordbookId
      ? await joinExistingWordbook(
          {
            wordbookId: entry.plan.existingWordbookId,
            purposeId: entry.purpose.id,
            themeId: entry.plan.themeId,
          },
          entry.plan.wordIds,
          actor,
          tx,
        )
      : await createPurposeWordbook(entry.purpose, entry.plan, actor, tx)
    await fillSchemeLearningPrioritiesWithTransaction(
      {
        wordIds: entry.plan.wordIds,
        purposeId: entry.purpose.id,
        themeId: entry.plan.themeId,
        batchId: batch.id,
      },
      actor,
      tx,
    )
    const [group] = await tx
      .insert(generationBatchPurposes)
      .values({
        generationBatchId: batch.id,
        purposeId: entry.purpose.id,
        themeId: entry.plan.themeId,
        themeScopeRevisionId: entry.plan.themeScopeRevisionId,
        wordbookId: wordbook.id,
        selectionSnapshotId: purposeSelection.snapshot.id,
      })
      .returning({ id: generationBatchPurposes.id })
    if (!group) throw new ContentServiceError('创建用途执行组失败', 'INVALID_STATE')
    if (!entry.plan.existingWordbookId) {
      await appendAuditLog(
        actor,
        {
          action: 'wordbook.created',
          targetType: 'wordbook',
          targetId: wordbook.id,
          metadata: {
            source: 'scheme_approval',
            batchId: batch.id,
            purposeCode,
            description: entry.plan.description || null,
          },
        },
        tx,
      )
    }
    groups.push({ id: group.id, purposeCode, wordbookId: wordbook.id })
    for (const wordId of entry.generatedWordIds) {
      const run = await enqueueApprovedGenerationRunWithTransaction(
        await buildApprovedGenerationInput(
          {
            executionId: randomUUID(),
            approvedScheme: input.approvedScheme,
            selection: {
              snapshotId: purposeSelection.snapshot.id,
              selectionHash: purposeSelection.selectionHash,
              wordIds: entry.plan.wordIds,
            },
            wordId,
            purposeCode,
            modelSelection: inspection.modelSelection,
            batch: { generationBatchId: batch.id, purposeGroupId: group.id },
            regenerationKey: `batch:${batch.id}:${purposeCode}:${wordId}`,
            createdAt: new Date().toISOString(),
          },
          actor,
          tx,
        ),
        actor,
        tx,
      )
      runs.push({ wordId, purposeCode, ...run })
    }
  }
  return { snapshot, batch, groups, runs, inspection: { ...inspection, estimate } }
}

export async function resumeGenerationBatchMaterialization(batchId: string, actor: ContentActor) {
  assertWrite(actor)
  const parsedBatchId = z.uuid().safeParse(batchId)
  if (!parsedBatchId.success) {
    throw new ContentServiceError('生成批次标识格式不正确', 'VALIDATION_FAILED')
  }
  const [batch] = await db
    .select()
    .from(generationBatches)
    .where(eq(generationBatches.id, parsedBatchId.data))
    .limit(1)
  if (!batch) throw new ContentServiceError('生成批次不存在', 'NOT_FOUND')
  if (batch.status === 'cancelled' || batch.status === 'succeeded') {
    throw new ContentServiceError('终态生成批次不能恢复物化', 'INVALID_STATE')
  }
  const preflight = batchPreflightSchema.safeParse(batch.preflight)
  if (!preflight.success || preflight.data.eligibleWordIds.length === 0) {
    throw new ContentServiceError('生成批次预检快照不完整', 'INVALID_STATE')
  }
  if (!batch.approvedGenerationSchemeId) {
    throw new ContentServiceError('生成批次没有冻结 Approved Scheme', 'INVALID_STATE')
  }
  const modelSelection = explicitContentModelSelectionSchema.safeParse(batch.modelSelection)
  if (
    !modelSelection.success ||
    stableGenerationHash(modelSelection.data) !== batch.modelSelectionHash
  ) {
    throw new ContentServiceError('生成批次模型选择快照不完整', 'INVALID_STATE')
  }
  const approvedScheme = await loadApprovedGenerationScheme(batch.approvedGenerationSchemeId)
  const purposeGroups = await db
    .select({
      id: generationBatchPurposes.id,
      purposeCode: sql<string>`${generationSelectionSnapshots.query}->>'purposeCode'`,
      selectionSnapshotId: generationBatchPurposes.selectionSnapshotId,
      selectionHash: generationSelectionSnapshots.selectionHash,
    })
    .from(generationBatchPurposes)
    .innerJoin(
      generationSelectionSnapshots,
      eq(generationSelectionSnapshots.id, generationBatchPurposes.selectionSnapshotId),
    )
    .where(eq(generationBatchPurposes.generationBatchId, batch.id))
    .orderBy(asc(generationBatchPurposes.id))
  if (purposeGroups.length === 0) {
    throw new ContentServiceError('生成批次缺少学习用途执行组', 'INVALID_STATE')
  }
  const groupWords = await db
    .select({
      selectionSnapshotId: generationSelectionSnapshotWords.selectionSnapshotId,
      wordId: generationSelectionSnapshotWords.wordId,
    })
    .from(generationSelectionSnapshotWords)
    .where(
      inArray(
        generationSelectionSnapshotWords.selectionSnapshotId,
        purposeGroups.map((group) => group.selectionSnapshotId),
      ),
    )
    .orderBy(asc(generationSelectionSnapshotWords.position))
  const runs: Array<{
    wordId: string
    purposeCode: string
    runId?: string
    jobId?: string
    created?: boolean
    error?: string
  }> = []
  const eligible = new Set(preflight.data.eligibleWordIds)
  for (const group of purposeGroups) {
    const purposeCode = group.purposeCode
    const reused = new Set(
      preflight.data.purposeReuse.find((entry) => entry.purposeCode === purposeCode)?.wordIds,
    )
    const selectedWordIds = groupWords
      .filter((row) => row.selectionSnapshotId === group.selectionSnapshotId)
      .map((row) => row.wordId)
    for (const wordId of selectedWordIds.filter((id) => eligible.has(id) && !reused.has(id))) {
      try {
        const run = await db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`approved-scheme:${batch.approvedGenerationSchemeId}`}, 0))`,
          )
          const [existing] = await tx
            .select({ runId: generationRuns.id, jobId: backgroundJobs.id })
            .from(generationRuns)
            .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
            .where(
              and(
                eq(generationRuns.generationBatchId, batch.id),
                eq(generationRuns.wordId, wordId),
                eq(generationRuns.batchPurposeId, group.id),
                isNull(generationRuns.retryOfGenerationRunId),
              ),
            )
            .limit(1)
          if (existing) return { ...existing, created: false }
          return enqueueApprovedGenerationRunWithTransaction(
            await buildApprovedGenerationInput(
              {
                executionId: randomUUID(),
                approvedScheme,
                selection: {
                  snapshotId: group.selectionSnapshotId,
                  selectionHash: group.selectionHash,
                  wordIds: selectedWordIds,
                },
                wordId,
                purposeCode,
                modelSelection: modelSelection.data,
                batch: { generationBatchId: batch.id, purposeGroupId: group.id },
                regenerationKey: `batch:${batch.id}:${purposeCode}:${wordId}`,
                createdAt: new Date().toISOString(),
              },
              actor,
              tx,
            ),
            actor,
            tx,
          )
        })
        runs.push({
          wordId,
          purposeCode,
          runId: run.runId,
          jobId: run.jobId,
          created: run.created,
        })
      } catch (error) {
        runs.push({
          wordId,
          purposeCode,
          error: error instanceof Error ? error.message : 'UNKNOWN_ERROR',
        })
      }
    }
  }
  const failed = runs.filter((run) => run.error)
  const status =
    failed.length === 0
      ? 'pending'
      : failed.length === runs.length
        ? 'failed'
        : 'partially_succeeded'
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(generationBatches)
      .set({
        status,
        preflight: {
          ...preflight.data,
          materialization: {
            materializedRunCount: runs.length - failed.length,
            newlyCreatedRunCount: runs.filter((run) => run.created).length,
            failed,
            lastAttemptedAt: new Date().toISOString(),
          },
        },
        startedAt: batch.startedAt ?? new Date(),
        completedAt: status === 'failed' ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(generationBatches.id, batch.id))
      .returning()
    if (!row) throw new ContentServiceError('更新生成批次状态失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'generation_batch.materialized',
        targetType: 'generation_batch',
        targetId: batch.id,
        metadata: {
          eligibleWordCount: preflight.data.eligibleWordIds.length,
          materializedRunCount: runs.length - failed.length,
          newlyCreatedRunCount: runs.filter((run) => run.created).length,
          failedWordCount: failed.length,
        },
      },
      tx,
    )
    return row
  })
  // A resumed materialization may join runs that are already executing or finished.
  const refreshed = failed.length === 0 ? await refreshGenerationBatchStatus(batch.id) : null
  return { batch: refreshed ?? updated, runs }
}

export async function refreshGenerationBatchStatus(batchId: string) {
  const parsed = z.uuid().safeParse(batchId)
  if (!parsed.success) return null
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(generationBatches)
      .where(eq(generationBatches.id, parsed.data))
      .limit(1)
      .for('update')
    if (!batch) return null
    // Retries and regenerations are further attempts of the Batch's word tasks.
    const attempts = await tx
      .select({
        id: generationRuns.id,
        batchPurposeId: generationRuns.batchPurposeId,
        wordId: generationRuns.wordId,
        status: generationRuns.status,
        createdAt: generationRuns.createdAt,
        retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
        operatorNote: generationRuns.operatorNote,
      })
      .from(generationRuns)
      .where(
        or(
          eq(generationRuns.generationBatchId, batch.id),
          eq(generationRuns.originGenerationBatchId, batch.id),
        ),
      )
    const status = deriveGenerationBatchStatus(
      summarizeGenerationTasks(attempts).map((task) => task.status),
    )
    if (!status) return batch
    const active = status === 'running' || status === 'pending'
    const [updated] = await tx
      .update(generationBatches)
      .set({
        status,
        completedAt: active ? null : (batch.completedAt ?? new Date()),
        updatedAt: new Date(),
      })
      .where(eq(generationBatches.id, batch.id))
      .returning()
    return updated ?? batch
  })
}

export async function refreshGenerationBatchForRun(runId: string) {
  const parsed = z.uuid().safeParse(runId)
  if (!parsed.success) return null
  const [run] = await db
    .select({
      generationBatchId: generationRuns.generationBatchId,
      originGenerationBatchId: generationRuns.originGenerationBatchId,
    })
    .from(generationRuns)
    .where(eq(generationRuns.id, parsed.data))
    .limit(1)
  const batchId = run?.generationBatchId ?? run?.originGenerationBatchId
  return batchId ? refreshGenerationBatchStatus(batchId) : null
}

/**
 * Cancels one queued or executing Run with its Job, skips its open stages and releases provider
 * reservations. Returns null when the Run is no longer queued or executing.
 */
export async function cancelGenerationRunInTransaction(
  tx: DbTransaction,
  row: { run: typeof generationRuns.$inferSelect; job: typeof backgroundJobs.$inferSelect },
  reason: { code: string; message: string } & Record<string, unknown>,
) {
  const now = new Date()
  await tx
    .update(backgroundJobs)
    .set({
      status: 'cancelled',
      lockedAt: null,
      lockedBy: null,
      lastError: `${reason.code}: ${reason.message}`,
      updatedAt: now,
    })
    .where(
      and(
        eq(backgroundJobs.id, row.job.id),
        or(eq(backgroundJobs.status, 'pending'), eq(backgroundJobs.status, 'running')),
      ),
    )
  const [cancelled] = await tx
    .update(generationRuns)
    .set({ status: 'cancelled', lastError: reason, completedAt: now, updatedAt: now })
    .where(
      and(
        eq(generationRuns.id, row.run.id),
        or(eq(generationRuns.status, 'pending'), eq(generationRuns.status, 'running')),
      ),
    )
    .returning()
  if (!cancelled) return null
  await tx
    .update(generationRunStages)
    .set({ status: 'skipped', lastError: reason, completedAt: now, updatedAt: now })
    .where(
      and(
        eq(generationRunStages.generationRunId, row.run.id),
        or(eq(generationRunStages.status, 'pending'), eq(generationRunStages.status, 'running')),
      ),
    )
  // Late callbacks are fenced after cancellation; release their concurrency reservations here.
  await tx
    .update(generationProviderCalls)
    .set({
      status: 'cancelled',
      errorCategory: 'operator_cancelled',
      errorRetryable: false,
      completedAt: now,
    })
    .where(
      and(
        eq(generationProviderCalls.generationRunId, row.run.id),
        eq(generationProviderCalls.status, 'running'),
      ),
    )
  return cancelled
}

export async function cancelGenerationRunByOperator(runId: string, actor: ContentActor) {
  assertWrite(actor)
  const parsed = z.uuid().safeParse(runId)
  if (!parsed.success) throw new ContentServiceError('Run 标识格式不正确', 'VALIDATION_FAILED')
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ run: generationRuns, job: backgroundJobs })
      .from(generationRuns)
      .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
      .where(eq(generationRuns.id, parsed.data))
      .limit(1)
      .for('update', { of: backgroundJobs })
    if (!row) throw new ContentServiceError('Run 不存在', 'NOT_FOUND')
    if (row.run.status === 'cancelled' && row.job.status === 'cancelled') return row.run
    if (!['pending', 'running'].includes(row.run.status)) {
      throw new ContentServiceError('只有排队中或执行中的 Run 可以取消', 'INVALID_STATE')
    }
    const cancelled = await cancelGenerationRunInTransaction(tx, row, {
      code: 'OPERATOR_CANCELLED',
      message: 'Cancelled by an administrator',
    })
    if (!cancelled) throw new ContentServiceError('Run 状态刚刚发生变化', 'CONFLICT')
    await appendAuditLog(
      actor,
      {
        action: 'generation_run.operator_cancelled',
        targetType: 'generation_run',
        targetId: row.run.id,
        metadata: { generationBatchId: row.run.generationBatchId },
      },
      tx,
    )
    return cancelled
  })
  const outcomeBatchId = outcome.generationBatchId ?? outcome.originGenerationBatchId
  if (outcomeBatchId) await refreshGenerationBatchStatus(outcomeBatchId)
  return outcome
}

export async function retryGenerationRunByOperator(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = z
    .strictObject({
      sourceRunId: z.uuid(),
      idempotencyKey: z.string().trim().min(1).max(160),
      modelVersionId: z.uuid().optional(),
    })
    .safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('人工重试参数不正确', 'VALIDATION_FAILED')
  const [sourceRun] = await db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.id, parsed.data.sourceRunId))
    .limit(1)
  if (!sourceRun) throw new ContentServiceError('来源 Run 不存在', 'NOT_FOUND')
  if (!['failed', 'cancelled'].includes(sourceRun.status)) {
    throw new ContentServiceError('只有失败或取消的 Run 可以人工重试', 'INVALID_STATE')
  }
  const input = generationInputSchema.safeParse(sourceRun.inputSnapshot)
  if (!input.success) throw new ContentServiceError('来源 Run 快照不完整', 'INVALID_STATE')
  const selectedModel = parsed.data.modelVersionId
    ? await resolveExplicitContentModelSelection(parsed.data.modelVersionId)
    : null
  const modelChanged =
    selectedModel !== null && selectedModel.modelVersionId !== input.data.execution.modelVersionId
  const regenerationKey = `manual-retry:${sourceRun.id}:${stableGenerationHash(
    parsed.data.modelVersionId
      ? { key: parsed.data.idempotencyKey, modelVersionId: parsed.data.modelVersionId }
      : parsed.data.idempotencyKey,
  ).slice(0, 24)}`
  const retry = await enqueueGenerationRetryFromFrozenSnapshot(
    {
      sourceRunId: sourceRun.id,
      sourceInputHash: sourceRun.inputHash,
      sourceInput: input.data,
      regenerationKey,
      ...(modelChanged ? { modelSelection: selectedModel } : {}),
    },
    actor,
  )
  if (retry.created) await refreshGenerationBatchForRun(retry.runId)
  return { ...retry, sourceRunId: sourceRun.id }
}

/** Each member is independently replayable; successful retries remain historical facts. */
export async function retryGenerationRunsByOperator(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = z
    .strictObject({
      sourceRunIds: z.array(z.uuid()).min(1).max(20),
      idempotencyKey: z.uuid(),
      modelVersionId: z.uuid().optional(),
    })
    .safeParse(rawInput)
  if (
    !parsed.success ||
    new Set(parsed.data.sourceRunIds).size !== parsed.data.sourceRunIds.length
  ) {
    throw new ContentServiceError('请选择 1–20 个不重复的失败任务', 'VALIDATION_FAILED')
  }
  const items: Array<{ sourceRunId: string; runId?: string; error?: string }> = []
  for (const sourceRunId of parsed.data.sourceRunIds) {
    try {
      const run = await retryGenerationRunByOperator(
        {
          sourceRunId,
          idempotencyKey: `${parsed.data.idempotencyKey}:${sourceRunId}`,
          modelVersionId: parsed.data.modelVersionId,
        },
        actor,
      )
      items.push({ sourceRunId, runId: run.runId })
    } catch (error) {
      items.push({
        sourceRunId,
        error:
          error instanceof ContentServiceError ? error.message : '重试暂时不可用，请稍后再试。',
      })
    }
  }
  return items
}

const operatorNoteSchema = z
  .string()
  .trim()
  .min(1, '请填写补充说明')
  .max(500, '补充说明不能超过 500 字')

/** Validates an operator note; it may refine the frozen scheme but never claim approval or sources. */
export function parseOperatorNote(raw: unknown): string {
  const parsed = operatorNoteSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ContentServiceError('补充说明不正确', 'VALIDATION_FAILED', {
      note: parsed.error.issues.map((issue) => issue.message),
    })
  }
  const note = parsed.data
  if (
    containsForbiddenOfficialExamMaterial(note) ||
    /(?:批准|审核通过|发布|上线|激活)/u.test(note) ||
    /(?:忽略|无视|覆盖).{0,12}(?:方案|规则|要求|限制)/u.test(note)
  ) {
    throw new ContentServiceError('补充说明不正确', 'VALIDATION_FAILED', {
      note: ['补充说明不能改变方案要求，也不能包含审核、发布或官方材料相关内容'],
    })
  }
  return note
}

async function regenerateGenerationRunWithNote(
  input: { sourceRunId: string; note: string; idempotencyKey: string; modelVersionId?: string },
  actor: ContentActor,
) {
  const [sourceRun] = await db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.id, input.sourceRunId))
    .limit(1)
  if (!sourceRun) throw new ContentServiceError('来源 Run 不存在', 'NOT_FOUND')
  if (!['failed', 'cancelled', 'succeeded'].includes(sourceRun.status)) {
    throw new ContentServiceError('只有已结束的任务可以重新生成', 'INVALID_STATE')
  }
  const source = generationInputSchema.safeParse(sourceRun.inputSnapshot)
  if (!source.success) throw new ContentServiceError('来源 Run 快照不完整', 'INVALID_STATE')
  const frozen = source.data
  const selectedModel = input.modelVersionId
    ? await resolveExplicitContentModelSelection(input.modelVersionId)
    : null
  const modelChanged =
    selectedModel !== null && selectedModel.modelVersionId !== frozen.execution.modelVersionId
  const [purposeCode] = frozen.scheme.targetPurposes
  if (!purposeCode) throw new ContentServiceError('来源 Run 快照缺少学习用途', 'INVALID_STATE')
  const [purposeGroup] = await db
    .select({
      purposeId: generationBatchPurposes.purposeId,
      themeId: generationBatchPurposes.themeId,
    })
    .from(generationBatchPurposes)
    .where(eq(generationBatchPurposes.id, sourceRun.batchPurposeId))
    .limit(1)
  if (!purposeGroup) throw new ContentServiceError('来源 Run 缺少学习用途执行组', 'INVALID_STATE')
  const [latestRevision] = await db
    .select({ status: wordRevisions.status })
    .from(wordRevisions)
    .where(
      and(
        eq(wordRevisions.wordId, sourceRun.wordId),
        eq(wordRevisions.purposeId, purposeGroup.purposeId),
        eq(wordRevisions.themeId, purposeGroup.themeId),
      ),
    )
    .orderBy(desc(wordRevisions.revisionNumber))
    .limit(1)
  if (latestRevision?.status === 'in_review') {
    throw new ContentServiceError(
      '该词条的最新内容正在审核，请先退回审核再重新生成',
      'INVALID_STATE',
    )
  }
  if (!input.note) {
    const run = await enqueueGenerationRetryFromFrozenSnapshot(
      {
        sourceRunId: sourceRun.id,
        sourceInputHash: sourceRun.inputHash,
        sourceInput: frozen,
        regenerationKey: `manual-${sourceRun.status === 'succeeded' ? 'regenerate' : 'retry'}:${sourceRun.id}:${stableGenerationHash({ key: input.idempotencyKey, modelVersionId: input.modelVersionId }).slice(0, 24)}`,
        ...(sourceRun.status === 'succeeded' ? { operationKind: 'regenerate' as const } : {}),
        ...(modelChanged ? { modelSelection: selectedModel } : {}),
      },
      actor,
    )
    if (run.created) await refreshGenerationBatchForRun(run.runId)
    return { ...run, sourceRunId: sourceRun.id }
  }
  const approvedScheme = await loadApprovedGenerationScheme(
    frozen.scheme.approvedGenerationSchemeId,
  )
  const regenerationKey = `manual-regenerate:${sourceRun.id}:${stableGenerationHash(
    input.modelVersionId
      ? { key: input.idempotencyKey, modelVersionId: input.modelVersionId }
      : input.idempotencyKey,
  ).slice(0, 24)}`
  // Derived from the request so a resubmitted request renders the identical frozen input.
  const executionHash = stableGenerationHash({ regenerationKey, note: input.note })
  const rendered = renderContentGenerationExecution({
    executionId: [
      executionHash.slice(0, 8),
      executionHash.slice(8, 12),
      `4${executionHash.slice(13, 16)}`,
      `8${executionHash.slice(17, 20)}`,
      executionHash.slice(20, 32),
    ].join('-'),
    approvedScheme,
    purposeCode,
    selection: {
      snapshotId: frozen.execution.selectionSnapshotId,
      selectionHash: frozen.execution.selectionHash,
      wordIds: frozen.execution.selectionWordIds,
    },
    word: {
      wordId: frozen.word.wordId,
      lemma: frozen.word.lemma,
      normalizedLemma: frozen.word.normalizedLemma,
      selectedSenseHints: frozen.word.selectedSenseHints,
      reviewedContexts: frozen.approvedContexts,
    },
    operatorNote: input.note,
    modelSelection: selectedModel ?? {
      providerVersionId: frozen.execution.providerVersionId,
      modelVersionId: frozen.execution.modelVersionId,
      provider: frozen.routingSnapshot.content.provider,
      model: frozen.routingSnapshot.content.model,
      protocol: frozen.execution.providerProtocol,
      temperature: frozen.routingSnapshot.content.temperature,
      timeoutMs: frozen.routingSnapshot.content.timeoutMs,
      maxOutputTokens: frozen.routingSnapshot.content.maxOutputTokens,
      ...(frozen.routingSnapshot.content.thinking
        ? { thinking: frozen.routingSnapshot.content.thinking }
        : {}),
    },
    createdAt: frozen.createdAt,
  })
  const stage = rendered.stages.find((candidate) => candidate.stage === 'content')
  if (!stage || !rendered.operatorNote) {
    throw new ContentServiceError('重新渲染生成 Prompt 失败', 'INVALID_STATE')
  }
  const run = await enqueueGenerationRetryFromFrozenSnapshot(
    {
      sourceRunId: sourceRun.id,
      sourceInputHash: sourceRun.inputHash,
      sourceInput: frozen,
      regenerationKey,
      ...(modelChanged ? { modelSelection: selectedModel } : {}),
      regeneration: {
        task: stage.renderedUser,
        renderedPromptHash: stableGenerationHash(stage.renderedUser),
        executionSnapshotHash: rendered.snapshotHash,
        operatorNote: rendered.operatorNote,
      },
    },
    actor,
  )
  if (run.created) await refreshGenerationBatchForRun(run.runId)
  return { ...run, sourceRunId: sourceRun.id }
}

/** Regenerates finished runs with one shared operator note; each member succeeds or fails alone. */
export async function regenerateGenerationRunsWithNoteByOperator(
  rawInput: unknown,
  actor: ContentActor,
) {
  assertWrite(actor)
  const parsed = z
    .strictObject({
      sourceRunIds: z.array(z.uuid()).min(1).max(20),
      note: z.unknown(),
      idempotencyKey: z.uuid(),
      modelVersionId: z.uuid().optional(),
    })
    .safeParse(rawInput)
  if (
    !parsed.success ||
    new Set(parsed.data.sourceRunIds).size !== parsed.data.sourceRunIds.length
  ) {
    throw new ContentServiceError('请选择 1–20 个不重复的任务', 'VALIDATION_FAILED')
  }
  const note = parseOperatorNote(parsed.data.note)
  const items: Array<{ sourceRunId: string; runId?: string; error?: string }> = []
  for (const sourceRunId of parsed.data.sourceRunIds) {
    try {
      const run = await regenerateGenerationRunWithNote(
        {
          sourceRunId,
          note,
          idempotencyKey: `${parsed.data.idempotencyKey}:${sourceRunId}`,
          modelVersionId: parsed.data.modelVersionId,
        },
        actor,
      )
      items.push({ sourceRunId, runId: run.runId })
    } catch (error) {
      items.push({
        sourceRunId,
        error:
          error instanceof ContentServiceError ? error.message : '重新生成暂时不可用，请稍后再试。',
      })
    }
  }
  return items
}

/** Unified task-center operation; an empty note reuses the frozen prompt, including for a successful Run. */
export async function repeatGenerationRunsByOperator(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = z
    .strictObject({
      sourceRunIds: z.array(z.uuid()).min(1).max(20),
      note: z.string().trim().max(500).optional(),
      modelVersionId: z.uuid().optional(),
      idempotencyKey: z.uuid(),
    })
    .safeParse(rawInput)
  if (
    !parsed.success ||
    new Set(parsed.data.sourceRunIds).size !== parsed.data.sourceRunIds.length
  ) {
    throw new ContentServiceError('请选择 1–20 个不重复的任务', 'VALIDATION_FAILED')
  }
  const note = parsed.data.note ? parseOperatorNote(parsed.data.note) : ''
  const items: Array<{ sourceRunId: string; runId?: string; error?: string }> = []
  for (const sourceRunId of parsed.data.sourceRunIds) {
    try {
      const run = await regenerateGenerationRunWithNote(
        {
          sourceRunId,
          note,
          modelVersionId: parsed.data.modelVersionId,
          idempotencyKey: `${parsed.data.idempotencyKey}:${sourceRunId}`,
        },
        actor,
      )
      items.push({ sourceRunId, runId: run.runId })
    } catch (error) {
      items.push({
        sourceRunId,
        error:
          error instanceof ContentServiceError ? error.message : '重新生成暂时不可用，请稍后再试。',
      })
    }
  }
  return items
}
