import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  approvedGenerationSchemes,
  backgroundJobs,
  generatedContentPackages,
  generationBatchPurposes,
  generationProviderCalls,
  generationRuns,
  questionOptions,
  questionRevisions,
  wordExamples,
  wordRevisionContexts,
  wordRevisionGeneratedContents,
  wordRevisions,
  wordSenses,
  words,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { presentGeneratedContentForOperators } from '@/modules/content/generation/admin-presentation'
import { hashGeneratedContent } from '@/modules/content/generation/content-hash'
import { contentPackageV2Schema } from '@/modules/content/generation/content-package-v2'
import {
  projectContentPackageV2ToAdminDto,
  projectContentPackageV2ToAdminReadModel,
} from '@/modules/content/generation/content-package-v2-adapter'
import {
  type AdminContentReadModel,
  adminContentReadModelSchema,
  exerciseOutputSchema,
  type GeneratedContentQuestion,
  lexicalOutputSchema,
} from '@/modules/content/generation/contracts'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import type { RevisionStatus } from '@/modules/content/revision-state'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'

export type AdminGenerationRunStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export type AdminGenerationRun = {
  runId: string
  jobId: string
  status: AdminGenerationRunStatus
  jobStatus: AdminGenerationRunStatus
  approvedSchemeId: string
  provider: string
  model: string
  inputSchemaVersion: string
  trigger: 'initial' | 'regenerate'
  regenerationKey: string
  revisionId: string | null
  errorMessage: string | null
  createdAt: Date
  startedAt: Date | null
  completedAt: Date | null
}

export type AdminGeneratedContent = {
  wordId: string
  lemma: string
  revisionId: string
  revisionNumber: number
  revisionStatus: RevisionStatus
  revisionNote: string | null
  createdAt: Date
  updatedAt: Date
  contentHash: string
  contentCompatibility: 'current' | 'historical'
  /** PostgreSQL projection; current-standard content is checked against its immutable package. */
  package: AdminContentReadModel
  readingTitleZh: string | null
  scheme: { title: string; conversationId: string } | null
  questionDetails: GeneratedContentQuestion[]
  run: AdminGenerationRun | null
}

export type AdminGeneratedQuestionWord = {
  wordId: string
  lemma: string
  revisionId: string
  revisionNumber: number
  status: RevisionStatus
  runId: string
  approvedSchemeId: string
  questionCount: number
  updatedAt: Date
}

function assertReadPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成内容', 'INSUFFICIENT_PERMISSION')
  }
}

function invalidProjection(reason?: string): never {
  throw new ContentServiceError(
    '生成内容与当前内容版本不匹配',
    'INVALID_STATE',
    reason ? { projection: [reason] } : undefined,
  )
}

function lastErrorMessage(value: Record<string, unknown> | null): string | null {
  if (!value) return null
  return '内容生成未完成，请稍后重试或联系技术支持。'
}

const storedGenerationMetadataReaderSchema = z
  .object({
    generationRunId: z.uuid().optional(),
    providerCallIds: z.array(z.uuid()),
    inputHash: z.string().regex(/^[a-f0-9]{64}$/i),
    nodes: z.array(
      z
        .object({
          nodeKey: z.string(),
          repairCount: z.number().int().nonnegative(),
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

const storedPackageHeaderReaderSchema = z
  .object({
    schemaVersion: z.literal('content-package.v2'),
    generationMetadata: storedGenerationMetadataReaderSchema,
  })
  .passthrough()

type StoredGenerationMetadata = z.infer<typeof storedGenerationMetadataReaderSchema>

function readStoredPackageHeader(raw: unknown) {
  const result = storedPackageHeaderReaderSchema.safeParse(raw)
  if (!result.success) invalidProjection()
  return result.data
}

function assertStoredPackageIntegrity(expected: {
  runId: string
  inputHash: string
  schemaVersion: string
  contentHash: string
  metadata: StoredGenerationMetadata
  canonicalContent: unknown | null
}): void {
  if (
    expected.schemaVersion !== 'content-package.v2' ||
    expected.metadata.generationRunId !== expected.runId ||
    expected.metadata.inputHash !== expected.inputHash
  ) {
    throw new ContentServiceError('生成内容与当前内容版本不匹配', 'INVALID_STATE')
  }
  if (
    expected.canonicalContent &&
    hashGeneratedContent(expected.canonicalContent) !== expected.contentHash
  ) {
    throw new ContentServiceError('生成内容完整性检查未通过', 'INVALID_STATE')
  }
}

function runFromRow(row: {
  runId: string
  jobId: string
  runStatus: AdminGenerationRunStatus
  jobStatus: AdminGenerationRunStatus
  approvedSchemeId: string
  generationBatchId: string | null
  retryOfGenerationRunId: string | null
  inputSchemaVersion: string
  regenerationKey: string
  provider: string
  model: string
  revisionId: string | null
  lastError: Record<string, unknown> | null
  createdAt: Date
  startedAt: Date | null
  completedAt: Date | null
}): AdminGenerationRun {
  return {
    runId: row.runId,
    jobId: row.jobId,
    status: row.runStatus,
    jobStatus: row.jobStatus,
    approvedSchemeId: row.approvedSchemeId,
    provider: row.provider,
    model: row.model,
    inputSchemaVersion: row.inputSchemaVersion,
    trigger: row.retryOfGenerationRunId ? 'regenerate' : 'initial',
    regenerationKey: row.regenerationKey,
    revisionId: row.revisionId,
    errorMessage: lastErrorMessage(row.lastError),
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
  }
}

async function loadRunChannels(
  runIds: string[],
): Promise<Map<string, { provider: string; model: string }>> {
  if (runIds.length === 0) return new Map()
  const rows = await db
    .select({
      runId: generationProviderCalls.generationRunId,
      provider: generationProviderCalls.provider,
      model: generationProviderCalls.model,
    })
    .from(generationProviderCalls)
    .where(inArray(generationProviderCalls.generationRunId, runIds))
    .orderBy(asc(generationProviderCalls.startedAt))
  const result = new Map<string, { provider: string; model: string }>()
  for (const row of rows) {
    if (row.runId) result.set(row.runId, { provider: row.provider, model: row.model })
  }
  return result
}

async function loadValidatedProjection(
  revisionId: string,
  metadata: StoredGenerationMetadata,
  expectedPackage: AdminContentReadModel | null,
): Promise<{ package: AdminContentReadModel; readingTitleZh: string | null }> {
  const generatedRows = await db
    .select()
    .from(wordRevisionGeneratedContents)
    .where(eq(wordRevisionGeneratedContents.wordRevisionId, revisionId))
  const senseRows = await db
    .select()
    .from(wordSenses)
    .where(eq(wordSenses.wordRevisionId, revisionId))
    .orderBy(asc(wordSenses.position))
  const contextRows = await db
    .select()
    .from(wordRevisionContexts)
    .where(eq(wordRevisionContexts.wordRevisionId, revisionId))
    .orderBy(asc(wordRevisionContexts.position))
  const questionRows = await db
    .select()
    .from(questionRevisions)
    .where(eq(questionRevisions.wordRevisionId, revisionId))
    .orderBy(asc(questionRevisions.position))
  if (generatedRows.length !== 1) invalidProjection()

  const senseIds = senseRows.map((sense) => sense.id)
  const questionIds = questionRows.map((question) => question.id)
  const exampleRows =
    senseIds.length > 0
      ? await db
          .select()
          .from(wordExamples)
          .where(inArray(wordExamples.wordSenseId, senseIds))
          .orderBy(asc(wordExamples.position))
      : []
  const optionRows =
    questionIds.length > 0
      ? await db
          .select()
          .from(questionOptions)
          .where(inArray(questionOptions.questionRevisionId, questionIds))
          .orderBy(asc(questionOptions.position))
      : []
  const generated = generatedRows[0]
  if (!generated) invalidProjection()

  const lexicalResult = lexicalOutputSchema.safeParse({
    schemaVersion: 'lexical-output.v1',
    pronunciationText: generated.pronunciationText,
    senses: senseRows.map((sense) => ({
      senseKey: sense.senseKey,
      position: sense.position,
      partOfSpeech: sense.partOfSpeech,
      definitionZh: sense.definitionZh,
      definitionEn: sense.definitionEn,
      usageNote: sense.usageNote,
      examples: exampleRows
        .filter((example) => example.wordSenseId === sense.id)
        .map((example) => ({
          position: example.position,
          sentence: example.sentence,
          translationZh: example.translationZh,
          targetText: example.targetText,
        })),
    })),
    relatedWords: generated.relatedWords,
  })
  if (!lexicalResult.success) invalidProjection(lexicalResult.error.message)

  const anchorRows = contextRows.filter((context) => context.kind === 'anchor_reading')
  if (anchorRows.length !== 1) invalidProjection()
  const anchor = anchorRows[0]
  if (!anchor) invalidProjection()
  const contextsByKey = new Map(contextRows.map((context) => [context.contextKey, context]))

  const questions = questionRows.map((question) => {
    const context = question.contextRef ? contextsByKey.get(question.contextRef) : undefined
    if (!context || context.id !== question.contextId) invalidProjection()
    const contextText = context.text ?? context.paragraphs?.join(' ')
    const contextTargetText = context.targetText ?? context.targetOccurrences?.[0]?.text
    if (!contextText || !contextTargetText) invalidProjection()
    const base = {
      questionKey: question.questionKey,
      position: question.position,
      focus: question.focus,
      context: {
        contextKey: context.contextKey,
        text: contextText,
        translationZh: context.translationZh,
        targetText: contextTargetText,
      },
      prompt: question.prompt,
      explanationZh: question.explanation,
      evidence: {
        quote: question.evidenceQuote,
        explanationZh: question.evidenceExplanationZh,
      },
      ...(question.senseKey ? { senseKey: question.senseKey } : {}),
      ...(question.learningSupport ? { learningSupport: question.learningSupport } : {}),
    }
    if (question.type === 'single_choice') {
      const options = optionRows
        .filter((option) => option.questionRevisionId === question.id)
        .map((option) => ({
          key: option.optionKey,
          text: option.text,
          translationZh: option.translationZh,
        }))
      const correctOptions = optionRows.filter(
        (option) => option.questionRevisionId === question.id && option.isCorrect,
      )
      if (
        correctOptions.length !== 1 ||
        correctOptions[0]?.optionKey !== question.answerKey ||
        question.explanationAnswerKey !== question.answerKey
      ) {
        invalidProjection()
      }
      return {
        ...base,
        format: 'single_choice' as const,
        answer: question.answerKey,
        explanationAnswerKey: question.explanationAnswerKey,
        options,
      }
    }
    if (
      optionRows.some((option) => option.questionRevisionId === question.id) ||
      question.answerBoolean !== question.explanationAnswerBoolean
    ) {
      invalidProjection()
    }
    return {
      ...base,
      format: 'true_false' as const,
      answer: question.answerBoolean,
      explanationAnswer: question.explanationAnswerBoolean,
    }
  })

  const exerciseResult = exerciseOutputSchema.safeParse({
    schemaVersion: 'exercise-output.v1',
    anchorReading: {
      contextId: anchor.contextKey,
      title: anchor.title,
      paragraphs: anchor.paragraphs,
      translationZh: anchor.translationZh,
      wordCount: anchor.wordCount,
      targetOccurrences: anchor.targetOccurrences,
      originalityStatement: anchor.originalityStatement,
    },
    questions,
    originalityStatement: generated.originalityStatement,
  })
  if (!exerciseResult.success) invalidProjection(exerciseResult.error.message)

  const lexicalNode = metadata.nodes.find((node) => node.nodeKey === 'lexical')
  const exerciseNode = metadata.nodes.find((node) => node.nodeKey === 'reading-assets')
  const projection = adminContentReadModelSchema.parse({
    schemaVersion: 'content-package.v1',
    lexical: lexicalResult.data,
    exercise: exerciseResult.data,
    editorialLearningPriority: expectedPackage?.editorialLearningPriority ?? null,
    generationMetadata: {
      ...(metadata.generationRunId ? { generationRunId: metadata.generationRunId } : {}),
      providerCallIds: metadata.providerCallIds,
      inputHash: metadata.inputHash,
      lexicalOutputHash: hashGeneratedContent(lexicalResult.data),
      exerciseOutputHash: hashGeneratedContent(exerciseResult.data),
      stageIds: {},
      stageSummaries: {
        lexical: { validation: 'passed', repairCount: lexicalNode?.repairCount ?? 0 },
        exercise: { validation: 'passed', repairCount: exerciseNode?.repairCount ?? 0 },
      },
      totalInputTokens: metadata.totalInputTokens,
      totalOutputTokens: metadata.totalOutputTokens,
      totalCacheTokens: metadata.totalCacheTokens,
      totalCostMicros: metadata.totalCostMicros,
      totalLatencyMs: metadata.totalLatencyMs,
    },
  })
  if (expectedPackage && JSON.stringify(projection) !== JSON.stringify(expectedPackage)) {
    invalidProjection('关系化内容与当前冻结内容包不一致')
  }
  return { package: projection, readingTitleZh: anchor.titleZh }
}

export async function listAdminGenerationRunsForWord(
  wordId: string,
  actor: ContentActor,
  scope?: { purposeId?: string; themeId?: string },
): Promise<AdminGenerationRun[]> {
  assertReadPermission(actor)
  const rows = await db
    .select({
      runId: generationRuns.id,
      jobId: backgroundJobs.id,
      runStatus: generationRuns.status,
      jobStatus: backgroundJobs.status,
      approvedSchemeId: generationRuns.approvedGenerationSchemeId,
      generationBatchId: generationRuns.generationBatchId,
      retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
      inputSchemaVersion: generationRuns.inputSchemaVersion,
      regenerationKey: generationRuns.regenerationKey,
      revisionId: generationRuns.wordRevisionId,
      lastError: generationRuns.lastError,
      createdAt: generationRuns.createdAt,
      startedAt: generationRuns.startedAt,
      completedAt: generationRuns.completedAt,
    })
    .from(generationRuns)
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .innerJoin(
      generationBatchPurposes,
      eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
    )
    .where(
      and(
        eq(generationRuns.wordId, wordId),
        scope?.purposeId ? eq(generationBatchPurposes.purposeId, scope.purposeId) : undefined,
        scope?.themeId ? eq(generationBatchPurposes.themeId, scope.themeId) : undefined,
      ),
    )
    .orderBy(desc(generationRuns.createdAt))
  const channels = await loadRunChannels(rows.map((row) => row.runId))
  return rows.map((row) => {
    const channel = channels.get(row.runId)
    return runFromRow({
      ...row,
      provider: channel?.provider ?? '未记录',
      model: channel?.model ?? '未记录',
    })
  })
}

async function loadGeneratedContent(
  conditions: ReturnType<typeof eq>[],
  actor: ContentActor,
): Promise<AdminGeneratedContent | null> {
  assertReadPermission(actor)
  const [row] = await db
    .select({
      wordId: words.id,
      lemma: words.lemma,
      revisionId: wordRevisions.id,
      revisionNumber: wordRevisions.revisionNumber,
      revisionStatus: wordRevisions.status,
      revisionNote: wordRevisions.note,
      revisionCreatedAt: wordRevisions.createdAt,
      revisionUpdatedAt: wordRevisions.updatedAt,
      contentHash: wordRevisions.contentHash,
      immutableContentHash: generatedContentPackages.contentHash,
      schemaVersion: generatedContentPackages.schemaVersion,
      content: generatedContentPackages.content,
      runId: generationRuns.id,
      jobId: backgroundJobs.id,
      runStatus: generationRuns.status,
      jobStatus: backgroundJobs.status,
      approvedSchemeId: generationRuns.approvedGenerationSchemeId,
      schemeTitle: approvedGenerationSchemes.title,
      schemeConversationId: approvedGenerationSchemes.conversationId,
      generationBatchId: generationRuns.generationBatchId,
      retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
      inputSchemaVersion: generationRuns.inputSchemaVersion,
      inputHash: generationRuns.inputHash,
      regenerationKey: generationRuns.regenerationKey,
      runRevisionId: generationRuns.wordRevisionId,
      lastError: generationRuns.lastError,
      runCreatedAt: generationRuns.createdAt,
      startedAt: generationRuns.startedAt,
      completedAt: generationRuns.completedAt,
    })
    .from(generatedContentPackages)
    .innerJoin(wordRevisions, eq(wordRevisions.id, generatedContentPackages.wordRevisionId))
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .innerJoin(generationRuns, eq(generationRuns.id, generatedContentPackages.generationRunId))
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .leftJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationRuns.approvedGenerationSchemeId),
    )
    .where(and(...conditions))
    .orderBy(desc(wordRevisions.revisionNumber))
    .limit(1)
  if (!row) return null
  if (row.runRevisionId !== row.revisionId || row.runStatus !== 'succeeded') {
    throw new ContentServiceError('生成记录与当前内容草稿不匹配', 'INVALID_STATE')
  }
  const header = readStoredPackageHeader(row.content)
  const currentContent = await loadRevisionContentPackage(row.revisionId)
  const canonicalContent = currentContent ? contentPackageV2Schema.parse(row.content) : null
  assertStoredPackageIntegrity({
    runId: row.runId,
    inputHash: row.inputHash,
    schemaVersion: row.schemaVersion,
    contentHash: row.immutableContentHash,
    metadata: header.generationMetadata,
    canonicalContent,
  })
  const expectedPackage = currentContent
    ? projectContentPackageV2ToAdminReadModel(currentContent.packageValue)
    : null
  const channel = (await loadRunChannels([row.runId])).get(row.runId)
  const projection = await loadValidatedProjection(
    row.revisionId,
    header.generationMetadata,
    expectedPackage,
  )
  const packageValue = presentGeneratedContentForOperators(
    projection.package,
    channel?.provider ?? '未记录',
  )
  return {
    wordId: row.wordId,
    lemma: row.lemma,
    revisionId: row.revisionId,
    revisionNumber: row.revisionNumber,
    revisionStatus: row.revisionStatus,
    revisionNote: row.revisionNote,
    createdAt: row.revisionCreatedAt,
    updatedAt: row.revisionUpdatedAt,
    contentHash: row.contentHash ?? row.immutableContentHash,
    contentCompatibility: expectedPackage ? 'current' : 'historical',
    package: packageValue,
    readingTitleZh: projection.readingTitleZh,
    scheme:
      row.schemeTitle && row.schemeConversationId
        ? { title: row.schemeTitle, conversationId: row.schemeConversationId }
        : null,
    questionDetails: currentContent
      ? projectContentPackageV2ToAdminDto(currentContent.packageValue).exercise.questions
      : [],
    run: runFromRow({
      runId: row.runId,
      jobId: row.jobId,
      runStatus: row.runStatus,
      jobStatus: row.jobStatus,
      approvedSchemeId: row.approvedSchemeId,
      generationBatchId: row.generationBatchId,
      retryOfGenerationRunId: row.retryOfGenerationRunId,
      inputSchemaVersion: row.inputSchemaVersion,
      regenerationKey: row.regenerationKey,
      provider: channel?.provider ?? '未记录',
      model: channel?.model ?? '未记录',
      revisionId: row.runRevisionId,
      lastError: row.lastError,
      createdAt: row.runCreatedAt,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
    }),
  }
}

async function loadRevisionBackedContent(
  revisionId: string,
  actor: ContentActor,
): Promise<AdminGeneratedContent | null> {
  assertReadPermission(actor)
  const [revision] = await db
    .select({
      wordId: words.id,
      lemma: words.lemma,
      revisionId: wordRevisions.id,
      revisionNumber: wordRevisions.revisionNumber,
      revisionStatus: wordRevisions.status,
      revisionNote: wordRevisions.note,
      revisionCreatedAt: wordRevisions.createdAt,
      revisionUpdatedAt: wordRevisions.updatedAt,
      contentHash: wordRevisions.contentHash,
      generationRunId: wordRevisions.generationRunId,
    })
    .from(wordRevisions)
    .innerJoin(words, eq(words.id, wordRevisions.wordId))
    .where(eq(wordRevisions.id, revisionId))
    .limit(1)
  if (!revision) return null
  const currentContent = await loadRevisionContentPackage(revisionId)
  const originRunId =
    revision.generationRunId ?? currentContent?.packageValue.generationMetadata.generationRunId
  if (!originRunId) {
    if (!currentContent) return null
    const projected = projectContentPackageV2ToAdminDto(currentContent.packageValue)
    const projection = await loadValidatedProjection(
      revisionId,
      currentContent.packageValue.generationMetadata,
      projectContentPackageV2ToAdminReadModel(currentContent.packageValue),
    )
    return {
      ...revision,
      createdAt: revision.revisionCreatedAt,
      updatedAt: revision.revisionUpdatedAt,
      contentHash: revision.contentHash ?? '',
      contentCompatibility: 'current',
      package: projection.package,
      readingTitleZh: projection.readingTitleZh,
      scheme: null,
      questionDetails: projected.exercise.questions,
      run: null,
    }
  }
  const [row] = await db
    .select({
      immutableContentHash: generatedContentPackages.contentHash,
      schemaVersion: generatedContentPackages.schemaVersion,
      content: generatedContentPackages.content,
      runId: generationRuns.id,
      jobId: backgroundJobs.id,
      runStatus: generationRuns.status,
      jobStatus: backgroundJobs.status,
      approvedSchemeId: generationRuns.approvedGenerationSchemeId,
      schemeTitle: approvedGenerationSchemes.title,
      schemeConversationId: approvedGenerationSchemes.conversationId,
      generationBatchId: generationRuns.generationBatchId,
      retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
      inputSchemaVersion: generationRuns.inputSchemaVersion,
      inputHash: generationRuns.inputHash,
      regenerationKey: generationRuns.regenerationKey,
      runRevisionId: generationRuns.wordRevisionId,
      lastError: generationRuns.lastError,
      runCreatedAt: generationRuns.createdAt,
      startedAt: generationRuns.startedAt,
      completedAt: generationRuns.completedAt,
    })
    .from(generationRuns)
    .innerJoin(
      generatedContentPackages,
      eq(generatedContentPackages.generationRunId, generationRuns.id),
    )
    .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
    .leftJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationRuns.approvedGenerationSchemeId),
    )
    .where(eq(generationRuns.id, originRunId))
    .limit(1)
  if (row?.runStatus !== 'succeeded') return null
  const header = readStoredPackageHeader(row.content)
  const canonicalContent = currentContent ? contentPackageV2Schema.parse(row.content) : null
  assertStoredPackageIntegrity({
    runId: row.runId,
    inputHash: row.inputHash,
    schemaVersion: row.schemaVersion,
    contentHash: row.immutableContentHash,
    metadata: header.generationMetadata,
    canonicalContent,
  })
  const expectedPackage = currentContent
    ? projectContentPackageV2ToAdminReadModel(currentContent.packageValue)
    : null
  const channel = (await loadRunChannels([row.runId])).get(row.runId)
  const projection = await loadValidatedProjection(
    revisionId,
    header.generationMetadata,
    expectedPackage,
  )
  const packageValue = presentGeneratedContentForOperators(
    projection.package,
    channel?.provider ?? '未记录',
  )
  return {
    ...revision,
    createdAt: revision.revisionCreatedAt,
    updatedAt: revision.revisionUpdatedAt,
    contentHash: revision.contentHash ?? row.immutableContentHash,
    contentCompatibility: expectedPackage ? 'current' : 'historical',
    package: packageValue,
    readingTitleZh: projection.readingTitleZh,
    scheme:
      row.schemeTitle && row.schemeConversationId
        ? { title: row.schemeTitle, conversationId: row.schemeConversationId }
        : null,
    questionDetails: currentContent
      ? projectContentPackageV2ToAdminDto(currentContent.packageValue).exercise.questions
      : [],
    run: runFromRow({
      runId: row.runId,
      jobId: row.jobId,
      runStatus: row.runStatus,
      jobStatus: row.jobStatus,
      approvedSchemeId: row.approvedSchemeId,
      generationBatchId: row.generationBatchId,
      retryOfGenerationRunId: row.retryOfGenerationRunId,
      inputSchemaVersion: row.inputSchemaVersion,
      regenerationKey: row.regenerationKey,
      provider: channel?.provider ?? '未记录',
      model: channel?.model ?? '未记录',
      revisionId: row.runRevisionId,
      lastError: row.lastError,
      createdAt: row.runCreatedAt,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
    }),
  }
}

export async function getAdminGeneratedContentForRevision(
  revisionId: string,
  actor: ContentActor,
): Promise<AdminGeneratedContent | null> {
  return (
    (await loadGeneratedContent([eq(wordRevisions.id, revisionId)], actor)) ??
    loadRevisionBackedContent(revisionId, actor)
  )
}

export async function getAdminGeneratedContentForWord(
  wordId: string,
  actor: ContentActor,
  revisionId?: string,
): Promise<AdminGeneratedContent | null> {
  const conditions = [eq(words.id, wordId)]
  if (revisionId) conditions.push(eq(wordRevisions.id, revisionId))
  const generated = await loadGeneratedContent(conditions, actor)
  if (generated) return generated
  const [target] = await db
    .select({ id: wordRevisions.id })
    .from(wordRevisions)
    .where(
      revisionId
        ? and(eq(wordRevisions.wordId, wordId), eq(wordRevisions.id, revisionId))
        : eq(wordRevisions.wordId, wordId),
    )
    .orderBy(desc(wordRevisions.revisionNumber))
    .limit(1)
  return target ? loadRevisionBackedContent(target.id, actor) : null
}

export async function listAdminGeneratedQuestionWords(
  actor: ContentActor,
): Promise<AdminGeneratedQuestionWord[]> {
  assertReadPermission(actor)
  const rows = await db
    .select({ revisionId: wordRevisions.id })
    .from(generatedContentPackages)
    .innerJoin(wordRevisions, eq(wordRevisions.id, generatedContentPackages.wordRevisionId))
    .orderBy(desc(wordRevisions.createdAt))
  const contents: Array<AdminGeneratedContent | null> = []
  for (const row of rows) {
    contents.push(await loadGeneratedContent([eq(wordRevisions.id, row.revisionId)], actor))
  }
  return contents.flatMap((content) =>
    content
      ? [
          {
            wordId: content.wordId,
            lemma: content.lemma,
            revisionId: content.revisionId,
            revisionNumber: content.revisionNumber,
            status: content.revisionStatus,
            runId: content.run?.runId ?? '',
            approvedSchemeId: content.run?.approvedSchemeId ?? '',
            questionCount: content.package.exercise.questions.length,
            updatedAt: content.updatedAt,
          },
        ]
      : [],
  )
}
