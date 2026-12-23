import { z } from 'zod'
import { learningPurposeCodeSchema } from '@/modules/content/generation/learning-purpose'
import { recipeTtsCapabilitySchema } from '@/modules/content/generation/tts-capabilities'
import {
  frozenThemeOwnershipSchema,
  frozenThemeOwnershipV2Schema,
} from './approved-scheme-contracts'
import { thinkingOverrides } from './thinking-modes'

const nonEmptyText = z.string().trim().min(1)
const versionId = z.string().trim().min(1).max(120)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/i)

const selectedSenseHintSchema = z.strictObject({
  partOfSpeech: z
    .enum([
      'noun',
      'verb',
      'adjective',
      'adverb',
      'preposition',
      'conjunction',
      'pronoun',
      'interjection',
      'other',
    ])
    .optional(),
  definitionZh: nonEmptyText.optional(),
  definitionEn: nonEmptyText.optional(),
  usageNote: nonEmptyText.optional(),
})

const stagePromptSnapshotSchema = z
  .strictObject({
    taskPromptVersionId: versionId,
    repairPromptVersionId: versionId.optional(),
    renderedPromptHash: sha256,
    repairPromptTemplateHash: sha256.optional(),
  })
  .superRefine((snapshot, context) => {
    if (Boolean(snapshot.repairPromptVersionId) === Boolean(snapshot.repairPromptTemplateHash)) {
      return
    }
    context.addIssue({
      code: 'custom',
      path: ['repairPromptTemplateHash'],
      message: '方案使用的内部生成规则不完整，请创建新草稿',
    })
  })

const stageRoutingSnapshotSchema = z.strictObject({
  provider: versionId,
  model: versionId,
  temperature: z.number().min(0).max(2),
  timeoutMs: z.number().int().positive().max(300_000),
  maxOutputTokens: z.number().int().positive(),
  thinking: z.enum(thinkingOverrides).optional(),
})

const generationWordSchema = z.strictObject({
  wordId: z.uuid(),
  lemma: nonEmptyText,
  normalizedLemma: nonEmptyText,
  selectedSenseHints: z.array(selectedSenseHintSchema).max(20),
})

const generationSourceSchema = z.strictObject({
  sourceId: z.uuid(),
  kind: z.enum(['manual', 'licensed', 'public_domain']),
  name: nonEmptyText,
  licenseNote: nonEmptyText,
  referenceUrl: z.url().optional(),
  usageBasis: nonEmptyText,
})

const generationSchemeContentRulesShape = {
  examplesPerSense: z.number().int().positive().max(10),
  anchorReading: z.strictObject({
    minWords: z.number().int().min(50).max(1_000),
    maxWords: z.number().int().min(50).max(1_000),
    minParagraphs: z.number().int().min(1).max(20),
    maxParagraphs: z.number().int().min(1).max(20),
  }),
  questionBlueprint: z.strictObject({
    readingSingleChoice: z.number().int().min(0).max(50),
    vocabularySingleChoice: z.number().int().min(0).max(50),
    readingTrueFalse: z.number().int().min(0).max(50),
    vocabularyTrueFalse: z.number().int().min(0).max(50),
  }),
  contentLanguage: z.literal('en'),
  translationLanguage: z.literal('zh-CN'),
  difficulty: z.enum(['B1', 'B2', 'C1']),
}

function validateGenerationSchemeContentRuleBounds(
  value: {
    anchorReading: {
      minWords: number
      maxWords: number
      minParagraphs: number
      maxParagraphs: number
    }
    questionBlueprint: {
      readingSingleChoice: number
      vocabularySingleChoice: number
      readingTrueFalse: number
      vocabularyTrueFalse: number
    }
  },
  context: z.RefinementCtx,
) {
  if (value.anchorReading.minWords > value.anchorReading.maxWords) {
    context.addIssue({
      code: 'custom',
      path: ['anchorReading', 'maxWords'],
      message: '主阅读最大词数不能小于最小词数',
    })
  }
  if (value.anchorReading.minParagraphs > value.anchorReading.maxParagraphs) {
    context.addIssue({
      code: 'custom',
      path: ['anchorReading', 'maxParagraphs'],
      message: '主阅读最大段落数不能小于最小段落数',
    })
  }
  const questionCount = Object.values(value.questionBlueprint).reduce(
    (total, count) => total + count,
    0,
  )
  if (questionCount === 0) {
    context.addIssue({
      code: 'custom',
      path: ['questionBlueprint'],
      message: '至少需要配置一道题',
    })
  }
  if (questionCount > 100) {
    context.addIssue({
      code: 'custom',
      path: ['questionBlueprint'],
      message: '题目总数不能超过 100',
    })
  }
}

export const generationPromptSnapshotSchema = z.strictObject({
  systemPolicyVersion: versionId,
  promptBundleVersionId: versionId,
  content: stagePromptSnapshotSchema,
})

const routingSnapshotBaseShape = {
  routingPolicyVersionId: versionId,
  content: stageRoutingSnapshotSchema,
  maxCalls: z.number().int().positive(),
  maxTotalTokens: z.number().int().positive(),
}

const executionPolicyBaseShape = {
  maxRepairAttemptsPerStage: z.number().int().min(0).max(1),
  maxJobAttempts: z.number().int().positive().max(10),
  retryBackoffBaseMs: z.number().int().positive(),
  retryBackoffMaxMs: z.number().int().positive(),
  maxConcurrentProviderCalls: z.number().int().positive(),
  maxProviderTokens: z.number().int().positive(),
}

export const generationRoutingSnapshotSchema = z.strictObject({
  ...routingSnapshotBaseShape,
  executionPolicy: z.strictObject({
    ...executionPolicyBaseShape,
    maxConcurrentSchemeCalls: z.number().int().positive(),
    maxSchemeTokens: z.number().int().positive(),
  }),
})

const generationContentRulesSchema = z
  .strictObject({
    ...generationSchemeContentRulesShape,
    anchorReadingCount: z.number().int().positive().max(10),
    transferContextsPerSense: z.number().int().min(0).max(10),
    scenes: z.array(nonEmptyText).min(1).max(20),
    analysis: z.strictObject({
      keyPoints: z.boolean(),
      sense: z.boolean(),
      usage: z.boolean(),
    }),
  })
  .superRefine(validateGenerationSchemeContentRuleBounds)

const approvedContextsSchema = z.array(
  z.strictObject({
    contextId: versionId,
    type: versionId,
    body: nonEmptyText,
    licenseBasis: nonEmptyText,
    contentHash: sha256,
  }),
)

const requestedBySchema = z.strictObject({
  adminUserId: versionId,
  trigger: z.enum(['initial', 'regenerate']),
  regenerationKey: versionId,
})

const generationBatchInputSchema = z.strictObject({
  generationBatchId: z.uuid(),
  purposeGroupId: z.uuid(),
  selectionSnapshotId: z.uuid(),
})

const generationRetryInputSchema = z.strictObject({
  sourceRunId: z.uuid(),
  sourceInputHash: sha256,
})

export const generationInputV1Schema = z.strictObject({
  schemaVersion: z.literal('generation-input.v1'),
  word: generationWordSchema,
  source: generationSourceSchema,
  scheme: z.strictObject({
    approvedGenerationSchemeId: z.uuid(),
    schemeHash: sha256,
    /** Legacy snapshots can be read; new execution requires an exact frozen owner. */
    theme: frozenThemeOwnershipSchema.optional(),
    goal: nonEmptyText,
    contentStandard: z.strictObject({
      standardKey: z.literal('short-training'),
      standardVersion: z.literal('short-training.v2'),
    }),
    workflowVersion: z.literal('short-training-workflow.v2'),
    targetPurposes: z.array(learningPurposeCodeSchema).length(1),
    enabledOptionalModules: z.array(z.enum(['morphology.v1', 'memory-strategy.v1'])).max(2),
    tts: recipeTtsCapabilitySchema.nullable().optional(),
    contentRules: generationContentRulesSchema,
  }),
  promptTemplates: z.strictObject({
    systemPolicy: nonEmptyText.max(120_000),
    task: nonEmptyText.max(120_000),
    repair: nonEmptyText.max(120_000),
  }),
  promptSnapshot: generationPromptSnapshotSchema,
  routingSnapshot: generationRoutingSnapshotSchema,
  execution: z.strictObject({
    snapshotHash: sha256,
    selectionSnapshotId: z.uuid(),
    selectionHash: sha256,
    selectionWordIds: z.array(z.uuid()).min(1).max(500),
    providerVersionId: z.uuid(),
    modelVersionId: z.uuid(),
    providerProtocol: z.enum([
      'openai-compatible',
      'openai-responses',
      'anthropic',
      'cli-bridge',
      'mock',
    ]),
    platformPolicyVersion: versionId,
    platformPolicyHash: sha256,
    domainPolicyVersion: versionId,
    domainPolicyHash: sha256,
  }),
  batch: generationBatchInputSchema,
  retryOf: generationRetryInputSchema.optional(),
  operatorNote: z.strictObject({ text: nonEmptyText.max(500), hash: sha256 }).optional(),
  approvedContexts: approvedContextsSchema,
  requestedBy: requestedBySchema,
  createdAt: z.iso.datetime(),
  inputHash: sha256,
})

export const generationInputV2Schema = generationInputV1Schema.omit({ source: true }).extend({
  schemaVersion: z.literal('generation-input.v2'),
  scheme: generationInputV1Schema.shape.scheme.extend({ theme: frozenThemeOwnershipV2Schema }),
})
export const generationInputSchema = z.discriminatedUnion('schemaVersion', [
  generationInputV1Schema,
  generationInputV2Schema,
])
export function upgradeGenerationInputToV2(input: GenerationInputV1): GenerationInputV2 {
  const { source: _source, ...rest } = input
  const theme = input.scheme.theme
  if (!theme) throw new Error('历史任务缺少冻结主题，不能转换为 generation-input.v2')
  const { sourceId: _sourceId, sourceName: _sourceName, ...ownership } = theme
  return {
    ...rest,
    schemaVersion: 'generation-input.v2',
    scheme: { ...rest.scheme, theme: ownership },
  }
}

export const lexicalOutputSchema = z.strictObject({
  schemaVersion: z.literal('lexical-output.v1'),
  pronunciationText: z.strictObject({
    ipa: nonEmptyText,
    us: nonEmptyText,
    uk: nonEmptyText,
  }),
  senses: z
    .array(
      z.strictObject({
        senseKey: versionId,
        position: z.number().int().positive(),
        partOfSpeech: z.enum([
          'noun',
          'verb',
          'adjective',
          'adverb',
          'preposition',
          'conjunction',
          'pronoun',
          'interjection',
          'other',
        ]),
        definitionZh: nonEmptyText,
        definitionEn: nonEmptyText,
        usageNote: nonEmptyText,
        examples: z
          .array(
            z.strictObject({
              position: z.number().int().positive(),
              sentence: nonEmptyText,
              translationZh: nonEmptyText,
              targetText: nonEmptyText,
            }),
          )
          .length(2),
      }),
    )
    .min(1),
  relatedWords: z.array(
    z.strictObject({
      term: nonEmptyText,
      relation: z.enum(['synonym', 'antonym', 'derivative', 'collocation']),
      note: nonEmptyText,
    }),
  ),
})

const questionContextSchema = z.strictObject({
  contextKey: versionId,
  text: nonEmptyText,
  translationZh: nonEmptyText,
  targetText: nonEmptyText,
})

/**
 * Splits a reading translation into one part per English paragraph. Blank lines are the
 * contract; single line breaks are accepted when they give exactly one part per paragraph.
 * Returns null when the translation cannot be matched to the paragraphs.
 */
export function splitReadingTranslation(
  translationZh: string,
  paragraphCount: number,
): string[] | null {
  for (const separator of [/\n\s*\n/u, /\n/u]) {
    const parts = translationZh
      .split(separator)
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length === paragraphCount) return parts
  }
  return null
}

/**
 * Fixed shape of a question context by focus: a vocabulary question reads one or two
 * sentences, a reading question a short paragraph. Not an operator-confirmed Fact.
 */
export const questionContextLengthRules = {
  vocabulary_in_context: { minWords: 15, maxWords: 50 },
  reading_comprehension: { minWords: 40, maxWords: 100 },
} as const

const questionBase = {
  questionKey: versionId,
  position: z.number().int().positive(),
  focus: z.enum(['reading_comprehension', 'vocabulary_in_context']),
  context: questionContextSchema,
  prompt: nonEmptyText,
  explanationZh: nonEmptyText,
  evidence: z.strictObject({
    quote: nonEmptyText,
    explanationZh: nonEmptyText,
  }),
  senseKey: versionId.optional(),
  learningSupport: z
    .strictObject({
      definitionZh: nonEmptyText,
      example: z.strictObject({
        sentence: nonEmptyText,
        translationZh: nonEmptyText,
      }),
      additionalMeanings: z.array(
        z.strictObject({ senseKey: versionId, definitionZh: nonEmptyText }),
      ),
      confusionNoteZh: nonEmptyText,
    })
    .optional(),
}

const singleChoiceQuestionSchema = z.strictObject({
  ...questionBase,
  format: z.literal('single_choice'),
  answer: versionId,
  explanationAnswerKey: versionId,
  options: z
    .array(
      z.strictObject({
        key: versionId,
        text: nonEmptyText,
        translationZh: nonEmptyText,
      }),
    )
    .length(4),
})

const trueFalseQuestionSchema = z.strictObject({
  ...questionBase,
  format: z.literal('true_false'),
  answer: z.boolean(),
  explanationAnswer: z.boolean(),
})

export const generatedQuestionSchema = z.discriminatedUnion('format', [
  singleChoiceQuestionSchema,
  trueFalseQuestionSchema,
])

export const exerciseOutputSchema = z.strictObject({
  schemaVersion: z.literal('exercise-output.v1'),
  anchorReading: z.strictObject({
    contextId: versionId,
    title: nonEmptyText,
    paragraphs: z.array(nonEmptyText).min(1),
    translationZh: nonEmptyText,
    wordCount: z.number().int().positive(),
    targetOccurrences: z
      .array(
        z.strictObject({
          paragraph: z.number().int().positive(),
          text: nonEmptyText,
        }),
      )
      .min(1),
    originalityStatement: nonEmptyText,
  }),
  questions: z.array(generatedQuestionSchema).min(1),
  originalityStatement: nonEmptyText,
})

const generatedSingleChoiceQuestionSchema = singleChoiceQuestionSchema.extend({
  promptZh: nonEmptyText,
  optionAnalyses: z
    .array(
      z.strictObject({
        optionKey: versionId,
        role: z.enum(['correct', 'strongest-distractor', 'excluded']),
        analysisZh: nonEmptyText,
      }),
    )
    .length(4),
  distractorComparison: z.strictObject({
    correctOptionKey: versionId,
    distractorOptionKey: versionId,
    overviewZh: nonEmptyText,
    correctPointZh: nonEmptyText,
    distractorPointZh: nonEmptyText,
    conclusionZh: nonEmptyText,
  }),
})

const generatedTrueFalseQuestionSchema = trueFalseQuestionSchema.extend({
  promptZh: nonEmptyText,
})

export const generatedContentQuestionSchema = z.discriminatedUnion('format', [
  generatedSingleChoiceQuestionSchema,
  generatedTrueFalseQuestionSchema,
])

export const generatedExerciseOutputSchema = exerciseOutputSchema.extend({
  anchorReading: exerciseOutputSchema.shape.anchorReading.extend({ titleZh: nonEmptyText }),
  questions: z.array(generatedContentQuestionSchema).min(1),
})

export const generatedContentOutputSchema = z.strictObject({
  schemaVersion: z.literal('generated-content.v1'),
  lexical: lexicalOutputSchema,
  exercise: generatedExerciseOutputSchema,
})

export function projectGeneratedExerciseOutput(value: GeneratedExerciseOutput): ExerciseOutput {
  const { titleZh: _titleZh, ...legacyAnchorReading } = value.anchorReading
  return exerciseOutputSchema.parse({
    ...value,
    anchorReading: legacyAnchorReading,
    questions: value.questions.map((question) => {
      if (question.format === 'true_false') {
        const { promptZh: _promptZh, ...legacy } = question
        return legacy
      }
      const {
        promptZh: _promptZh,
        optionAnalyses: _optionAnalyses,
        distractorComparison: _distractorComparison,
        ...legacy
      } = question
      return legacy
    }),
  })
}

export const contentPackageSchema = z.strictObject({
  schemaVersion: z.literal('content-package.v1'),
  input: generationInputSchema,
  lexical: lexicalOutputSchema,
  exercise: generatedExerciseOutputSchema,
  editorialLearningPriority: z
    .strictObject({
      level: z.enum(['high', 'medium', 'low']),
      reasonZh: nonEmptyText,
      basis: z.literal('editorial_assessment'),
    })
    .nullable(),
  generationMetadata: z.strictObject({
    generationRunId: z.uuid().optional(),
    providerCallIds: z.array(z.uuid()),
    inputHash: sha256,
    lexicalOutputHash: sha256,
    exerciseOutputHash: sha256,
    stageIds: z.strictObject({
      lexical: z.uuid().optional(),
      exercise: z.uuid().optional(),
    }),
    stageSummaries: z.strictObject({
      lexical: z.strictObject({
        validation: z.literal('passed'),
        repairCount: z.number().int().min(0).max(1),
      }),
      exercise: z.strictObject({
        validation: z.literal('passed'),
        repairCount: z.number().int().min(0).max(1),
      }),
    }),
    totalInputTokens: z.number().int().nonnegative().nullable(),
    totalOutputTokens: z.number().int().nonnegative().nullable(),
    totalCacheTokens: z.number().int().nonnegative().nullable(),
    totalCostMicros: z.number().int().nonnegative().nullable(),
    totalLatencyMs: z.number().int().nonnegative(),
  }),
})

export const adminContentPackageSchema = contentPackageSchema.omit({ input: true })

export const adminContentReadModelSchema = contentPackageSchema
  .omit({ input: true, exercise: true })
  .extend({ exercise: exerciseOutputSchema })

export type GenerationInput = z.infer<typeof generationInputSchema>
export type GenerationInputV2 = z.infer<typeof generationInputV2Schema>
export type GenerationInputV1 = z.infer<typeof generationInputV1Schema>
export type ContentGenerationExecutionSnapshot = GenerationInput
export type LexicalOutput = z.infer<typeof lexicalOutputSchema>
export type ExerciseOutput = z.infer<typeof exerciseOutputSchema>
export type GeneratedExerciseOutput = z.infer<typeof generatedExerciseOutputSchema>
export type GeneratedContentOutput = z.infer<typeof generatedContentOutputSchema>
export type GeneratedQuestion = z.infer<typeof generatedQuestionSchema>
export type GeneratedContentQuestion = z.infer<typeof generatedContentQuestionSchema>
export type ContentPackage = z.infer<typeof contentPackageSchema>
export type AdminContentPackage = z.infer<typeof adminContentPackageSchema>
export type AdminContentReadModel = z.infer<typeof adminContentReadModelSchema>
