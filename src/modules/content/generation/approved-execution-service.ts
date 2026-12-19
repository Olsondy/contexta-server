import { eq } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  approvedGenerationSchemes,
  contentThemes,
  generationBatchPurposes,
  words,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import {
  type ApprovedGenerationScheme,
  type ApprovedSchemePurpose,
  approvedGenerationSchemeSchema,
} from './approved-scheme-contracts'
import { type GenerationInputV2, generationInputV2Schema } from './contracts'
import type { ExplicitContentModelSelection } from './execution-model-contracts'
import { renderContentGenerationExecution } from './execution-prompt-renderer'
import { stableGenerationHash } from './stable-hash'

export async function loadApprovedGenerationScheme(
  approvedSchemeId: string,
  handle: DbHandle = db,
): Promise<ApprovedGenerationScheme> {
  const [row] = await handle
    .select()
    .from(approvedGenerationSchemes)
    .where(eq(approvedGenerationSchemes.id, approvedSchemeId))
    .limit(1)
  if (!row) throw new ContentServiceError('不可变 Scheme 不存在', 'NOT_FOUND')
  const scheme = approvedGenerationSchemeSchema.safeParse(row.configuration)
  if (
    !scheme.success ||
    scheme.data.id !== row.id ||
    scheme.data.compilation.schemeHash !== row.schemeHash ||
    stableGenerationHash(
      Object.fromEntries(Object.entries(scheme.data).filter(([key]) => key !== 'compilation')),
    ) !== row.schemeHash
  ) {
    throw new ContentServiceError('不可变 Scheme 快照或 hash 不一致', 'INVALID_STATE')
  }
  return scheme.data
}

function legacyContentRules(scheme: ApprovedGenerationScheme, purpose: ApprovedSchemePurpose) {
  const rules = scheme.contentSpec.rules
  return {
    examplesPerSense: 2,
    anchorReadingCount: 1,
    anchorReading: {
      minWords: rules.readingLength.minWords,
      maxWords: rules.readingLength.maxWords,
      minParagraphs: 1,
      maxParagraphs: 20,
    },
    transferContextsPerSense: 1,
    questionBlueprint: rules.questionDistribution,
    contentLanguage: 'en' as const,
    translationLanguage: 'zh-CN' as const,
    difficulty: purpose.difficulty,
    scenes: purpose.scenes,
    analysis: {
      keyPoints: true,
      sense: rules.analysisDepth !== 'summary',
      usage: rules.analysisDepth === 'detailed',
    },
  }
}

function contentStage(stages: ReturnType<typeof renderContentGenerationExecution>['stages']) {
  const value = stages.find((candidate) => candidate.stage === 'content')
  if (!value) throw new ContentServiceError('Scheme 缺少完整内容生成 Stage', 'INVALID_STATE')
  return value
}

export async function buildApprovedGenerationInput(
  input: {
    executionId: string
    approvedScheme: ApprovedGenerationScheme
    selection: { snapshotId: string; selectionHash: string; wordIds: string[] }
    wordId: string
    purposeCode: string
    modelSelection: ExplicitContentModelSelection
    batch: {
      generationBatchId: string
      purposeGroupId: string
    }
    regenerationKey: string
    createdAt: string
  },
  actor: ContentActor,
  handle: DbHandle = db,
): Promise<GenerationInputV2> {
  const [row] = await handle
    .select({
      word: words,
      theme: contentThemes,
      group: generationBatchPurposes,
    })
    .from(words)
    .innerJoin(generationBatchPurposes, eq(generationBatchPurposes.id, input.batch.purposeGroupId))
    .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
    .where(eq(words.id, input.wordId))
    .limit(1)
  if (!row) throw new ContentServiceError('Selection 中的词条不存在', 'NOT_FOUND')
  // A confirmed batch is existing content: an archived theme does not stop it (ADR 0113).
  if (row.word.archivedAt) {
    throw new ContentServiceError('Selection 中包含当前不可执行的词条', 'INVALID_STATE')
  }
  const purpose = input.approvedScheme.contentSpec.purposes.find(
    (candidate) => candidate.code === input.purposeCode,
  )
  if (
    !purpose?.theme ||
    purpose.theme.themeId !== row.group.themeId ||
    purpose.theme.themeScopeRevisionId !== row.group.themeScopeRevisionId
  )
    throw new ContentServiceError('学习用途或主题不属于冻结 Approved Scheme', 'INVALID_STATE')
  const rendered = renderContentGenerationExecution({
    executionId: input.executionId,
    approvedScheme: input.approvedScheme,
    purposeCode: input.purposeCode,
    selection: input.selection,
    word: {
      wordId: row.word.id,
      lemma: row.word.lemma,
      normalizedLemma: row.word.normalizedLemma,
      selectedSenseHints: [],
      reviewedContexts: [],
    },
    modelSelection: input.modelSelection,
    createdAt: input.createdAt,
  })
  const stage = contentStage(rendered.stages)
  const artifact = input.approvedScheme.promptArtifacts.find(
    (candidate) => candidate.stage === 'content',
  )
  if (!artifact?.repairPromptTemplate || !artifact.repairPromptVersionId) {
    throw new ContentServiceError('Scheme 的完整内容生成 Prompt 不完整', 'INVALID_STATE')
  }
  const selectedRoute = {
    provider: rendered.modelSelection.provider,
    model: rendered.modelSelection.model,
    temperature: rendered.modelSelection.temperature,
    timeoutMs: rendered.modelSelection.timeoutMs,
    maxOutputTokens: rendered.modelSelection.maxOutputTokens,
    ...(rendered.modelSelection.thinking ? { thinking: rendered.modelSelection.thinking } : {}),
  }
  const executionPolicy = input.approvedScheme.executionPolicy
  const routingSnapshot = {
    routingPolicyVersionId: `explicit-model.${rendered.modelSelection.modelVersionId}`,
    content: selectedRoute,
    maxCalls: executionPolicy.maxCalls,
    maxTotalTokens: executionPolicy.maxTotalTokens,
    executionPolicy: {
      maxRepairAttemptsPerStage: executionPolicy.maxRepairAttemptsPerStage,
      maxJobAttempts: 3,
      retryBackoffBaseMs: 1_000,
      retryBackoffMaxMs: 30_000,
      maxConcurrentProviderCalls: 4,
      maxProviderTokens: 2_000_000_000,
      maxConcurrentSchemeCalls: Math.min(8, input.selection.wordIds.length),
      maxSchemeTokens: executionPolicy.maxTotalTokens * input.selection.wordIds.length,
    },
  }
  const snapshotWithoutHash = {
    schemaVersion: 'generation-input.v2' as const,
    word: {
      wordId: row.word.id,
      lemma: row.word.lemma,
      normalizedLemma: row.word.normalizedLemma,
      selectedSenseHints: [],
    },
    scheme: {
      approvedGenerationSchemeId: input.approvedScheme.id,
      schemeHash: input.approvedScheme.compilation.schemeHash,
      theme: {
        themeId: purpose.theme.themeId,
        themeScopeRevisionId: purpose.theme.themeScopeRevisionId,
        name: purpose.theme.name,
        scenes: purpose.theme.scenes,
      },
      goal: purpose.goal,
      contentStandard: {
        standardKey: 'short-training' as const,
        standardVersion: 'short-training.v2' as const,
      },
      workflowVersion: 'short-training-workflow.v2' as const,
      targetPurposes: [input.purposeCode],
      enabledOptionalModules: input.approvedScheme.contentSpec.enabledOptionalModules,
      contentRules: legacyContentRules(input.approvedScheme, purpose),
    },
    promptTemplates: {
      systemPolicy: stage.renderedSystem,
      task: stage.renderedUser,
      repair: artifact.repairPromptTemplate,
    },
    promptSnapshot: {
      systemPolicyVersion: rendered.policy.platformVersion,
      promptBundleVersionId: input.approvedScheme.id,
      content: {
        taskPromptVersionId: stage.taskPromptVersionId,
        repairPromptVersionId: artifact.repairPromptVersionId,
        renderedPromptHash: stableGenerationHash(stage.renderedUser),
        repairPromptTemplateHash: stableGenerationHash(artifact.repairPromptTemplate),
      },
    },
    routingSnapshot,
    execution: {
      snapshotHash: rendered.snapshotHash,
      selectionSnapshotId: rendered.selection.snapshotId,
      selectionHash: rendered.selection.selectionHash,
      selectionWordIds: rendered.selection.wordIds,
      providerVersionId: rendered.modelSelection.providerVersionId,
      modelVersionId: rendered.modelSelection.modelVersionId,
      providerProtocol: rendered.modelSelection.protocol,
      platformPolicyVersion: rendered.policy.platformVersion,
      platformPolicyHash: rendered.policy.platformHash,
      domainPolicyVersion: rendered.policy.domainVersion,
      domainPolicyHash: rendered.policy.domainHash,
    },
    batch: {
      generationBatchId: input.batch.generationBatchId,
      purposeGroupId: input.batch.purposeGroupId,
      selectionSnapshotId: input.selection.snapshotId,
    },
    approvedContexts: [],
    requestedBy: {
      adminUserId: actor.adminUserId,
      trigger: 'initial' as const,
      regenerationKey: input.regenerationKey,
    },
  }
  return generationInputV2Schema.parse({
    ...snapshotWithoutHash,
    createdAt: input.createdAt,
    inputHash: stableGenerationHash(snapshotWithoutHash),
  })
}
