import { z } from 'zod'
import {
  clientContentSchemaVersion,
  localizedTextV1Schema,
  opaqueIdSchema,
  recordIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'

export const wordbookAvailabilitySchema = z.enum(['available', 'revoked'])
export const learningPrioritySchema = z.enum(['high', 'medium', 'low'])
export const relatedVocabularyRelationSchema = z.enum([
  'synonym',
  'antonym',
  'derivative',
  'collocation',
  'confusable',
])
/** API 11.3.0 (ADR 0096): related words frozen with the Release; no sense binding. */
export const relatedVocabularyItemV1Schema = z.strictObject({
  term: z.string().trim().min(1),
  relation: relatedVocabularyRelationSchema,
  noteZh: z.string(),
})

export const pronunciationTextV1Schema = z.strictObject({
  uk: z.string(),
  us: z.string(),
})

export const pronunciationV1Schema = pronunciationTextV1Schema.extend({
  ukAudioAssetId: opaqueIdSchema.nullable().optional(),
  usAudioAssetId: opaqueIdSchema.nullable().optional(),
})

export const partOfSpeechSchema = z.enum([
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

export const senseSummaryV1Schema = z.strictObject({
  senseId: opaqueIdSchema,
  position: z.number().int().positive(),
  partOfSpeech: partOfSpeechSchema,
  definitionZh: z.string(),
})

/** API 12.3.0 (ADR 0104): paid wordbooks open their leading trial words without an entitlement. */
export const wordbookAccessTierSchema = z.enum(['free', 'paid'])
/** Account-independent access of one member: free wordbook, trial word, or entitlement needed. */
export const wordAccessLevelSchema = z.enum(['free', 'trial', 'paid'])

export const wordbookCatalogItemV1Schema = z.strictObject({
  wordbookId: opaqueIdSchema,
  code: z.string().trim().min(1),
  purposeCode: z.string().trim().min(1),
  purposeName: z.string().trim().min(1),
  /** API 12.7.0: the wordbook's content theme, shown beside the purpose. */
  themeName: z.string().trim().min(1),
  titleZh: z.string().trim().min(1),
  titleEn: z.string().trim().min(1),
  description: z.string().nullable(),
  /** `url` carries the printed titles; `thumbnailUrl` is the untitled small cover (ADR 0101 §6). */
  cover: z.strictObject({ url: z.url(), thumbnailUrl: z.url() }),
  availability: wordbookAvailabilitySchema,
  releaseId: opaqueIdSchema,
  totalWordCount: z.number().int().nonnegative(),
  accessTier: wordbookAccessTierSchema,
  /** Leading words open without an entitlement; null for free wordbooks. */
  trialWordCount: z.number().int().positive().nullable(),
})

export const publicWordbookCatalogResponseV1Schema = withRequestId({
  items: z.array(wordbookCatalogItemV1Schema),
})

export const wordbookMetadataResponseV1Schema = withRequestId({
  wordbook: wordbookCatalogItemV1Schema,
})

export const releaseWordSummaryV1Schema = z.strictObject({
  releaseItemId: opaqueIdSchema,
  wordId: opaqueIdSchema,
  position: z.number().int().positive(),
  word: z.string().trim().min(1),
  pronunciation: pronunciationV1Schema,
  senses: z.array(senseSummaryV1Schema).min(1),
  learningPriority: learningPrioritySchema.nullable(),
  questionCount: z.number().int().nonnegative(),
  access: wordAccessLevelSchema,
})

export const activeReleaseItemsResponseV1Schema = withRequestId({
  clientSchemaVersion: z.literal(clientContentSchemaVersion),
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  totalWordCount: z.number().int().nonnegative(),
  items: z.array(releaseWordSummaryV1Schema),
  nextCursor: z.string().nullable(),
})

export const readingSegmentV1Schema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('target'), text: z.string().min(1) }),
])

export const cardReadingContentV1Schema = z.strictObject({
  title: localizedTextV1Schema,
  audioAssetId: opaqueIdSchema.nullable().optional(),
  paragraphs: z
    .array(
      z.strictObject({
        segments: z.array(readingSegmentV1Schema).min(1),
        translationZh: z.string(),
      }),
    )
    .min(1),
})

export const questionContextV1Schema = z.strictObject({
  audioAssetId: opaqueIdSchema.nullable().optional(),
  segments: z.array(readingSegmentV1Schema).min(1),
  translationZh: z.string(),
})

const questionSolutionBaseShape = {
  explanationZh: z.string(),
  evidence: z.array(
    z.strictObject({
      quote: z.string(),
      explanationZh: z.string(),
    }),
  ),
} as const

const questionBaseShape = {
  questionId: opaqueIdSchema,
  position: z.number().int().positive(),
  context: questionContextV1Schema,
} as const

export const singleChoiceQuestionV1Schema = z.strictObject({
  ...questionBaseShape,
  questionType: z.literal('single-choice.v1'),
  prompt: localizedTextV1Schema,
  options: z
    .array(
      z.strictObject({
        optionId: opaqueIdSchema,
        position: z.number().int().positive(),
        text: localizedTextV1Schema,
      }),
    )
    .length(4),
  solution: z.strictObject({
    ...questionSolutionBaseShape,
    answer: z.strictObject({ optionId: opaqueIdSchema }),
    optionAnalyses: z
      .array(
        z.strictObject({
          optionId: opaqueIdSchema,
          explanationZh: z.string(),
        }),
      )
      .length(4),
    distractorComparison: z.strictObject({
      distractorOptionId: opaqueIdSchema,
      overviewZh: z.string(),
      correctPointZh: z.string(),
      distractorPointZh: z.string(),
      conclusionZh: z.string(),
    }),
  }),
})

export const trueFalseQuestionV1Schema = z.strictObject({
  ...questionBaseShape,
  questionType: z.literal('true-false.v1'),
  statement: localizedTextV1Schema,
  solution: z.strictObject({
    ...questionSolutionBaseShape,
    answer: z.strictObject({ value: z.boolean() }),
  }),
})

export const questionContentV1Schema = z.discriminatedUnion('questionType', [
  singleChoiceQuestionV1Schema,
  trueFalseQuestionV1Schema,
])

export const releaseItemContentV1Schema = z.strictObject({
  clientSchemaVersion: z.literal(clientContentSchemaVersion),
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  wordId: opaqueIdSchema,
  position: z.number().int().positive(),
  word: z.string().trim().min(1),
  pronunciation: pronunciationV1Schema,
  senses: z.array(senseSummaryV1Schema).min(1),
  learningPriority: learningPrioritySchema.nullable(),
  relatedVocabulary: z.array(relatedVocabularyItemV1Schema),
  cardReading: cardReadingContentV1Schema,
  questions: z.array(questionContentV1Schema).min(1),
})

export const releaseItemContentResponseV1Schema = withRequestId({
  ...releaseItemContentV1Schema.shape,
})

export const revokedWordSummaryV1Schema = z.strictObject({
  wordId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  position: z.number().int().positive(),
  word: z.string().trim().min(1),
  pronunciation: pronunciationTextV1Schema,
  senses: z.array(senseSummaryV1Schema).min(1),
})

export type QuestionContentV1 = z.infer<typeof questionContentV1Schema>
export type ReleaseItemContentV1 = z.infer<typeof releaseItemContentV1Schema>

export const cardReadingLikePathSchema = z.strictObject({ releaseItemId: recordIdSchema })

/** API 11.4.0 (ADR 0097): live likes of the item's card reading, never part of frozen content. */
export const cardReadingLikeV1Schema = z.strictObject({
  count: z.number().int().nonnegative(),
  likedByMe: z.boolean(),
})

export const cardReadingLikeResponseV1Schema = withRequestId({ like: cardReadingLikeV1Schema })
