import { z } from 'zod'
import {
  type FactConsumerKey,
  resolvedEntityReferenceSchema,
  wordbookReferenceSchema,
} from './agent-configuration-contracts'
import {
  type AgentResolvedConfiguration,
  agentConfigurationRef,
  agentResolvedConfigurationSchema,
} from './agent-configuration-resolver'
import {
  type ApprovedGenerationScheme,
  type ApprovedSchemePurpose,
  approvedGenerationSchemeSchema,
  approvedSchemeIdentifierSchema,
  approvedSchemeNonEmptyTextSchema,
  type approvedSchemePromptArtifactSchema,
  approvedSchemePurposeSchema,
  approvedSchemeQuestionDistributionSchema,
} from './approved-scheme-contracts'
import {
  type ConfirmedFactValues,
  evaluateClarificationStrategy,
  PURPOSE_FACTS_KEY,
} from './clarification-strategy-runtime'
import { normalizeLearningPurposeName } from './learning-purpose'
import { resolveLearningPurpose } from './learning-purpose-resolver'
import { sourceFreePromptArtifact } from './source-free-prompt'
import { stableGenerationHash } from './stable-hash'

export {
  type ApprovedGenerationScheme,
  type ApprovedSchemeProposalBody,
  approvedGenerationSchemeSchema,
  approvedSchemePromptArtifactSchema,
  approvedSchemeProposalBodySchema,
} from './approved-scheme-contracts'

export type ApprovedSchemeCompilerInput = {
  schemeId: string
  title: string
  conversationId: string
  proposalId: string
  approvalId: string
  approvedAt: string
  approvedByAdminUserId: string
  agentConfiguration: AgentResolvedConfiguration
  agentConfigurationHash: string
  recipeKey: string
  themes?: Record<string, NonNullable<ApprovedSchemePurpose['theme']>>
  confirmedFacts: ConfirmedFactValues
  contentStandardRef: string
  workflowRef: string
  promptArtifacts: z.infer<typeof approvedSchemePromptArtifactSchema>[]
  outputContract: ApprovedGenerationScheme['outputContract']
  validationPolicy: ApprovedGenerationScheme['validationPolicy']
  evaluationPolicy: ApprovedGenerationScheme['evaluationPolicy']
  executionPolicy: ApprovedGenerationScheme['executionPolicy']
}

type CompiledTargets = {
  explicitWords?: z.infer<typeof resolvedEntityReferenceSchema>[]
  requestedItemCount?: number
  selectionCriteria?: string
  wordListSource?: string
  goal?: string
  purposeNames?: string[]
  purposeGuidance?: string
  suggestedWordbookName?: string
  suggestedWordbookTitleEn?: string
  difficulty?: 'B1' | 'B2' | 'C1'
  questionsPerItem?: number
  questionDistribution?: z.infer<typeof approvedSchemeQuestionDistributionSchema>
  readingLength?: { minWords: number; maxWords: number }
  analysisDepth?: 'summary' | 'standard' | 'detailed'
  scenes?: string[]
  optionalModules?: string[]
  promptConstraints: string[]
}

function assignConsumer(targets: CompiledTargets, consumer: FactConsumerKey, value: unknown): void {
  switch (consumer) {
    case 'target.explicitWords':
      targets.explicitWords = z.array(resolvedEntityReferenceSchema).min(1).max(500).parse(value)
      return
    case 'target.requestedItemCount':
      targets.requestedItemCount = z.number().int().positive().max(500).parse(value)
      return
    case 'target.selectionCriteria':
      targets.selectionCriteria = approvedSchemeNonEmptyTextSchema.max(2_000).parse(value)
      return
    case 'target.wordListSource':
      targets.wordListSource = approvedSchemeNonEmptyTextSchema.max(1_000).parse(value)
      return
    case 'content.goal':
      targets.goal = approvedSchemeNonEmptyTextSchema.max(2_000).parse(value)
      return
    case 'content.learningPurposes':
      targets.purposeNames = z.array(approvedSchemeNonEmptyTextSchema.max(80)).parse(value)
      return
    case 'content.purposeGuidance':
      targets.purposeGuidance = approvedSchemeNonEmptyTextSchema.max(1_000).parse(value)
      return
    case 'wordbook.suggestedName':
      targets.suggestedWordbookName = approvedSchemeNonEmptyTextSchema.max(120).parse(value)
      return
    case 'wordbook.suggestedTitleEn':
      targets.suggestedWordbookTitleEn = approvedSchemeNonEmptyTextSchema.max(120).parse(value)
      return
    case 'wordbook.description':
      // Metadata is confirmed on the proposal card, never a content generation requirement.
      return
    case 'wordbook.existing':
      // The approval request names the wordbook to join; generated content does not depend on it.
      wordbookReferenceSchema.parse(value)
      return
    case 'content.theme':
      // Identity is resolved and frozen by the confirmation transaction.
      return
    case 'content.difficulty':
      targets.difficulty = z.enum(['B1', 'B2', 'C1']).parse(value)
      return
    case 'content.questionsPerItem':
      targets.questionsPerItem = z.number().int().positive().max(100).parse(value)
      return
    case 'content.questionDistribution':
      targets.questionDistribution = approvedSchemeQuestionDistributionSchema.parse(value)
      return
    case 'content.readingLength': {
      const range = z
        .strictObject({
          min: z.number().int().min(50).max(1_000),
          max: z.number().int().min(50).max(1_000),
        })
        .parse(value)
      targets.readingLength = { minWords: range.min, maxWords: range.max }
      return
    }
    case 'content.analysisDepth':
      targets.analysisDepth = z.enum(['summary', 'standard', 'detailed']).parse(value)
      return
    case 'content.scenes':
      targets.scenes = z
        .array(approvedSchemeNonEmptyTextSchema.max(120))
        .min(1)
        .max(20)
        .parse(value)
      return
    case 'content.optionalModules':
      targets.optionalModules = z.array(approvedSchemeIdentifierSchema).max(20).parse(value)
      return
    case 'prompt.genericConstraint':
      targets.promptConstraints.push(approvedSchemeNonEmptyTextSchema.max(2_000).parse(value))
  }
}

/**
 * A confirmed content context must never double as the learning purpose; otherwise a scene name
 * would silently create a wordbook and a separate content version line.
 */
export function purposeContextCollision(purposeName: string, scenes: readonly string[]) {
  const purpose = normalizeLearningPurposeName(purposeName)
  return scenes.find((scene) => normalizeLearningPurposeName(scene) === purpose) ?? null
}

function assignScopeTargets(
  definitions: ReadonlyArray<{ factId: string; consumers: readonly FactConsumerKey[] }>,
  facts: Readonly<Record<string, unknown>>,
): CompiledTargets {
  const scoped: CompiledTargets = { promptConstraints: [] }
  const assigned = new Set<FactConsumerKey>()
  for (const definition of definitions) {
    if (!Object.hasOwn(facts, definition.factId)) continue
    for (const consumer of definition.consumers) {
      if (consumer !== 'prompt.genericConstraint' && assigned.has(consumer)) {
        throw new Error(`多个 Fact 同时写入单值 Scheme consumer：${consumer}`)
      }
      assignConsumer(scoped, consumer, facts[definition.factId])
      assigned.add(consumer)
    }
  }
  return scoped
}

function compiledPurpose(name: string, targets: CompiledTargets): ApprovedSchemePurpose {
  const resolved = resolveLearningPurpose(name)
  return approvedSchemePurposeSchema.parse({
    code: resolved.code,
    name: resolved.name,
    guidance: targets.purposeGuidance,
    goal: targets.goal,
    difficulty: targets.difficulty,
    scenes: targets.scenes,
    targetScope: targets.explicitWords
      ? {
          mode: 'explicit_words',
          words: targets.explicitWords,
          requestedItemCount: targets.explicitWords.length,
          ...(targets.wordListSource ? { listSource: targets.wordListSource } : {}),
        }
      : {
          mode: 'select_by_criteria',
          requestedItemCount: targets.requestedItemCount,
          selectionCriteria: targets.selectionCriteria,
        },
  })
}

function sharedRules(targets: CompiledTargets) {
  return z
    .strictObject({
      questionsPerItem: z.number().int().positive().max(100),
      questionDistribution: approvedSchemeQuestionDistributionSchema,
      readingLength: z.strictObject({
        minWords: z.number().int().min(50).max(1_000),
        maxWords: z.number().int().min(50).max(1_000),
      }),
      analysisDepth: z.enum(['summary', 'standard', 'detailed']),
    })
    .parse({
      questionsPerItem: targets.questionsPerItem,
      questionDistribution: targets.questionDistribution,
      readingLength: targets.readingLength,
      analysisDepth: targets.analysisDepth,
    })
}

/** No purpose may share a name with any confirmed content context of the scheme. */
export function assertPurposesAreNotContexts(purposes: readonly ApprovedSchemePurpose[]) {
  const scenes = purposes.flatMap((purpose) => purpose.scenes)
  for (const purpose of purposes) {
    const collision = purposeContextCollision(purpose.name, scenes)
    if (collision) {
      throw new Error(`学习用途“${purpose.name}”不能同时作为内容场景“${collision}”`)
    }
  }
}

export function compileApprovedGenerationScheme(
  rawInput: ApprovedSchemeCompilerInput,
): ApprovedGenerationScheme {
  const configuration = agentResolvedConfigurationSchema.parse(rawInput.agentConfiguration)
  if (stableGenerationHash(configuration) !== rawInput.agentConfigurationHash) {
    throw new Error('Scheme Compiler 使用的助手配置与 Conversation 冻结 hash 不一致')
  }
  const recipe = configuration.recipes.find(
    (candidate) => candidate.recipeKey === rawInput.recipeKey,
  )
  if (!recipe) throw new Error(`Conversation 冻结的配置没有开放内容类型：${rawInput.recipeKey}`)
  const strategy = recipe.strategy
  const agentConfiguration = agentConfigurationRef(configuration, rawInput.agentConfigurationHash)
  const evaluation = evaluateClarificationStrategy(strategy, rawInput.confirmedFacts)
  if (!evaluation.complete) {
    throw new Error(
      `Scheme Facts 不完整：${[
        ...evaluation.missingFactIds,
        ...evaluation.issues.map((issue) => issue.message),
      ].join('；')}`,
    )
  }

  const schemeDefinitions = strategy.factDefinitions.filter((fact) => fact.scope === 'scheme')
  const purposeDefinitions = strategy.factDefinitions.filter((fact) => fact.scope === 'purpose')
  const targets = assignScopeTargets(schemeDefinitions, evaluation.normalizedFacts)
  const purposeFacts = (evaluation.normalizedFacts[PURPOSE_FACTS_KEY] ?? {}) as Record<
    string,
    Record<string, unknown>
  >
  const purposes = evaluation.purposes.map((purpose) =>
    compiledPurpose(
      purpose.name,
      assignScopeTargets(purposeDefinitions, purposeFacts[purpose.scopeKey] ?? {}),
    ),
  )
  for (const purpose of purposes) {
    const theme = rawInput.themes?.[purpose.code]
    if (theme) purpose.theme = theme
  }
  assertPurposesAreNotContexts(purposes)
  const rules = sharedRules(targets)
  const factsHash = stableGenerationHash(evaluation.normalizedFacts)
  const compilerInputHash = stableGenerationHash({
    agentConfiguration,
    recipeKey: recipe.recipeKey,
    strategy,
    confirmedFacts: evaluation.normalizedFacts,
    ...(rawInput.themes ? { themes: rawInput.themes } : {}),
    contentStandardRef: rawInput.contentStandardRef,
    workflowRef: rawInput.workflowRef,
    promptArtifacts: rawInput.promptArtifacts,
    outputContract: rawInput.outputContract,
    validationPolicy: rawInput.validationPolicy,
    evaluationPolicy: rawInput.evaluationPolicy,
    executionPolicy: rawInput.executionPolicy,
  })
  const withoutHash = {
    schemaVersion: 'approved-generation-scheme.v2' as const,
    id: rawInput.schemeId,
    intentKey: 'content.generate' as const,
    title: rawInput.title,
    provenance: {
      agentConfiguration,
      conversationId: rawInput.conversationId,
      proposalId: rawInput.proposalId,
      approvalId: rawInput.approvalId,
    },
    confirmedFactsSnapshot: {
      strategySchemaVersion: strategy.schemaVersion,
      values: evaluation.normalizedFacts,
      factsHash,
    },
    contentSpec: {
      contentStandardRef: rawInput.contentStandardRef,
      workflowRef: rawInput.workflowRef,
      purposes,
      enabledOptionalModules: targets.optionalModules ?? [],
      rules,
      compiledPromptConstraints: targets.promptConstraints,
    },
    // Proposals or Objectives frozen before ADR 0113 may still carry the sourced template; a
    // newly approved scheme never stores it.
    promptArtifacts: rawInput.promptArtifacts.map(sourceFreePromptArtifact),
    outputContract: rawInput.outputContract,
    validationPolicy: rawInput.validationPolicy,
    evaluationPolicy: rawInput.evaluationPolicy,
    executionPolicy: rawInput.executionPolicy,
    approvedAt: rawInput.approvedAt,
    approvedByAdminUserId: rawInput.approvedByAdminUserId,
  }
  return approvedGenerationSchemeSchema.parse({
    ...withoutHash,
    compilation: {
      compilerVersion: 'approved-scheme-compiler.v1',
      compilerInputHash,
      schemeHash: stableGenerationHash(withoutHash),
    },
  })
}
