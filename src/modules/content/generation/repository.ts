import { setTimeout as delay } from 'node:timers/promises'
import { and, asc, count, desc, eq, isNull, lte, max, or, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  backgroundJobs,
  contentThemes,
  generatedContentPackages,
  generationBatchPurposes,
  generationProviderCallDiagnostics,
  generationProviderCalls,
  generationProviderVersions,
  generationRunStages,
  generationRuns,
  questionOptions,
  questionRevisions,
  revisionContentModules,
  wordExamples,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
} from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import { hashGeneratedContent } from '@/modules/content/generation/content-hash'
import {
  type ContentPackageV2,
  contentPackageV2Schema,
} from '@/modules/content/generation/content-package-v2'
import { projectContentPackageV2ToAdminDto } from '@/modules/content/generation/content-package-v2-adapter'
import {
  type GenerationInput,
  generatedContentOutputSchema,
  generationInputSchema,
} from '@/modules/content/generation/contracts'
import {
  estimateProviderRequestTokens,
  generationCallAnswered,
  generationCallTokenUsage,
  generationCallUnreachable,
  generationScopeTokenLimitExceeded,
  providerUnreachableDeferralMs,
} from '@/modules/content/generation/execution-limits'
import { GenerationJobLeaseLostError } from '@/modules/content/generation/job-lease'
import { resolveLegacyContentOwnership } from '@/modules/content/generation/legacy-content-ownership'
import { stableSensePublicId } from '@/modules/content/generation/stable-content-ids'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type {
  GenerationStage,
  RecordedProviderCall,
  StageRunnerCallbacks,
} from '@/modules/content/generation/stage-runner'
import { renderContentRepairPrompt } from '@/modules/content/generation/stage-runner'
import type { GenerationValidationError } from '@/modules/content/generation/validation'
import { recordRevisionQuality } from '@/modules/content/quality/report-service'
import { lockThemeForExistingContent } from '@/modules/content/theme-service'
import { continueAudioAfterContent } from '@/modules/content/tts/automatic-jobs'

export type ClaimedGenerationRun = {
  runId: string
  jobId: string
  workerId: string
  attempt: number
  maxAttempts: number
  exhausted: boolean
  input: GenerationInput
}

type GenerationTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function assertClaimOwned(tx: GenerationTransaction, claim: ClaimedGenerationRun) {
  const [owned] = await tx
    .select({ id: backgroundJobs.id })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.id, claim.jobId),
        eq(backgroundJobs.status, 'running'),
        eq(backgroundJobs.lockedBy, claim.workerId),
        eq(backgroundJobs.attempts, claim.attempt),
      ),
    )
    .for('update')
  if (!owned) throw new GenerationJobLeaseLostError()
}

function withClaim<T>(
  claim: ClaimedGenerationRun,
  write: (tx: GenerationTransaction) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    await assertClaimOwned(tx, claim)
    return write(tx)
  })
}

async function markInterruptedCompletion(
  tx: GenerationTransaction,
  runId: string,
  attempt: number,
) {
  // A metered response can be lost before validated output is saved. Preserve its known
  // usage/status, but permit bounded replay after this specific Worker interruption.
  await tx
    .update(generationProviderCalls)
    .set({
      metadata: sql`${generationProviderCalls.metadata} || '{"workerInterrupted":true}'::jsonb`,
    })
    .where(
      and(
        eq(generationProviderCalls.generationRunId, runId),
        eq(generationProviderCalls.attempt, attempt),
        eq(generationProviderCalls.status, 'succeeded'),
      ),
    )
}

export type GenerationResumeState = {
  content: ReturnType<typeof generatedContentOutputSchema.parse> | null
  recoveryBlockedStage?: GenerationStage
  previousUsage: {
    callCount: number
    unansweredCallCount: number
    totalTokens: number
    totalCostMicros: number
  }
}

function errorSummary(error: unknown): Record<string, unknown> {
  if (error instanceof ProviderGenerationError) {
    return {
      category: error.category,
      retryable: error.retryable,
      message: error.message,
      supplierRequestId: error.supplierRequestId,
      responseHeadersMs: error.responseHeadersMs,
      unreachable: error.unreachable,
    }
  }
  return {
    category: 'unknown',
    retryable: false,
    message: error instanceof Error ? error.message : 'Unknown provider error',
  }
}

export async function claimNextGenerationJob(
  workerId: string,
  now = new Date(),
  staleAfterMs = 5 * 60_000,
  generationRunId?: string,
): Promise<ClaimedGenerationRun | null> {
  const staleBefore = new Date(now.getTime() - staleAfterMs)
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(backgroundJobs)
      .where(
        and(
          eq(backgroundJobs.type, 'content_generation'),
          generationRunId ? eq(backgroundJobs.generationRunId, generationRunId) : undefined,
          or(
            and(
              eq(backgroundJobs.status, 'pending'),
              lte(backgroundJobs.availableAt, now),
              or(
                sql`${backgroundJobs.attempts} < ${backgroundJobs.maxAttempts}`,
                sql`exists (select 1 from ${generationRunStages} where ${generationRunStages.generationRunId} = ${backgroundJobs.generationRunId} and ${generationRunStages.status} = 'succeeded')`,
              ),
            ),
            and(eq(backgroundJobs.status, 'running'), lte(backgroundJobs.lockedAt, staleBefore)),
          ),
        ),
      )
      .orderBy(asc(backgroundJobs.availableAt), asc(backgroundJobs.createdAt))
      .limit(1)
      .for('update', { skipLocked: true })
    if (!job?.generationRunId) return null

    if (job.status === 'running') {
      await markInterruptedCompletion(tx, job.generationRunId, job.attempts)
      await tx
        .update(generationProviderCalls)
        .set({
          status: 'unknown',
          errorCategory: 'worker_lost',
          errorRetryable: true,
          completedAt: now,
        })
        .where(
          and(
            eq(generationProviderCalls.generationRunId, job.generationRunId),
            eq(generationProviderCalls.status, 'running'),
          ),
        )
    }

    const exhausted = job.attempts >= job.maxAttempts
    // Every lease has a distinct attempt, including output-only recovery after the call limit.
    const attempt = job.attempts + 1
    await tx
      .update(backgroundJobs)
      .set({
        status: 'running',
        attempts: attempt,
        lockedAt: now,
        lockedBy: workerId,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(backgroundJobs.id, job.id))

    const [run] = await tx
      .update(generationRuns)
      .set({
        status: 'running',
        startedAt: sql`coalesce(${generationRuns.startedAt}, ${now.toISOString()}::timestamptz)`,
        updatedAt: now,
      })
      .where(
        and(
          eq(generationRuns.id, job.generationRunId),
          or(eq(generationRuns.status, 'pending'), eq(generationRuns.status, 'running')),
        ),
      )
      .returning({ id: generationRuns.id, input: generationRuns.inputSnapshot })
    if (!run) throw new Error('Generation Job has no active Run')
    if (job.status === 'running') {
      const input = generationInputSchema.parse(run.input)
      await appendAuditLog(
        { adminUserId: input.requestedBy.adminUserId, requestId: `generation-run:${run.id}` },
        {
          action: 'generation_run.recovered',
          targetType: 'generation_run',
          targetId: run.id,
          metadata: { code: 'WORKER_LOST', previousWorkerId: job.lockedBy, workerId, attempt },
        },
        tx,
      )
    }

    return {
      runId: run.id,
      jobId: job.id,
      workerId,
      attempt,
      maxAttempts: job.maxAttempts,
      exhausted,
      input: generationInputSchema.parse(run.input),
    }
  })
}

/**
 * Moves the lock forward while the claim still owns the job, so a long run is not reclaimed as
 * stale. Returns false once another claim has taken the job or it left the running state.
 */
export async function renewGenerationJobLock(
  claim: ClaimedGenerationRun,
  now = new Date(),
): Promise<boolean> {
  const renewed = await db
    .update(backgroundJobs)
    .set({ lockedAt: now, updatedAt: now })
    .where(
      and(
        eq(backgroundJobs.id, claim.jobId),
        eq(backgroundJobs.status, 'running'),
        eq(backgroundJobs.lockedBy, claim.workerId),
        eq(backgroundJobs.attempts, claim.attempt),
      ),
    )
    .returning({ id: backgroundJobs.id })
  return renewed.length === 1
}

export async function getClaimedGenerationRun(runId: string): Promise<ClaimedGenerationRun | null> {
  const [row] = await db
    .select({ run: generationRuns, job: backgroundJobs })
    .from(generationRuns)
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .where(
      and(
        eq(generationRuns.id, runId),
        eq(generationRuns.status, 'running'),
        eq(backgroundJobs.status, 'running'),
      ),
    )
  if (!row?.job.lockedBy) return null
  return {
    runId: row.run.id,
    jobId: row.job.id,
    workerId: row.job.lockedBy,
    attempt: row.job.attempts,
    maxAttempts: row.job.maxAttempts,
    exhausted: false,
    input: generationInputSchema.parse(row.run.inputSnapshot),
  }
}

export async function loadGenerationResumeState(
  claim: ClaimedGenerationRun,
): Promise<GenerationResumeState> {
  const owner = claim.input.scheme.theme ?? (await resolveLegacyContentOwnership(claim.input)).theme
  const [ownership] = await db
    .select({ group: generationBatchPurposes, theme: contentThemes })
    .from(generationBatchPurposes)
    .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
    .where(eq(generationBatchPurposes.id, claim.input.batch.purposeGroupId))
  if (
    !ownership ||
    ownership.group.themeId !== owner.themeId ||
    ownership.group.themeScopeRevisionId !== owner.themeScopeRevisionId
  )
    throw new Error('Frozen content ownership is inconsistent or unavailable')
  const [stages, calls] = await Promise.all([
    db
      .select({
        stage: generationRunStages.stage,
        status: generationRunStages.status,
        output: generationRunStages.output,
      })
      .from(generationRunStages)
      .where(eq(generationRunStages.generationRunId, claim.runId)),
    db
      .select({
        stage: generationProviderCalls.stage,
        status: generationProviderCalls.status,
        errorCategory: generationProviderCalls.errorCategory,
        inputTokens: generationProviderCalls.inputTokens,
        outputTokens: generationProviderCalls.outputTokens,
        costMicros: generationProviderCalls.costMicros,
        metadata: generationProviderCalls.metadata,
      })
      .from(generationProviderCalls)
      .where(eq(generationProviderCalls.generationRunId, claim.runId)),
  ])
  const contentStage = stages.find((stage) => stage.stage === 'content')
  const recoveryBlockedStage =
    contentStage?.status !== 'succeeded' &&
    calls.some(
      (call) =>
        call.stage === 'content' &&
        ((call.status === 'succeeded' && call.metadata.workerInterrupted !== true) ||
          (call.status === 'unknown' &&
            call.errorCategory !== 'worker_lost' &&
            call.errorCategory !== 'worker_interrupted')),
    )
      ? ('content' as const)
      : undefined
  return {
    content:
      contentStage?.status === 'succeeded' && contentStage.output
        ? generatedContentOutputSchema.parse(contentStage.output)
        : null,
    ...(recoveryBlockedStage ? { recoveryBlockedStage } : {}),
    previousUsage: {
      callCount: calls.filter(generationCallAnswered).length,
      // An unreachable call spent nothing and its Run was deferred, so it uses no attempt.
      unansweredCallCount: calls.filter(
        (call) => !generationCallAnswered(call) && !generationCallUnreachable(call),
      ).length,
      totalTokens: calls.reduce((total, call) => total + generationCallTokenUsage(call), 0),
      totalCostMicros: calls.reduce((total, call) => total + (call.costMicros ?? 0), 0),
    },
  }
}

export function createGenerationPersistenceCallbacks(
  claim: ClaimedGenerationRun,
): StageRunnerCallbacks {
  return {
    async onStageStarted(stage) {
      const now = new Date()
      await withClaim(claim, async (tx) => {
        await tx
          .update(generationRunStages)
          .set({ status: 'running', startedAt: now, updatedAt: now, lastError: null })
          .where(
            and(
              eq(generationRunStages.generationRunId, claim.runId),
              eq(generationRunStages.stage, stage),
            ),
          )
      })
    },
    async onProviderCallStarted(request, options) {
      const stage: GenerationStage = 'content'
      const promptSnapshot = claim.input.promptSnapshot[stage]
      const routing = claim.input.routingSnapshot[stage]
      const repair = request.operation === 'content_repair'
      if (
        repair &&
        stableGenerationHash(claim.input.promptTemplates.repair) !==
          promptSnapshot.repairPromptTemplateHash
      ) {
        throw new ProviderGenerationError({
          message: 'Frozen Repair Prompt template hash does not match the execution snapshot',
          category: 'rejected',
          retryable: false,
        })
      }
      const expectedRenderedHash = repair
        ? stableGenerationHash(
            renderContentRepairPrompt(
              claim.input.promptTemplates.repair,
              claim.input.promptTemplates.task,
              'originalCandidate' in request.input ? request.input.originalCandidate : undefined,
              'validationErrors' in request.input ? request.input.validationErrors : [],
              claim.input.scheme.contentRules,
            ),
          )
        : promptSnapshot.renderedPromptHash
      const actualRenderedHash = stableGenerationHash(request.prompt.content)
      if (actualRenderedHash !== expectedRenderedHash) {
        throw new ProviderGenerationError({
          message: 'Rendered Prompt hash does not match the actual Provider request',
          category: 'rejected',
          retryable: false,
        })
      }
      const executionPolicy = claim.input.routingSnapshot.executionPolicy
      const schemeScope = {
        label: 'Approved-scheme',
        id: claim.input.scheme.approvedGenerationSchemeId,
        where: eq(
          generationRuns.approvedGenerationSchemeId,
          claim.input.scheme.approvedGenerationSchemeId,
        ),
      }
      const scope = {
        label: schemeScope.label,
        lockKey: `generation-scheme:${schemeScope.id}`,
        where: schemeScope.where,
        maxConcurrentCalls: claim.input.routingSnapshot.executionPolicy.maxConcurrentSchemeCalls,
        maxTokens: claim.input.routingSnapshot.executionPolicy.maxSchemeTokens,
      }
      // Manual retries are new Runs, not continuations of the initial batch's
      // token allowance. Keep scheme/provider locks and concurrency shared.
      const tokenScope = claim.input.retryOf
        ? {
            label: 'Manual-retry run',
            where: eq(generationRuns.id, claim.runId),
            maxTokens: claim.input.routingSnapshot.maxTotalTokens,
          }
        : {
            label: 'Initial scheme execution',
            where: and(scope.where, isNull(generationRuns.retryOfGenerationRunId)),
            maxTokens: scope.maxTokens,
          }
      // Capacity contention is waiting, not a failed Provider attempt. Keep the same
      // lease and request (including a Repair candidate) until it can be reserved.
      // The processor renews the lease; every poll checks ownership after cancellation
      // or recovery. Never hold the transaction/advisory locks while waiting.
      for (;;) {
        if (options?.signal?.aborted) {
          throw new ProviderGenerationError({
            message: 'Content generation cancelled while waiting for Provider capacity',
            category: 'cancelled',
            retryable: false,
          })
        }
        const reserved = await withClaim(claim, async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`provider:${routing.provider}`}, 0))`,
          )
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${scope.lockKey}, 0))`)
          // The operator's current limit applies to queued Runs too; the frozen value only covers
          // Providers without a registered version.
          const [providerSettings] = await tx
            .select({ maxConcurrentCalls: generationProviderVersions.maxConcurrentCalls })
            .from(generationProviderVersions)
            .where(eq(generationProviderVersions.code, routing.provider))
            .orderBy(desc(generationProviderVersions.version))
            .limit(1)
          const maxProviderCalls =
            providerSettings?.maxConcurrentCalls ?? executionPolicy.maxConcurrentProviderCalls
          const [providerActive, scopeActive] = await Promise.all([
            tx
              .select({ count: count() })
              .from(generationProviderCalls)
              .where(
                and(
                  eq(generationProviderCalls.provider, routing.provider),
                  eq(generationProviderCalls.status, 'running'),
                ),
              ),
            tx
              .select({ count: count() })
              .from(generationProviderCalls)
              .innerJoin(
                generationRuns,
                eq(generationProviderCalls.generationRunId, generationRuns.id),
              )
              .where(and(scope.where, eq(generationProviderCalls.status, 'running'))),
          ])
          if (
            (providerActive[0]?.count ?? 0) >= maxProviderCalls ||
            (scopeActive[0]?.count ?? 0) >= scope.maxConcurrentCalls
          )
            return false

          const usageSelection = {
            status: generationProviderCalls.status,
            inputTokens: generationProviderCalls.inputTokens,
            outputTokens: generationProviderCalls.outputTokens,
            costMicros: generationProviderCalls.costMicros,
            metadata: generationProviderCalls.metadata,
          }
          const [providerCalls, tokenScopeCalls] = await Promise.all([
            tx
              .select(usageSelection)
              .from(generationProviderCalls)
              .where(eq(generationProviderCalls.provider, routing.provider)),
            tx
              .select(usageSelection)
              .from(generationProviderCalls)
              .innerJoin(
                generationRuns,
                eq(generationProviderCalls.generationRunId, generationRuns.id),
              )
              .where(tokenScope.where),
          ])
          const reservation = { reservedTokens: estimateProviderRequestTokens(request) }
          const providerLimit = generationScopeTokenLimitExceeded(providerCalls, {
            ...reservation,
            maxTokens: executionPolicy.maxProviderTokens,
          })
          const scopeLimit = generationScopeTokenLimitExceeded(tokenScopeCalls, {
            ...reservation,
            maxTokens: tokenScope.maxTokens,
          })
          if (providerLimit || scopeLimit) {
            throw new ProviderGenerationError({
              message: `${providerLimit ? 'Provider' : tokenScope.label} token limit reached`,
              category: 'rejected',
              retryable: false,
            })
          }
          const repair = request.operation.endsWith('_repair')
          const retry = !repair && (claim.attempt > 1 || Boolean(claim.input.retryOf))
          const relationOperation = repair
            ? request.operation.replace('_repair', '_generate')
            : request.operation
          const relationRunId = repair
            ? claim.runId
            : (claim.input.retryOf?.sourceRunId ?? claim.runId)
          const [relatedCall] = await tx
            .select({ id: generationProviderCalls.id })
            .from(generationProviderCalls)
            .where(
              and(
                eq(generationProviderCalls.generationRunId, relationRunId),
                eq(generationProviderCalls.operation, relationOperation),
              ),
            )
            .orderBy(desc(generationProviderCalls.startedAt))
            .limit(1)
          await tx.insert(generationProviderCalls).values({
            id: request.callId,
            sourceType: 'generation_run',
            sourceId: claim.runId,
            generationRunId: claim.runId,
            stage,
            operation: request.operation,
            callKind: repair ? 'repair' : retry ? 'retry' : 'initial',
            attempt: claim.attempt,
            parentCallId: repair ? (relatedCall?.id ?? null) : null,
            retryOfCallId: retry ? (relatedCall?.id ?? null) : null,
            provider: routing.provider,
            model: request.model,
            providerVersionId: claim.input.execution.providerVersionId,
            modelVersionId: claim.input.execution.modelVersionId,
            systemPolicyVersion: request.systemPolicy.version,
            promptVersionId: request.prompt.versionId,
            promptBundleVersionId: claim.input.promptSnapshot.promptBundleVersionId,
            renderedPromptHash: actualRenderedHash,
            expectedSchemaVersion: request.expectedSchema,
            metadata: { ...reservation, thinkingMode: request.thinking ?? 'default' },
          })
          return true
        })
        if (reserved) return
        try {
          await delay(1_000, undefined, { signal: options?.signal })
        } catch (error) {
          if (!options?.signal?.aborted) throw error
          // Re-enter the cancellation branch so processor cancellation/shutdown
          // uses the existing terminal or recoverable path.
        }
      }
    },
    async onProviderCall(call: RecordedProviderCall) {
      const result = call.result
      const stage: GenerationStage = 'content'
      const frozenRoute = claim.input.routingSnapshot[stage]
      // Proxies may report a base model name; the requested model remains frozen in the Run.
      const identityMatches = result.provider === frozenRoute.provider
      const reservation = { reservedTokens: estimateProviderRequestTokens(call.request) }
      await withClaim(claim, async (tx) => {
        await tx
          .update(generationProviderCalls)
          .set({
            status: identityMatches ? 'succeeded' : 'failed',
            provider: result.provider,
            model: result.model,
            supplierRequestId: result.supplierRequestId,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            cacheTokens: result.usage.cacheTokens,
            cacheReadTokens: result.usage.cacheReadTokens,
            cacheWriteTokens: result.usage.cacheWriteTokens,
            reasoningTokens: result.usage.reasoningTokens,
            costMicros: result.billedCostMicros,
            costCurrency: result.billedCurrency,
            costSource: result.costSource,
            priceCatalogVersionId: result.priceCatalogVersionId,
            latencyMs: result.latencyMs,
            responseHeadersMs: result.responseHeadersMs ?? null,
            firstContentMs: result.firstContentMs ?? null,
            finishReason: result.finishReason,
            errorCategory: identityMatches ? null : 'provider_identity_mismatch',
            errorRetryable: identityMatches ? null : false,
            metadata: {
              ...result.metadata,
              ...reservation,
              thinkingMode: call.request.thinking ?? 'default',
            },
            startedAt: new Date(result.startedAt),
            completedAt: new Date(result.completedAt),
          })
          .where(
            and(
              eq(generationProviderCalls.id, call.request.callId),
              eq(generationProviderCalls.status, 'running'),
            ),
          )
      })
      if (!identityMatches) {
        throw new ProviderGenerationError({
          message: 'Provider returned an identity that differs from the frozen route',
          category: 'rejected',
          retryable: false,
          supplierRequestId: result.supplierRequestId,
        })
      }
    },
    async onProviderCallFailed(request, error) {
      const summary = errorSummary(error)
      await withClaim(claim, async (tx) => {
        await tx
          .update(generationProviderCalls)
          .set({
            status: summary.category === 'cancelled' ? 'cancelled' : 'failed',
            supplierRequestId:
              typeof summary.supplierRequestId === 'string' ? summary.supplierRequestId : null,
            errorCategory: String(summary.category),
            errorRetryable: summary.retryable === true,
            responseHeadersMs:
              typeof summary.responseHeadersMs === 'number' ? summary.responseHeadersMs : null,
            ...(summary.unreachable === true
              ? {
                  metadata: sql`${generationProviderCalls.metadata} || '{"providerUnreachable":true}'::jsonb`,
                }
              : {}),
            completedAt: new Date(),
          })
          .where(
            and(
              eq(generationProviderCalls.id, request.callId),
              eq(generationProviderCalls.status, 'running'),
            ),
          )
      })
    },
    async onProviderCallDiagnostics(diagnostics) {
      await db.insert(generationProviderCallDiagnostics).values(diagnostics).onConflictDoNothing()
    },
    async onStageSucceeded(stage, output, repairCount) {
      const parsed = generatedContentOutputSchema.parse(output)
      const now = new Date()
      await withClaim(claim, async (tx) => {
        await tx
          .update(generationRunStages)
          .set({
            status: 'succeeded',
            repairCount,
            outputSchemaVersion: parsed.schemaVersion,
            outputHash: hashGeneratedContent(parsed),
            output: parsed,
            completedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(generationRunStages.generationRunId, claim.runId),
              eq(generationRunStages.stage, stage),
            ),
          )
      })
    },
    async onStageFailed(stage, errors: GenerationValidationError[], repairCount) {
      const now = new Date()
      await withClaim(claim, async (tx) => {
        await tx
          .update(generationRunStages)
          .set({
            status: 'failed',
            repairCount,
            lastError: { errors },
            completedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(generationRunStages.generationRunId, claim.runId),
              eq(generationRunStages.stage, stage),
            ),
          )
      })
    },
  }
}

export async function persistGeneratedDraft(
  claim: ClaimedGenerationRun,
  packageInput: ContentPackageV2,
): Promise<{ revisionId: string }> {
  const [callRows, stageRows] = await Promise.all([
    db
      .select({
        id: generationProviderCalls.id,
        inputTokens: generationProviderCalls.inputTokens,
        outputTokens: generationProviderCalls.outputTokens,
        cacheTokens: generationProviderCalls.cacheTokens,
        costMicros: generationProviderCalls.costMicros,
        latencyMs: generationProviderCalls.latencyMs,
      })
      .from(generationProviderCalls)
      .where(eq(generationProviderCalls.generationRunId, claim.runId))
      .orderBy(asc(generationProviderCalls.startedAt)),
    db
      .select({
        id: generationRunStages.id,
        stage: generationRunStages.stage,
        status: generationRunStages.status,
        repairCount: generationRunStages.repairCount,
      })
      .from(generationRunStages)
      .where(eq(generationRunStages.generationRunId, claim.runId)),
  ])
  const contentStage = stageRows.find((stage) => stage.stage === 'content')
  if (contentStage?.status !== 'succeeded') {
    throw new Error('Generation stage metadata is incomplete or unvalidated')
  }
  const sumOrNull = (values: Array<number | null>): number | null =>
    values.some((value) => value === null)
      ? null
      : values.reduce<number>((total, value) => total + (value ?? 0), 0)
  const packageValue = contentPackageV2Schema.parse({
    ...packageInput,
    generationMetadata: {
      ...packageInput.generationMetadata,
      generationRunId: claim.runId,
      providerCallIds: callRows.map((call) => call.id),
      nodes: packageInput.generationMetadata.nodes.map((node) => ({
        ...node,
        repairCount: contentStage.repairCount,
        providerCallIds: callRows.map((call) => call.id),
      })),
      totalInputTokens: sumOrNull(callRows.map((call) => call.inputTokens)),
      totalOutputTokens: sumOrNull(callRows.map((call) => call.outputTokens)),
      totalCacheTokens: sumOrNull(callRows.map((call) => call.cacheTokens)),
      totalCostMicros: sumOrNull(callRows.map((call) => call.costMicros)),
      totalLatencyMs: callRows.reduce((total, call) => total + (call.latencyMs ?? 0), 0),
    },
  })
  const projection = projectContentPackageV2ToAdminDto(packageValue)

  return withClaim(claim, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${claim.input.word.wordId}, 0))`,
    )
    const [purposeGroup] = await tx
      .select({
        purposeId: generationBatchPurposes.purposeId,
        themeId: generationBatchPurposes.themeId,
        themeScopeRevisionId: generationBatchPurposes.themeScopeRevisionId,
      })
      .from(generationBatchPurposes)
      .where(eq(generationBatchPurposes.id, claim.input.batch.purposeGroupId))
      .limit(1)
    if (!purposeGroup) throw new Error('Generation Run purpose group is missing')
    const owner =
      claim.input.scheme.theme ?? (await resolveLegacyContentOwnership(claim.input, tx)).theme
    if (
      !owner ||
      owner.themeId !== purposeGroup.themeId ||
      owner.themeScopeRevisionId !== purposeGroup.themeScopeRevisionId
    )
      throw new Error('Generation Run frozen theme ownership is missing or inconsistent')
    const theme = await lockThemeForExistingContent(
      owner.themeId,
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        role: 'admin',
        requestId: `generation-run:${claim.runId}`,
      },
      tx,
    )
    if (!theme) throw new Error('Generation Run theme is unavailable')
    // Revision numbers count within one content scope (word, purpose, theme).
    const [latest] = await tx
      .select({ revisionNumber: max(wordRevisions.revisionNumber) })
      .from(wordRevisions)
      .where(
        and(
          eq(wordRevisions.wordId, claim.input.word.wordId),
          eq(wordRevisions.purposeId, purposeGroup.purposeId),
          eq(wordRevisions.themeId, purposeGroup.themeId),
        ),
      )
    const revisionNumber = (latest?.revisionNumber ?? 0) + 1
    const packageContentHash = hashGeneratedContent(packageValue)
    const revisionHash = stableGenerationHash({
      contentStandardRef: packageValue.contentStandardRef,
      modules: packageValue.modules,
    })
    const [revision] = await tx
      .insert(wordRevisions)
      .values({
        wordId: claim.input.word.wordId,
        purposeId: purposeGroup.purposeId,
        themeId: purposeGroup.themeId,
        themeScopeRevisionId: purposeGroup.themeScopeRevisionId,
        creationMethod: 'agent',
        revisionNumber,
        status: 'draft',
        note: '由内容生成流程创建；必须人工审核',
        generationRunId: claim.runId,
        approvedGenerationSchemeId: claim.input.scheme.approvedGenerationSchemeId,
        contentStandardKey: claim.input.scheme.contentStandard.standardKey,
        contentStandardVersion: claim.input.scheme.contentStandard.standardVersion,
        contentHash: revisionHash,
        createdByAdminUserId: claim.input.requestedBy.adminUserId,
      })
      .returning({ id: wordRevisions.id })
    if (!revision) throw new Error('Failed to create generated Draft Revision')

    await tx.insert(revisionContentModules).values(
      packageValue.modules.map((module) => ({
        wordRevisionId: revision.id,
        moduleKey: module.moduleKey,
        moduleType: module.moduleType,
        schemaVersion: module.schemaVersion,
        position: module.position,
        payload: module.payload,
        contentHash: module.contentHash,
      })),
    )

    for (const sense of projection.lexical.senses) {
      const [senseRow] = await tx
        .insert(wordSenses)
        .values({
          wordRevisionId: revision.id,
          publicId: stableSensePublicId(claim.input.word.wordId, sense.senseKey),
          senseKey: sense.senseKey,
          position: sense.position,
          partOfSpeech: sense.partOfSpeech,
          definitionZh: sense.definitionZh,
          definitionEn: sense.definitionEn,
          usageNote: sense.usageNote,
        })
        .returning({ id: wordSenses.id })
      if (!senseRow) throw new Error('Failed to persist generated lexical sense')
      await tx.insert(wordExamples).values(
        sense.examples.map((example) => ({
          wordSenseId: senseRow.id,
          position: example.position,
          sentence: example.sentence,
          translationZh: example.translationZh,
          targetText: example.targetText,
        })),
      )
    }

    await tx.insert(wordRevisionGeneratedContents).values({
      wordRevisionId: revision.id,
      pronunciationText: projection.lexical.pronunciationText,
      relatedWords: projection.lexical.relatedWords,
      originalityStatement: projection.exercise.originalityStatement,
    })

    const [anchorContext] = await tx
      .insert(wordRevisionContexts)
      .values({
        wordRevisionId: revision.id,
        contextKey: projection.exercise.anchorReading.contextId,
        kind: 'anchor_reading',
        position: 1,
        title: projection.exercise.anchorReading.title,
        titleZh: projection.exercise.anchorReading.titleZh,
        paragraphs: projection.exercise.anchorReading.paragraphs,
        translationZh: projection.exercise.anchorReading.translationZh,
        wordCount: projection.exercise.anchorReading.wordCount,
        targetOccurrences: projection.exercise.anchorReading.targetOccurrences,
        originalityStatement: projection.exercise.anchorReading.originalityStatement,
      })
      .returning({ id: wordRevisionContexts.id, contextKey: wordRevisionContexts.contextKey })
    if (!anchorContext) throw new Error('Failed to persist generated anchor reading')

    const questionContextRows = await tx
      .insert(wordRevisionContexts)
      .values(
        projection.exercise.questions.map((question, index) => ({
          wordRevisionId: revision.id,
          contextKey: question.context.contextKey,
          kind: 'question' as const,
          position: index + 2,
          text: question.context.text,
          translationZh: question.context.translationZh,
          senseKey: question.senseKey,
          targetText: question.context.targetText,
        })),
      )
      .returning({ id: wordRevisionContexts.id, contextKey: wordRevisionContexts.contextKey })
    const contextIds = new Map(
      [anchorContext, ...questionContextRows].map((context) => [context.contextKey, context.id]),
    )

    for (const question of projection.exercise.questions) {
      const contextId = contextIds.get(question.context.contextKey)
      if (!contextId) throw new Error('Generated question context was not persisted')
      const [questionRow] = await tx
        .insert(questionRevisions)
        .values({
          wordRevisionId: revision.id,
          revisionNumber: question.position,
          questionKey: question.questionKey,
          position: question.position,
          type: question.format,
          focus: question.focus,
          contextId,
          contextRef: question.context.contextKey,
          status: 'draft',
          prompt: question.prompt,
          promptZh: question.promptZh,
          explanation: question.explanationZh,
          answerKey: question.format === 'single_choice' ? question.answer : null,
          answerBoolean: question.format === 'true_false' ? question.answer : null,
          explanationAnswerKey:
            question.format === 'single_choice' ? question.explanationAnswerKey : null,
          explanationAnswerBoolean:
            question.format === 'true_false' ? question.explanationAnswer : null,
          evidenceQuote: question.evidence.quote,
          evidenceExplanationZh: question.evidence.explanationZh,
          senseKey: question.senseKey,
          learningSupport: question.learningSupport,
          distractorComparison:
            question.format === 'single_choice' ? question.distractorComparison : null,
          createdByAdminUserId: claim.input.requestedBy.adminUserId,
        })
        .returning({ id: questionRevisions.id })
      if (!questionRow) throw new Error('Failed to persist generated question')
      if (question.format === 'single_choice') {
        await tx.insert(questionOptions).values(
          question.options.map((option, index) => ({
            questionRevisionId: questionRow.id,
            position: index + 1,
            optionKey: option.key,
            text: option.text,
            translationZh: option.translationZh,
            isCorrect: option.key === question.answer,
            analysisRole: question.optionAnalyses.find(
              (analysis) => analysis.optionKey === option.key,
            )?.role,
            analysisZh: question.optionAnalyses.find(
              (analysis) => analysis.optionKey === option.key,
            )?.analysisZh,
          })),
        )
      }
    }

    await tx.insert(generatedContentPackages).values({
      generationRunId: claim.runId,
      wordRevisionId: revision.id,
      schemaVersion: packageValue.schemaVersion,
      contentHash: packageContentHash,
      content: packageValue,
    })

    await continueAudioAfterContent(claim.runId, revision.id, tx)

    const now = new Date()
    const updated = await tx
      .update(generationRuns)
      .set({
        status: 'succeeded',
        wordRevisionId: revision.id,
        completedAt: now,
        updatedAt: now,
        failedStage: null,
        lastError: null,
      })
      .where(and(eq(generationRuns.id, claim.runId), eq(generationRuns.status, 'running')))
      .returning({ id: generationRuns.id })
    if (updated.length !== 1) throw new Error('Generation Run is no longer active')
    const completedJobs = await tx
      .update(backgroundJobs)
      .set({
        status: 'succeeded',
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, claim.jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, claim.workerId),
        ),
      )
      .returning({ id: backgroundJobs.id })
    if (completedJobs.length !== 1) throw new GenerationJobLeaseLostError()

    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.succeeded',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: {
          wordId: claim.input.word.wordId,
          revisionId: revision.id,
          revisionNumber,
          mock: claim.input.execution.providerProtocol === 'mock',
        },
      },
      tx,
    )
    await recordRevisionQuality(revision.id, tx)
    return { revisionId: revision.id }
  })
}

export async function rescheduleGenerationRun(
  claim: ClaimedGenerationRun,
  failure: { stage: GenerationStage; code: string; message: string },
  availableAt: Date,
): Promise<void> {
  const now = new Date()
  await withClaim(claim, async (tx) => {
    const rescheduledJobs = await tx
      .update(backgroundJobs)
      .set({
        status: 'pending',
        availableAt,
        lockedAt: null,
        lockedBy: null,
        lastError: `${failure.code}: ${failure.message}`,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, claim.jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, claim.workerId),
        ),
      )
      .returning({ id: backgroundJobs.id })
    if (rescheduledJobs.length !== 1) throw new GenerationJobLeaseLostError()
    await tx
      .update(generationRuns)
      .set({ status: 'pending', lastError: failure, updatedAt: now })
      .where(and(eq(generationRuns.id, claim.runId), eq(generationRuns.status, 'running')))
    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.rescheduled',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: {
          stage: failure.stage,
          code: failure.code,
          attempt: claim.attempt,
          availableAt: availableAt.toISOString(),
        },
      },
      tx,
    )
  })
}

/**
 * Puts a Run whose Provider could not be reached back in the queue without spending its attempt
 * (ADR 0116 §9), as TTS jobs wait for an unreachable speech service. The lease attempt still
 * advances so every real call keeps its own increasing attempt; the job's attempt limit grows by
 * one instead. The wait doubles for each further unreachable call in a row, see
 * `providerUnreachableDeferralMs`. Returns when the Run becomes available again.
 */
export async function deferUnreachableGenerationRun(
  claim: ClaimedGenerationRun,
  failure: { stage: GenerationStage; code: string; message: string },
  now = new Date(),
): Promise<Date> {
  return withClaim(claim, async (tx) => {
    const recentCalls = await tx
      .select({ metadata: generationProviderCalls.metadata })
      .from(generationProviderCalls)
      .where(eq(generationProviderCalls.generationRunId, claim.runId))
      .orderBy(desc(generationProviderCalls.startedAt))
      .limit(20)
    const firstReached = recentCalls.findIndex((call) => !generationCallUnreachable(call))
    const consecutiveUnreachable = firstReached === -1 ? recentCalls.length : firstReached
    const availableAt = new Date(
      now.getTime() + providerUnreachableDeferralMs(Math.max(1, consecutiveUnreachable)),
    )
    const deferred = await tx
      .update(backgroundJobs)
      .set({
        status: 'pending',
        availableAt,
        maxAttempts: sql`${backgroundJobs.maxAttempts} + 1`,
        lockedAt: null,
        lockedBy: null,
        lastError: `${failure.code}: ${failure.message}`,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, claim.jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, claim.workerId),
          eq(backgroundJobs.attempts, claim.attempt),
        ),
      )
      .returning({ id: backgroundJobs.id })
    if (deferred.length !== 1) throw new GenerationJobLeaseLostError()
    await tx
      .update(generationRuns)
      .set({ status: 'pending', lastError: failure, updatedAt: now })
      .where(and(eq(generationRuns.id, claim.runId), eq(generationRuns.status, 'running')))
    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.deferred',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: {
          stage: failure.stage,
          code: failure.code,
          attempt: claim.attempt,
          consecutiveUnreachableCalls: consecutiveUnreachable,
          availableAt: availableAt.toISOString(),
        },
      },
      tx,
    )
    return availableAt
  })
}

export async function cancelGenerationRun(
  claim: ClaimedGenerationRun,
  failure: { stage: GenerationStage; code: string; message: string },
): Promise<void> {
  const now = new Date()
  await withClaim(claim, async (tx) => {
    const cancelledJobs = await tx
      .update(backgroundJobs)
      .set({
        status: 'cancelled',
        lockedAt: null,
        lockedBy: null,
        lastError: `${failure.code}: ${failure.message}`,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, claim.jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, claim.workerId),
        ),
      )
      .returning({ id: backgroundJobs.id })
    if (cancelledJobs.length !== 1) throw new GenerationJobLeaseLostError()
    await tx
      .update(generationRuns)
      .set({
        status: 'cancelled',
        failedStage: failure.stage,
        lastError: failure,
        completedAt: now,
        updatedAt: now,
      })
      .where(and(eq(generationRuns.id, claim.runId), eq(generationRuns.status, 'running')))
    await tx
      .update(generationRunStages)
      .set({ status: 'skipped', completedAt: now, updatedAt: now, lastError: failure })
      .where(
        and(
          eq(generationRunStages.generationRunId, claim.runId),
          or(eq(generationRunStages.status, 'pending'), eq(generationRunStages.status, 'running')),
        ),
      )
    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.cancelled',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: { stage: failure.stage, code: failure.code },
      },
      tx,
    )
  })
}

export async function failGenerationRun(
  claim: ClaimedGenerationRun,
  failure: {
    stage: GenerationStage
    code: string
    message: string
    errors?: GenerationValidationError[]
  },
): Promise<void> {
  const now = new Date()
  const lastError = {
    code: failure.code,
    message: failure.message,
    ...(failure.errors ? { errors: failure.errors } : {}),
  }
  await withClaim(claim, async (tx) => {
    const failedJobs = await tx
      .update(backgroundJobs)
      .set({
        status: 'failed',
        lockedAt: null,
        lockedBy: null,
        lastError: `${failure.code}: ${failure.message}`,
        updatedAt: now,
      })
      .where(
        and(
          eq(backgroundJobs.id, claim.jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, claim.workerId),
        ),
      )
      .returning({ id: backgroundJobs.id })
    if (failedJobs.length !== 1) throw new GenerationJobLeaseLostError()
    await tx
      .update(generationRuns)
      .set({
        status: 'failed',
        failedStage: failure.stage,
        lastError,
        completedAt: now,
        updatedAt: now,
      })
      .where(and(eq(generationRuns.id, claim.runId), eq(generationRuns.status, 'running')))
    await tx
      .update(generationRunStages)
      .set({
        status: 'failed',
        lastError,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(generationRunStages.generationRunId, claim.runId),
          eq(generationRunStages.stage, failure.stage),
        ),
      )
    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.failed',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: {
          wordId: claim.input.word.wordId,
          stage: failure.stage,
          code: failure.code,
        },
      },
      tx,
    )
  })
}

/** A process interruption is not an operator cancellation. Retain its uncertain call history. */
export async function interruptGenerationRun(
  claim: ClaimedGenerationRun,
  availableAt: Date,
): Promise<'rescheduled' | 'failed'> {
  return withClaim(claim, async (tx) => {
    const now = new Date()
    await markInterruptedCompletion(tx, claim.runId, claim.attempt)
    const [stage] = await tx
      .select({ status: generationRunStages.status })
      .from(generationRunStages)
      .where(
        and(
          eq(generationRunStages.generationRunId, claim.runId),
          eq(generationRunStages.stage, 'content'),
        ),
      )
    const resumable = stage?.status === 'succeeded'
    const exhausted = claim.attempt >= claim.maxAttempts && !resumable
    const failure = {
      code: exhausted ? 'JOB_ATTEMPTS_EXHAUSTED' : 'WORKER_INTERRUPTED',
      stage: 'content',
      message: exhausted
        ? 'Worker interrupted after the final allowed attempt'
        : 'Worker interrupted; generation will resume within its attempt limit',
    }
    await tx
      .update(generationProviderCalls)
      .set({
        status: 'unknown',
        errorCategory: 'worker_interrupted',
        errorRetryable: true,
        completedAt: now,
      })
      .where(
        and(
          eq(generationProviderCalls.generationRunId, claim.runId),
          eq(generationProviderCalls.attempt, claim.attempt),
          or(
            eq(generationProviderCalls.status, 'running'),
            eq(generationProviderCalls.status, 'cancelled'),
          ),
        ),
      )
    // A validated result may still be persisted after the last provider attempt.
    await tx
      .update(backgroundJobs)
      .set({
        status: exhausted ? 'failed' : 'pending',
        availableAt,
        attempts: claim.attempt,
        lockedAt: null,
        lockedBy: null,
        lastError: failure.code,
        updatedAt: now,
      })
      .where(eq(backgroundJobs.id, claim.jobId))
    await tx
      .update(generationRuns)
      .set({
        status: exhausted ? 'failed' : 'pending',
        lastError: failure,
        completedAt: exhausted ? now : null,
        updatedAt: now,
      })
      .where(eq(generationRuns.id, claim.runId))
    if (exhausted) {
      await tx
        .update(generationRunStages)
        .set({ status: 'failed', lastError: failure, completedAt: now, updatedAt: now })
        .where(
          and(
            eq(generationRunStages.generationRunId, claim.runId),
            eq(generationRunStages.stage, 'content'),
          ),
        )
    }
    await appendAuditLog(
      {
        adminUserId: claim.input.requestedBy.adminUserId,
        requestId: `generation-run:${claim.runId}`,
      },
      {
        action: 'generation_run.interrupted',
        targetType: 'generation_run',
        targetId: claim.runId,
        metadata: {
          workerId: claim.workerId,
          attempt: claim.attempt,
          exhausted,
          code: failure.code,
        },
      },
      tx,
    )
    return exhausted ? 'failed' : 'rescheduled'
  })
}
