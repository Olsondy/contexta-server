import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  generatedContentPackages,
  generationBatchPurposes,
  generationRuns,
  questionOptions,
  questionRevisions,
  revisionAudioBindings,
  revisionContentModules,
  wordExamples,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
  words,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  type ContentModule,
  sealContentModule,
} from '@/modules/content/generation/content-modules/registry'
import {
  type ContentPackageV2,
  contentPackageV2Schema,
} from '@/modules/content/generation/content-package-v2'
import { projectContentPackageV2ToAdminDto } from '@/modules/content/generation/content-package-v2-adapter'
import { lockLearningPurposeForNewUse } from '@/modules/content/generation/learning-purpose-service'
import { stableSensePublicId } from '@/modules/content/generation/stable-content-ids'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { recordRevisionQuality } from '@/modules/content/quality/report-service'
import { revisionContentHash } from '@/modules/content/revision-content-hash'
import {
  applyRevisionSectionEdit,
  revisionSectionSchema,
} from '@/modules/content/revision-section-edit'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { lockThemeForExistingContent, lockThemeForNewUse } from '@/modules/content/theme-service'
import { expectedTtsCapability } from '@/modules/content/tts/batch-audio-selection'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'

type RevisionContentIdentity = {
  id: string
  wordId: string
  lemma: string
  status: 'draft' | 'in_review' | 'approved'
  generationRunId: string | null
  sourceRevisionId: string | null
  approvedGenerationSchemeId: string | null
  contentStandardKey: string | null
  contentStandardVersion: string | null
  contentHash: string | null
  creationMethod: 'manual' | 'agent' | 'import'
}

const generationMetadataReaderSchema = z
  .object({
    generationRunId: z.uuid().optional(),
    providerCallIds: z.array(z.uuid()),
    inputHash: z.string().regex(/^[a-f0-9]{64}$/i),
    workflowVersion: z.string().trim().min(1).max(120),
    nodes: z.array(
      z
        .object({
          nodeKey: z.string().trim().min(1).max(120),
          status: z.literal('passed'),
          repairCount: z.number().int().nonnegative().max(1),
          providerCallIds: z.array(z.uuid()),
        })
        .passthrough(),
    ),
    totalInputTokens: z.number().int().nonnegative().nullable(),
    totalOutputTokens: z.number().int().nonnegative().nullable(),
    totalCacheTokens: z.number().int().nonnegative().nullable(),
    totalCostMicros: z.number().int().nonnegative().nullable(),
    totalLatencyMs: z.number().int().nonnegative(),
  })
  .passthrough()

const generatedPackageReaderSchema = z
  .object({
    schemaVersion: z.literal('content-package.v2'),
    generationMetadata: generationMetadataReaderSchema,
  })
  .passthrough()

const revisionEditInputSchema = z.strictObject({
  modules: z
    .array(
      z
        .object({
          moduleKey: z.string(),
          moduleType: z.string(),
          schemaVersion: z.string(),
          position: z.number().int().positive(),
          payload: z.unknown(),
          contentHash: z.string().optional(),
        })
        .passthrough(),
    )
    .min(1)
    .max(100),
})

export { revisionContentHash }

/** Empty usage records describe manual/imported content without inventing a Provider call. */
function nonGeneratedMetadata(
  revisionId: string,
  method: string,
): ContentPackageV2['generationMetadata'] {
  return {
    providerCallIds: [],
    inputHash: stableGenerationHash({ revisionId, method }),
    workflowVersion: `${method}-content.v1`,
    nodes: [],
    totalInputTokens: null,
    totalOutputTokens: null,
    totalCacheTokens: null,
    totalCostMicros: null,
    totalLatencyMs: 0,
  }
}

async function assertNoActiveScopeRun(
  wordId: string,
  purposeId: string,
  themeId: string,
  tx: DbTransaction,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`content:${wordId}:${purposeId}:${themeId}`}, 0))`,
  )
  const [active] = await tx
    .select({ id: generationRuns.id })
    .from(generationRuns)
    .innerJoin(
      generationBatchPurposes,
      eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
    )
    .where(
      and(
        eq(generationRuns.wordId, wordId),
        eq(generationBatchPurposes.purposeId, purposeId),
        eq(generationBatchPurposes.themeId, themeId),
        inArray(generationRuns.status, ['pending', 'running']),
      ),
    )
    .limit(1)
  if (active) throw new ContentServiceError('该用途与主题下已有排队或执行中的内容任务', 'CONFLICT')
}

export async function createManualWordRevision(
  wordId: string,
  rawInput: unknown,
  actor: ContentActor,
) {
  if (!hasAdminPermission(actor.role, { content: ['create'] }))
    throw new ContentServiceError('当前角色无权录入内容', 'INSUFFICIENT_PERMISSION')
  const input = z
    .object({
      themeId: z.uuid(),
      purposeId: z.uuid(),
      modules: z.array(z.unknown()).min(1),
    })
    .safeParse(rawInput)
  if (!input.success)
    throw new ContentServiceError('请选择学习用途与内容主题，并填写完整内容', 'VALIDATION_FAILED')
  const modules = parseEditedModules({ modules: input.data.modules })
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${wordId}, 0))`)
    const [word] = await tx.select().from(words).where(eq(words.id, wordId)).for('update')
    if (!word || word.archivedAt)
      throw new ContentServiceError('词条不存在或已归档', 'INVALID_STATE')
    const theme = await lockThemeForNewUse(input.data.themeId, actor, tx)
    if (!theme) throw new ContentServiceError('内容主题不存在', 'NOT_FOUND')
    const purpose = await lockLearningPurposeForNewUse(input.data.purposeId, tx)
    await assertNoActiveScopeRun(wordId, purpose.id, theme.id, tx)
    const [latestScope] = await tx
      .select()
      .from(wordRevisions)
      .where(
        and(
          eq(wordRevisions.wordId, wordId),
          eq(wordRevisions.purposeId, purpose.id),
          eq(wordRevisions.themeId, theme.id),
        ),
      )
      .orderBy(desc(wordRevisions.revisionNumber))
      .limit(1)
    if (latestScope && latestScope.status !== 'approved')
      throw new ContentServiceError('该主题已有待处理内容，请先编辑或审核现有版本', 'CONFLICT')
    const latest = latestScope ? { number: latestScope.revisionNumber } : undefined
    const [created] = await tx
      .insert(wordRevisions)
      .values({
        wordId,
        purposeId: purpose.id,
        themeId: theme.id,
        themeScopeRevisionId: theme.scope.id,
        creationMethod: 'manual',
        revisionNumber: (latest?.number ?? 0) + 1,
        status: 'draft',
        contentStandardKey: 'short-training',
        contentStandardVersion: 'short-training.v2',
        contentHash: revisionContentHash(
          { standardKey: 'short-training', standardVersion: 'short-training.v2' },
          modules,
        ),
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!created) throw new ContentServiceError('录入内容失败', 'INVALID_STATE')
    const packageValue = contentPackageV2Schema.parse({
      schemaVersion: 'content-package.v2',
      contentStandardRef: { standardKey: 'short-training', standardVersion: 'short-training.v2' },
      modules,
      generationMetadata: nonGeneratedMetadata(created.id, 'manual'),
    })
    await tx
      .insert(revisionContentModules)
      .values(modules.map((module) => ({ wordRevisionId: created.id, ...module })))
    await rebuildRelationalProjection(tx, { ...created, lemma: word.lemma }, packageValue, actor)
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.created',
        targetType: 'word_revision',
        targetId: created.id,
        metadata: {
          wordId,
          purposeId: purpose.id,
          themeId: theme.id,
          themeScopeRevisionId: theme.scope.id,
          creationMethod: 'manual',
        },
      },
      tx,
    )
    await recordRevisionQuality(created.id, tx)
    return { revisionId: created.id }
  })
}

export type RevisionContentPackage = {
  revision: RevisionContentIdentity
  packageValue: ContentPackageV2
}

export async function loadRevisionContentPackage(
  revisionId: string,
  handle: DbHandle = db,
): Promise<RevisionContentPackage | null> {
  return (await loadRevisionContentPackages([revisionId], handle)).get(revisionId) ?? null
}

const revisionIdentityColumns = {
  id: wordRevisions.id,
  wordId: wordRevisions.wordId,
  lemma: words.lemma,
  status: wordRevisions.status,
  generationRunId: wordRevisions.generationRunId,
  sourceRevisionId: wordRevisions.sourceRevisionId,
  approvedGenerationSchemeId: wordRevisions.approvedGenerationSchemeId,
  contentStandardKey: wordRevisions.contentStandardKey,
  contentStandardVersion: wordRevisions.contentStandardVersion,
  contentHash: wordRevisions.contentHash,
  creationMethod: wordRevisions.creationMethod,
}

async function loadRevisionIdentities(
  revisionIds: readonly string[],
  handle: DbHandle,
): Promise<RevisionContentIdentity[]> {
  if (!revisionIds.length) return []
  return handle
    .select(revisionIdentityColumns)
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .where(inArray(wordRevisions.id, [...revisionIds]))
}

/**
 * Loads many content packages with a fixed number of queries: identities (plus one per level of
 * source-revision chains), modules, origin packages, scheme TTS capabilities and the TTS job
 * fallback. Each value equals what the single-revision loader returns; missing or invalid
 * content maps to null.
 */
export async function loadRevisionContentPackages(
  revisionIds: readonly string[],
  handle: DbHandle = db,
): Promise<Map<string, RevisionContentPackage | null>> {
  const ids = [...new Set(revisionIds)]
  const result = new Map<string, RevisionContentPackage | null>(ids.map((id) => [id, null]))
  if (!ids.length) return result

  const identities = new Map<string, RevisionContentIdentity>()
  for (const row of await loadRevisionIdentities(ids, handle)) identities.set(row.id, row)
  const requested = ids
    .map((id) => identities.get(id))
    .filter((revision): revision is RevisionContentIdentity =>
      Boolean(revision?.contentStandardKey && revision.contentStandardVersion),
    )
  if (!requested.length) return result

  // Origin generation: follow source revisions until one has a generation run.
  const chainOf = (revision: RevisionContentIdentity) => {
    const chain: RevisionContentIdentity[] = []
    const seen = new Set<string>()
    let current: RevisionContentIdentity | undefined = revision
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      chain.push(current)
      if (current.generationRunId || !current.sourceRevisionId) break
      current = identities.get(current.sourceRevisionId)
    }
    return chain
  }
  // One query per chain level; a source id that does not exist ends its chain.
  const askedSources = new Set<string>()
  for (;;) {
    const missing = new Set<string>()
    for (const revision of requested) {
      const source = chainOf(revision).at(-1)
      const sourceId = source && !source.generationRunId ? source.sourceRevisionId : null
      if (sourceId && !identities.has(sourceId) && !askedSources.has(sourceId))
        missing.add(sourceId)
    }
    if (!missing.size) break
    for (const id of missing) askedSources.add(id)
    for (const row of await loadRevisionIdentities([...missing], handle))
      identities.set(row.id, row)
  }
  const runIdByRevision = new Map<string, string>()
  for (const revision of requested) {
    const runId = chainOf(revision).find((item) => item.generationRunId)?.generationRunId
    if (runId) runIdByRevision.set(revision.id, runId)
  }

  const requestedIds = requested.map((revision) => revision.id)
  const runIds = [...new Set(runIdByRevision.values())]
  const [moduleRows, packageRows] = await Promise.all([
    handle
      .select()
      .from(revisionContentModules)
      .where(inArray(revisionContentModules.wordRevisionId, requestedIds))
      .orderBy(asc(revisionContentModules.position)),
    runIds.length
      ? handle
          .select({
            generationRunId: generatedContentPackages.generationRunId,
            schemaVersion: sql<unknown>`${generatedContentPackages.content}->>'schemaVersion'`,
            generationMetadata: sql<unknown>`${generatedContentPackages.content}->'generationMetadata'`,
          })
          .from(generatedContentPackages)
          .where(inArray(generatedContentPackages.generationRunId, runIds))
      : [],
  ])
  const modulesByRevision = new Map<string, Array<(typeof moduleRows)[number]>>()
  for (const row of moduleRows) {
    modulesByRevision.set(row.wordRevisionId, [
      ...(modulesByRevision.get(row.wordRevisionId) ?? []),
      row,
    ])
  }
  const metadataByRun = new Map<string, ContentPackageV2['generationMetadata'] | null>()
  for (const row of packageRows) {
    if (!row.generationRunId) continue
    const parsed = generatedPackageReaderSchema.safeParse({
      schemaVersion: row.schemaVersion,
      generationMetadata: row.generationMetadata,
    })
    metadataByRun.set(row.generationRunId, parsed.success ? parsed.data.generationMetadata : null)
  }

  for (const revision of requested) {
    // The package schema validates every module, so a broken module still yields null.
    const modules = (modulesByRevision.get(revision.id) ?? []).map((row) => ({
      moduleKey: row.moduleKey,
      moduleType: row.moduleType,
      schemaVersion: row.schemaVersion,
      position: row.position,
      payload: row.payload,
      contentHash: row.contentHash,
    }))
    const runId = runIdByRevision.get(revision.id)
    const originMetadata = runId ? (metadataByRun.get(runId) ?? null) : null
    if (!originMetadata && revision.creationMethod === 'agent') continue
    const packageResult = contentPackageV2Schema.safeParse({
      schemaVersion: 'content-package.v2',
      contentStandardRef: {
        standardKey: revision.contentStandardKey,
        standardVersion: revision.contentStandardVersion,
      },
      modules,
      generationMetadata:
        originMetadata ?? nonGeneratedMetadata(revision.id, revision.creationMethod),
    })
    if (!packageResult.success) continue
    result.set(revision.id, { revision, packageValue: packageResult.data })
  }

  return result
}

function parseEditedModules(rawInput: unknown): ContentModule[] {
  const parsed = revisionEditInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('内容结构不完整', 'VALIDATION_FAILED', {
      content: parsed.error.issues.map((issue) => issue.message),
    })
  }
  try {
    const sealed = parsed.data.modules.map((module) =>
      sealContentModule({
        moduleKey: module.moduleKey,
        moduleType: module.moduleType as ContentModule['moduleType'],
        schemaVersion: module.schemaVersion as ContentModule['schemaVersion'],
        position: module.position,
        payload: module.payload,
      }),
    )
    return sealed
  } catch (error) {
    throw new ContentServiceError(
      error instanceof Error ? error.message : '内容结构不完整',
      'VALIDATION_FAILED',
    )
  }
}

async function rebuildRelationalProjection(
  tx: DbTransaction,
  revision: RevisionContentIdentity,
  packageValue: ContentPackageV2,
  actor: ContentActor,
): Promise<void> {
  const projection = projectContentPackageV2ToAdminDto(packageValue)
  const questionIds = await tx
    .select({ id: questionRevisions.id })
    .from(questionRevisions)
    .where(eq(questionRevisions.wordRevisionId, revision.id))
  if (questionIds.length > 0) {
    await tx.delete(questionOptions).where(
      inArray(
        questionOptions.questionRevisionId,
        questionIds.map((item) => item.id),
      ),
    )
  }
  await tx.delete(questionRevisions).where(eq(questionRevisions.wordRevisionId, revision.id))
  await tx.delete(wordRevisionContexts).where(eq(wordRevisionContexts.wordRevisionId, revision.id))
  const senseIds = await tx
    .select({ id: wordSenses.id })
    .from(wordSenses)
    .where(eq(wordSenses.wordRevisionId, revision.id))
  if (senseIds.length > 0) {
    await tx.delete(wordExamples).where(
      inArray(
        wordExamples.wordSenseId,
        senseIds.map((item) => item.id),
      ),
    )
  }
  await tx.delete(wordSenses).where(eq(wordSenses.wordRevisionId, revision.id))
  await tx
    .delete(wordRevisionGeneratedContents)
    .where(eq(wordRevisionGeneratedContents.wordRevisionId, revision.id))

  for (const sense of projection.lexical.senses) {
    const [senseRow] = await tx
      .insert(wordSenses)
      .values({
        wordRevisionId: revision.id,
        publicId: stableSensePublicId(revision.wordId, sense.senseKey),
        senseKey: sense.senseKey,
        position: sense.position,
        partOfSpeech: sense.partOfSpeech,
        definitionZh: sense.definitionZh,
        definitionEn: sense.definitionEn,
        usageNote: sense.usageNote,
      })
      .returning({ id: wordSenses.id })
    if (!senseRow) throw new ContentServiceError('内容投影写入失败', 'INVALID_STATE')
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
  const [anchor] = await tx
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
    .returning({ id: wordRevisionContexts.id })
  if (!anchor) throw new ContentServiceError('内容投影写入失败', 'INVALID_STATE')
  const contexts = await tx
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
  const contextByKey = new Map(contexts.map((context) => [context.contextKey, context.id]))
  for (const question of projection.exercise.questions) {
    const contextId = contextByKey.get(question.context.contextKey)
    if (!contextId) throw new ContentServiceError('题目语境投影写入失败', 'INVALID_STATE')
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
        createdByAdminUserId: actor.adminUserId,
      })
      .returning({ id: questionRevisions.id })
    if (!questionRow) throw new ContentServiceError('题目投影写入失败', 'INVALID_STATE')
    if (question.format === 'single_choice') {
      await tx.insert(questionOptions).values(
        question.options.map((option, index) => {
          const analysis = question.optionAnalyses.find((item) => item.optionKey === option.key)
          return {
            questionRevisionId: questionRow.id,
            position: index + 1,
            optionKey: option.key,
            text: option.text,
            translationZh: option.translationZh,
            isCorrect: option.key === question.answer,
            analysisRole: analysis?.role,
            analysisZh: analysis?.analysisZh,
          }
        }),
      )
    }
  }
}

export async function updateDraftRevisionContent(
  revisionId: string,
  rawInput: unknown,
  actor: ContentActor,
  expectedContentHash?: string,
): Promise<{ revisionId: string; contentHash: string }> {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权编辑内容版本', 'INSUFFICIENT_PERMISSION')
  }
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(wordRevisions)
      .where(eq(wordRevisions.id, revisionId))
      .for('update')
    if (!locked) throw new ContentServiceError('内容版本不存在', 'NOT_FOUND')
    const [word] = await tx
      .select({ archivedAt: words.archivedAt })
      .from(words)
      .where(eq(words.id, locked.wordId))
      .for('share')
    if (!word || word.archivedAt)
      throw new ContentServiceError('词条不存在或已归档', 'INVALID_STATE')
    await lockThemeForExistingContent(locked.themeId, actor, tx)
    if (locked.status !== 'draft') {
      throw new ContentServiceError('只有草稿内容可以编辑', 'INVALID_STATE')
    }
    if (expectedContentHash && locked.contentHash !== expectedContentHash) {
      throw new ContentServiceError('内容已更新，请刷新后重试', 'INVALID_STATE')
    }
    const current = await loadRevisionContentPackage(revisionId, tx)
    if (
      !current ||
      current.revision.contentHash !==
        revisionContentHash(current.packageValue.contentStandardRef, current.packageValue.modules)
    ) {
      throw new ContentServiceError('旧版内容不能原地升级，请重新生成', 'INVALID_STATE')
    }
    const modules = parseEditedModules(rawInput)
    const packageResult = contentPackageV2Schema.safeParse({
      ...current.packageValue,
      modules,
    })
    if (!packageResult.success) {
      throw new ContentServiceError('内容未通过完整性校验', 'VALIDATION_FAILED', {
        content: packageResult.error.issues.map((issue) => issue.message),
      })
    }
    const contentHash = revisionContentHash(packageResult.data.contentStandardRef, modules)
    await tx
      .delete(revisionContentModules)
      .where(eq(revisionContentModules.wordRevisionId, revisionId))
    await tx.insert(revisionContentModules).values(
      modules.map((module) => ({
        wordRevisionId: revisionId,
        moduleKey: module.moduleKey,
        moduleType: module.moduleType,
        schemaVersion: module.schemaVersion,
        position: module.position,
        payload: module.payload,
        contentHash: module.contentHash,
      })),
    )
    await rebuildRelationalProjection(tx, current.revision, packageResult.data, actor)
    const expectedTtsInputs = extractTtsSourceInputs({
      // Every version slot is re-hashed, so an edit also marks optional question contexts stale.
      capability: expectedTtsCapability({ british: false, questionContext: true }),
      packageValue: packageResult.data,
      lemma: current.revision.lemma,
    })
    const expectedTtsHashBySlot = new Map(
      expectedTtsInputs.map((input) => [input.slotInstanceKey, input.sourceTextHash]),
    )
    const currentAudioBindings = await tx
      .select({
        id: revisionAudioBindings.id,
        slotInstanceKey: revisionAudioBindings.slotInstanceKey,
        sourceTextHash: revisionAudioBindings.sourceTextHash,
        status: revisionAudioBindings.status,
      })
      .from(revisionAudioBindings)
      .where(
        and(
          eq(revisionAudioBindings.wordRevisionId, revisionId),
          inArray(revisionAudioBindings.status, ['active', 'stale']),
          inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
        ),
      )
      .for('update')
    const staleAudioSlots: string[] = []
    for (const binding of currentAudioBindings) {
      const status =
        expectedTtsHashBySlot.get(binding.slotInstanceKey) === binding.sourceTextHash
          ? 'active'
          : 'stale'
      if (status === 'stale') staleAudioSlots.push(binding.slotInstanceKey)
      if (binding.status !== status) {
        await tx
          .update(revisionAudioBindings)
          .set({ status })
          .where(eq(revisionAudioBindings.id, binding.id))
      }
    }
    await tx
      .update(wordRevisions)
      .set({ contentHash, updatedAt: new Date() })
      .where(and(eq(wordRevisions.id, revisionId), eq(wordRevisions.status, 'draft')))
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.content_updated',
        targetType: 'word_revision',
        targetId: revisionId,
        metadata: {
          wordId: current.revision.wordId,
          contentHash,
          staleAudioSlots,
        },
      },
      tx,
    )
    await recordRevisionQuality(revisionId, tx)
    return { revisionId, contentHash }
  })
}

export async function updateDraftRevisionSection(
  revisionId: string,
  rawInput: unknown,
  actor: ContentActor,
): Promise<{ revisionId: string; contentHash: string }> {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权编辑内容版本', 'INSUFFICIENT_PERMISSION')
  }
  const input = z
    .strictObject({
      wordId: z.uuid(),
      section: revisionSectionSchema,
      expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/i),
      fields: z.record(z.string().max(240), z.string().max(20_000)),
    })
    .safeParse(rawInput)
  if (!input.success)
    throw new ContentServiceError('编辑表单无效，请刷新后重试', 'VALIDATION_FAILED')
  const current = await loadRevisionContentPackage(revisionId)
  if (!current || current.revision.wordId !== input.data.wordId) {
    throw new ContentServiceError('内容版本不存在或不能编辑', 'NOT_FOUND')
  }
  if (current.revision.status !== 'draft') {
    throw new ContentServiceError('只有草稿内容可以编辑', 'INVALID_STATE')
  }
  if (current.revision.contentHash !== input.data.expectedContentHash) {
    throw new ContentServiceError('内容已更新，请刷新后重试', 'INVALID_STATE')
  }
  const modules = applyRevisionSectionEdit(
    current.packageValue.modules,
    input.data.section,
    input.data.fields,
  )
  // The existing write transaction locks the Revision and rechecks status and hash.
  return updateDraftRevisionContent(revisionId, { modules }, actor, input.data.expectedContentHash)
}

export async function getRevisionEditableContent(revisionId: string, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容版本', 'INSUFFICIENT_PERMISSION')
  }
  const content = await loadRevisionContentPackage(revisionId)
  if (!content) return null
  return {
    revisionId,
    status: content.revision.status,
    contentHash: content.revision.contentHash,
    modules: content.packageValue.modules,
  }
}

export async function cloneLatestApprovedWordRevision(
  wordId: string,
  actor: ContentActor,
  sourceRevisionId?: string,
): Promise<{ revisionId: string }> {
  if (!hasAdminPermission(actor.role, { content: ['create'] })) {
    throw new ContentServiceError('当前角色无权创建内容版本', 'INSUFFICIENT_PERMISSION')
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${wordId}, 0))`)
    const [word] = await tx
      .select({ id: words.id, archivedAt: words.archivedAt })
      .from(words)
      .where(eq(words.id, wordId))
      .for('update')
    if (!word) throw new ContentServiceError('词条不存在', 'NOT_FOUND')
    if (word.archivedAt) throw new ContentServiceError('已归档词条不能创建版本', 'INVALID_STATE')
    // Numbers restart per content scope, so the most recent revision across scopes is by time.
    const [latest] = await tx
      .select()
      .from(wordRevisions)
      .where(eq(wordRevisions.wordId, wordId))
      .orderBy(desc(wordRevisions.createdAt), desc(wordRevisions.revisionNumber))
      .limit(1)
      .for('update')
    if (!latest) throw new ContentServiceError('词条没有可复制的内容版本', 'INVALID_STATE')
    const [sourceRevision] = sourceRevisionId
      ? await tx
          .select()
          .from(wordRevisions)
          .where(and(eq(wordRevisions.id, sourceRevisionId), eq(wordRevisions.wordId, wordId)))
          .limit(1)
      : [latest]
    const sourceIsCurrent =
      sourceRevision &&
      !(
        await tx
          .select({ id: wordRevisions.id })
          .from(wordRevisions)
          .where(
            and(
              eq(wordRevisions.wordId, wordId),
              eq(wordRevisions.purposeId, sourceRevision.purposeId),
              eq(wordRevisions.themeId, sourceRevision.themeId),
              sql`${wordRevisions.revisionNumber} > ${sourceRevision.revisionNumber}`,
            ),
          )
          .limit(1)
      ).length
    if (sourceRevision?.status !== 'approved' || !sourceIsCurrent) {
      throw new ContentServiceError('只能从当前最新且已批准的内容复制新草稿', 'INVALID_STATE')
    }
    await lockThemeForExistingContent(sourceRevision.themeId, actor, tx)
    await assertNoActiveScopeRun(wordId, sourceRevision.purposeId, sourceRevision.themeId, tx)
    const source = await loadRevisionContentPackage(sourceRevision.id, tx)
    if (!source || !sourceRevision.contentHash) {
      throw new ContentServiceError('已批准内容不完整，不能复制', 'INVALID_STATE')
    }
    const [created] = await tx
      .insert(wordRevisions)
      .values({
        wordId,
        revisionNumber: sourceRevision.revisionNumber + 1,
        purposeId: sourceRevision.purposeId,
        themeId: sourceRevision.themeId,
        themeScopeRevisionId: sourceRevision.themeScopeRevisionId,
        creationMethod: 'manual',
        status: 'draft',
        note: '从最新已批准版本复制的手工修订草稿',
        approvedGenerationSchemeId: sourceRevision.approvedGenerationSchemeId,
        contentStandardKey: sourceRevision.contentStandardKey,
        contentStandardVersion: sourceRevision.contentStandardVersion,
        contentHash: sourceRevision.contentHash,
        sourceRevisionId: sourceRevision.id,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning({ id: wordRevisions.id })
    if (!created) throw new ContentServiceError('创建内容版本失败', 'INVALID_STATE')
    await tx.insert(revisionContentModules).values(
      source.packageValue.modules.map((module) => ({
        wordRevisionId: created.id,
        moduleKey: module.moduleKey,
        moduleType: module.moduleType,
        schemaVersion: module.schemaVersion,
        position: module.position,
        payload: module.payload,
        contentHash: module.contentHash,
      })),
    )
    await rebuildRelationalProjection(
      tx,
      {
        ...source.revision,
        id: created.id,
        status: 'draft',
        generationRunId: null,
        sourceRevisionId: sourceRevision.id,
      },
      source.packageValue,
      actor,
    )
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.created',
        targetType: 'word_revision',
        targetId: created.id,
        metadata: {
          wordId,
          revisionNumber: sourceRevision.revisionNumber + 1,
          sourceRevisionId: sourceRevision.id,
        },
      },
      tx,
    )
    await recordRevisionQuality(created.id, tx)
    return { revisionId: created.id }
  })
}
