import { z } from 'zod'
import { ORIGINAL_CONTENT_SOURCE_NAME } from '@/modules/content/source-policy'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'
import { resolvedEntityReferenceSchema } from './agent-configuration-contracts'
import { agentConfigurationRefSchema } from './agent-configuration-snapshot'
import { learningPurposeCodeSchema, learningPurposeNameSchema } from './learning-purpose'
import { recipeTtsCapabilitySchema } from './tts-capabilities'

export const approvedSchemeIdentifierSchema = z.string().trim().min(1).max(120)
export const approvedSchemeNonEmptyTextSchema = z.string().trim().min(1)
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

export const approvedSchemePromptArtifactSchema = z.strictObject({
  stage: approvedSchemeIdentifierSchema,
  taskPromptVersionId: approvedSchemeIdentifierSchema,
  taskPromptTemplate: approvedSchemeNonEmptyTextSchema.max(40_000),
  taskPromptHash: sha256Schema,
  repairPromptVersionId: approvedSchemeIdentifierSchema.optional(),
  repairPromptTemplate: approvedSchemeNonEmptyTextSchema.max(40_000).optional(),
  repairPromptHash: sha256Schema.optional(),
})

export const approvedSchemeQuestionDistributionSchema = z.strictObject({
  readingSingleChoice: z.number().int().min(0).max(100),
  vocabularySingleChoice: z.number().int().min(0).max(100),
  readingTrueFalse: z.number().int().min(0).max(100),
  vocabularyTrueFalse: z.number().int().min(0).max(100),
})

const approvedSchemeTargetScopeSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('explicit_words'),
    words: z.array(resolvedEntityReferenceSchema).min(1).max(500),
    requestedItemCount: z.number().int().positive().max(500),
    /** Operator-stated origin of a ready-made third-party list; absent for internal selection. */
    listSource: approvedSchemeNonEmptyTextSchema.max(1_000).optional(),
  }),
  z.strictObject({
    mode: z.literal('select_by_criteria'),
    requestedItemCount: z.number().int().positive().max(500),
    selectionCriteria: approvedSchemeNonEmptyTextSchema.max(2_000),
  }),
])

export const frozenThemeOwnershipSchema = z.strictObject({
  themeId: z.uuid(),
  themeScopeRevisionId: z.uuid(),
  name: approvedSchemeNonEmptyTextSchema.max(80),
  sourceId: z.uuid(),
  sourceName: approvedSchemeNonEmptyTextSchema.max(200),
  scenes: z.array(approvedSchemeNonEmptyTextSchema.max(200)).min(1).max(40),
})
export const frozenThemeOwnershipV2Schema = frozenThemeOwnershipSchema.omit({
  sourceId: true,
  sourceName: true,
})
export const proposedThemeV2Schema = z.discriminatedUnion('mode', [
  frozenThemeOwnershipV2Schema.extend({ mode: z.literal('existing') }),
  z.strictObject({
    mode: z.literal('new'),
    name: approvedSchemeNonEmptyTextSchema.max(80),
    scenes: z.array(approvedSchemeNonEmptyTextSchema.max(200)).min(1).max(40),
  }),
])
export const proposedThemeSchema = z.discriminatedUnion('mode', [
  frozenThemeOwnershipSchema.extend({ mode: z.literal('existing') }),
  z.strictObject({
    mode: z.literal('new'),
    name: approvedSchemeNonEmptyTextSchema.max(80),
    // Preserve parsing of historical proposals; new proposals use the shared source name.
    sourceName: z.enum([ORIGINAL_CONTENT_SOURCE_NAME, '原创内容']),
    scenes: z.array(approvedSchemeNonEmptyTextSchema.max(200)).min(1).max(40),
  }),
])

/** Everything frozen for one purpose: its identity, requirements and exact word scope. */
export const approvedSchemePurposeV1Schema = z.strictObject({
  code: learningPurposeCodeSchema,
  name: learningPurposeNameSchema,
  theme: frozenThemeOwnershipSchema.optional(),
  guidance: approvedSchemeNonEmptyTextSchema.max(1_000),
  goal: approvedSchemeNonEmptyTextSchema.max(2_000),
  difficulty: z.enum(['B1', 'B2', 'C1']),
  scenes: z.array(approvedSchemeNonEmptyTextSchema.max(120)).min(1).max(20),
  targetScope: approvedSchemeTargetScopeSchema,
})

export const approvedSchemePurposeSchema = approvedSchemePurposeV1Schema.extend({
  theme: frozenThemeOwnershipV2Schema.optional(),
})
export type ApprovedSchemePurpose = z.infer<typeof approvedSchemePurposeSchema>

const approvedSchemeBaseShape = {
  schemaVersion: z.literal('approved-generation-scheme.v1'),
  id: z.uuid(),
  intentKey: z.literal('content.generate'),
  title: approvedSchemeNonEmptyTextSchema.max(160),
  provenance: z.strictObject({
    agentConfiguration: agentConfigurationRefSchema,
    conversationId: z.uuid(),
    proposalId: z.uuid(),
    approvalId: z.uuid(),
  }),
  confirmedFactsSnapshot: z.strictObject({
    strategySchemaVersion: z.literal('agent-clarification-strategy.v1'),
    values: z.record(z.string(), z.unknown()),
    factsHash: sha256Schema,
  }),
  contentSpec: z.strictObject({
    contentStandardRef: approvedSchemeIdentifierSchema,
    workflowRef: approvedSchemeIdentifierSchema,
    purposes: z
      .array(approvedSchemePurposeV1Schema)
      .min(1)
      .max(8)
      .refine(
        (purposes) => new Set(purposes.map((purpose) => purpose.code)).size === purposes.length,
        {
          message: '学习用途不能重复',
        },
      ),
    enabledOptionalModules: z.array(approvedSchemeIdentifierSchema).max(20),
    tts: recipeTtsCapabilitySchema.nullable().optional(),
    /** Rules shared by every purpose; purpose-specific rules live on each purpose. */
    rules: z.strictObject({
      questionsPerItem: z.number().int().positive().max(100),
      questionDistribution: approvedSchemeQuestionDistributionSchema,
      readingLength: z.strictObject({
        minWords: z.number().int().min(50).max(1_000),
        maxWords: z.number().int().min(50).max(1_000),
      }),
      analysisDepth: z.enum(['summary', 'standard', 'detailed']),
    }),
    compiledPromptConstraints: z.array(approvedSchemeNonEmptyTextSchema.max(2_000)).max(30),
  }),
  promptArtifacts: z.array(approvedSchemePromptArtifactSchema).min(1).max(20),
  outputContract: z.strictObject({
    schemaVersion: approvedSchemeIdentifierSchema,
    moduleVersions: z.array(approvedSchemeIdentifierSchema).min(1).max(30),
  }),
  validationPolicy: z.strictObject({
    rulesVersion: approvedSchemeIdentifierSchema,
    requiredChecks: z.array(approvedSchemeIdentifierSchema).min(1).max(100),
  }),
  evaluationPolicy: z.strictObject({
    suiteVersion: approvedSchemeIdentifierSchema,
    minimumPassRate: z.number().min(0).max(1),
  }),
  executionPolicy: z.strictObject({
    maxRepairAttemptsPerStage: z.number().int().min(0).max(3),
    maxCalls: z.number().int().positive().max(100),
    maxTotalTokens: z.number().int().positive(),
  }),
  compilation: z.strictObject({
    compilerVersion: z.literal('approved-scheme-compiler.v1'),
    compilerInputHash: sha256Schema,
    schemeHash: sha256Schema,
  }),
  approvedAt: z.iso.datetime({ offset: true }),
  approvedByAdminUserId: approvedSchemeNonEmptyTextSchema.max(160),
}

export const approvedGenerationSchemeV1Schema = z.strictObject(approvedSchemeBaseShape)
export const approvedGenerationSchemeV2Schema = approvedGenerationSchemeV1Schema.extend({
  schemaVersion: z.literal('approved-generation-scheme.v2'),
  contentSpec: approvedSchemeBaseShape.contentSpec.extend({
    purposes: z
      .array(approvedSchemePurposeSchema)
      .min(1)
      .max(8)
      .refine(
        (purposes) => new Set(purposes.map((purpose) => purpose.code)).size === purposes.length,
        { message: '学习用途不能重复' },
      ),
  }),
})
export const approvedGenerationSchemeSchema = z
  .discriminatedUnion('schemaVersion', [
    approvedGenerationSchemeV1Schema,
    approvedGenerationSchemeV2Schema,
  ])
  .superRefine((scheme, context) => {
    const promptStages = scheme.promptArtifacts.map((artifact) => artifact.stage)
    if (
      promptStages.length !== 1 ||
      !promptStages.includes('content') ||
      new Set(promptStages).size !== promptStages.length
    ) {
      context.addIssue({
        code: 'custom',
        path: ['promptArtifacts'],
        message: 'vocabulary-training.v1 必须且只能冻结一个完整内容生成 Prompt',
      })
    }
    for (const [index, purpose] of scheme.contentSpec.purposes.entries()) {
      if (purpose.targetScope.mode !== 'explicit_words') continue
      const uniqueWordIds = new Set(purpose.targetScope.words.map((word) => word.entityId))
      if (
        uniqueWordIds.size !== purpose.targetScope.words.length ||
        purpose.targetScope.requestedItemCount !== purpose.targetScope.words.length
      ) {
        context.addIssue({
          code: 'custom',
          path: ['contentSpec', 'purposes', index, 'targetScope'],
          message: '指定词条必须去重，数量必须由词条列表派生',
        })
      }
    }
    const rules = scheme.contentSpec.rules
    const distributedQuestions = Object.values(rules.questionDistribution).reduce(
      (sum, count) => sum + count,
      0,
    )
    if (distributedQuestions !== rules.questionsPerItem) {
      context.addIssue({
        code: 'custom',
        path: ['contentSpec', 'rules', 'questionDistribution'],
        message: '题型分配总数必须等于每词题目数',
      })
    }
    if (rules.readingLength.minWords > rules.readingLength.maxWords) {
      context.addIssue({
        code: 'custom',
        path: ['contentSpec', 'rules', 'readingLength'],
        message: '阅读最小词数不能大于最大词数',
      })
    }
  })

export type ApprovedGenerationScheme = z.infer<typeof approvedGenerationSchemeSchema>

export const approvedSchemeProposalBodyV1Schema = z.strictObject({
  schemaVersion: z.literal('approved-scheme-proposal.v1'),
  title: approvedSchemeNonEmptyTextSchema.max(160),
  confirmedFacts: z.record(z.string(), z.unknown()),
  /** One plan per confirmed purpose, in the order of the confirmed purpose list. */
  purposePlans: z
    .array(
      z.strictObject({
        purposeCode: approvedSchemeIdentifierSchema,
        purposeName: approvedSchemeNonEmptyTextSchema.max(80),
        /** Purpose was not registered when proposed; approval must confirm creation. */
        purposeIsNew: z.boolean(),
        theme: proposedThemeSchema.optional(),
        suggestedName: approvedSchemeNonEmptyTextSchema.max(120),
        suggestedTitleEn: approvedSchemeNonEmptyTextSchema.max(120),
        suggestedDescription: wordbookDescriptionSchema.optional(),
        /** Selected words whose latest revision in this exact purpose/theme is approved. */
        reusableWordIds: z.array(z.uuid()).max(500),
        /** The unique book in the exact purpose/theme already holding these words. */
        existingWordbook: z
          .strictObject({
            wordbookId: z.uuid(),
            name: approvedSchemeNonEmptyTextSchema.max(120),
            /** Selected words that are not members yet and would be added. */
            addedWordCount: z.number().int().min(0).max(500),
          })
          .optional(),
        /** Lemmas registered on approval and archived words that would block it, when proposed. */
        wordRegistration: z.strictObject({
          newLemmas: z.array(approvedSchemeNonEmptyTextSchema.max(120)).max(500),
          archivedLemmas: z.array(approvedSchemeNonEmptyTextSchema.max(120)).max(500),
          provenance: z.enum(['agent_recommendation', 'operator_list', 'third_party_list']),
          /** Historical proposal reader only. New confirmations use theme ownership (ADR 0091). */
          defaultSource: z
            .strictObject({ sourceId: z.uuid(), name: approvedSchemeNonEmptyTextSchema.max(200) })
            .optional(),
        }),
      }),
    )
    .min(1)
    .max(8),
  contentStandardRef: z.literal('short-training.v2'),
  workflowRef: z.literal('short-training-workflow.v2'),
  promptArtifacts: z.array(approvedSchemePromptArtifactSchema).min(1).max(20),
  outputContract: approvedSchemeBaseShape.outputContract,
  validationPolicy: approvedSchemeBaseShape.validationPolicy,
  evaluationPolicy: approvedSchemeBaseShape.evaluationPolicy,
  executionPolicy: approvedSchemeBaseShape.executionPolicy,
})

const proposalPlanV1Schema = approvedSchemeProposalBodyV1Schema.shape.purposePlans.element
export const approvedSchemeProposalBodyV2Schema = approvedSchemeProposalBodyV1Schema.extend({
  schemaVersion: z.literal('approved-scheme-proposal.v2'),
  purposePlans: z
    .array(
      proposalPlanV1Schema.extend({
        theme: proposedThemeV2Schema.optional(),
        wordRegistration: proposalPlanV1Schema.shape.wordRegistration.omit({ defaultSource: true }),
      }),
    )
    .min(1)
    .max(8),
})
export const approvedSchemeProposalBodySchema = z.discriminatedUnion('schemaVersion', [
  approvedSchemeProposalBodyV1Schema,
  approvedSchemeProposalBodyV2Schema,
])
export type ApprovedSchemeProposalBody = z.infer<typeof approvedSchemeProposalBodySchema>
