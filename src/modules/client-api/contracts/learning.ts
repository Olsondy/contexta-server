import { z } from 'zod'
import {
  clientContentSchemaVersion,
  isoDateSchema,
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import {
  pronunciationV1Schema,
  revokedWordSummaryV1Schema,
  senseSummaryV1Schema,
  singleChoiceQuestionV1Schema,
  trueFalseQuestionV1Schema,
  wordbookCatalogItemV1Schema,
} from '@/modules/client-api/contracts/content'
import { trainingRewardV1Schema } from '@/modules/client-api/contracts/rewards'
import { ianaTimeZoneSchema } from '@/modules/client-api/contracts/timezone'
import { questionReportCategories } from '@/modules/question-reports/domain'
import { goalDaySchema } from './goal-plans'

export const learnerWordbookCatalogItemV1Schema = wordbookCatalogItemV1Schema.extend({
  learning: z.strictObject({
    hasLearningHistory: z.boolean(),
    completedWordCount: z.number().int().nonnegative(),
    lastLearnedAt: isoDateTimeSchema.nullable(),
    firstLearnedAt: isoDateTimeSchema.nullable(),
    totalHandledQuestionCount: z.number().int().nonnegative(),
  }),
  /** `all` once free or entitled; `trial` limits study to the trial words (API 12.3.0). */
  access: z.strictObject({
    learnable: z.enum(['all', 'trial']),
    /** End of the entitlement; null when free or permanent. */
    expiresAt: isoDateTimeSchema.nullable(),
  }),
})

export const learnerWordbookCatalogResponseV1Schema = withRequestId({
  activeWordbookId: opaqueIdSchema.nullable(),
  completedWordbookCount: z.number().int().nonnegative(),
  items: z.array(learnerWordbookCatalogItemV1Schema),
})

export const trainingSessionStatusSchema = z.enum([
  'inProgress',
  'completed',
  'superseded',
  'revoked',
])
export const trainingSessionPurposeSchema = z.enum(['practice', 'review'])
export const trainingQuestionStateSchema = z.enum([
  'pending',
  'answeredCorrect',
  'answeredIncorrect',
  'revealed',
])

export const questionXpPreviewV1Schema = z.strictObject({
  base: z.number().int().nonnegative(),
  correctBonus: z.number().int().nonnegative(),
  claimedToday: z.boolean(),
})

const sessionQuestionStateShape = {
  xpPreview: questionXpPreviewV1Schema,
  state: trainingQuestionStateSchema,
  correct: z.boolean().nullable(),
  handledAt: isoDateTimeSchema.nullable(),
  deferredAt: isoDateTimeSchema.nullable(),
  needsReview: z.boolean(),
} as const

export const sessionQuestionV1Schema = z.discriminatedUnion('questionType', [
  singleChoiceQuestionV1Schema.extend({
    ...sessionQuestionStateShape,
    selectedAnswer: z.strictObject({ selectedOptionId: opaqueIdSchema }).nullable(),
  }),
  trueFalseQuestionV1Schema.extend({
    ...sessionQuestionStateShape,
    selectedAnswer: z.strictObject({ value: z.boolean() }).nullable(),
  }),
])

export const trainingSessionSummaryV1Schema = z.strictObject({
  sessionId: opaqueIdSchema,
  version: z.number().int().nonnegative(),
  status: trainingSessionStatusSchema,
  purpose: trainingSessionPurposeSchema,
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  wordId: opaqueIdSchema,
  questionCount: z.number().int().nonnegative(),
  handledQuestionCount: z.number().int().nonnegative(),
  needsReviewCount: z.number().int().nonnegative(),
  lastActivityAt: isoDateTimeSchema,
})

export const trainingSessionV1Schema = z.strictObject({
  clientSchemaVersion: z.literal(clientContentSchemaVersion),
  sessionId: opaqueIdSchema,
  version: z.number().int().nonnegative(),
  status: trainingSessionStatusSchema,
  purpose: trainingSessionPurposeSchema,
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  wordId: opaqueIdSchema,
  questions: z.array(sessionQuestionV1Schema).min(1),
  questionCount: z.number().int().positive(),
  handledQuestionCount: z.number().int().nonnegative(),
  needsReviewCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
})

export const createTrainingSessionBodySchema = z.strictObject({
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  purpose: trainingSessionPurposeSchema,
})

export const createTrainingSessionResponseV1Schema = withRequestId({
  created: z.boolean(),
  session: trainingSessionV1Schema,
})

export const trainingSessionPathSchema = z.strictObject({ sessionId: opaqueIdSchema })

export const trainingSessionResponseV1Schema = withRequestId({
  session: trainingSessionV1Schema,
})

const trainingEventBaseShape = {
  clientEventId: opaqueIdSchema,
  expectedSessionVersion: z.number().int().positive(),
  questionId: opaqueIdSchema,
} as const

export const trainingEventBodySchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...trainingEventBaseShape,
    type: z.literal('answer'),
    answer: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('singleChoice'),
        selectedOptionId: opaqueIdSchema,
      }),
      z.strictObject({ kind: z.literal('trueFalse'), value: z.boolean() }),
    ]),
  }),
  z.strictObject({ ...trainingEventBaseShape, type: z.literal('reveal') }),
  z.strictObject({ ...trainingEventBaseShape, type: z.literal('skip') }),
])

export const trainingEventResponseV1Schema = withRequestId({
  acceptedEvent: z.enum(['answer', 'reveal', 'skip']),
  completed: z.boolean(),
  idempotent: z.boolean(),
  session: trainingSessionV1Schema,
  reward: trainingRewardV1Schema,
})

export const questionReportPathSchema = z.strictObject({
  sessionId: opaqueIdSchema,
  questionId: opaqueIdSchema,
})

export const questionReportCategorySchema = z.enum(questionReportCategories)

export const questionReportBodySchema = z.strictObject({
  category: questionReportCategorySchema,
  note: z.string().max(200).nullable().optional(),
})

export const questionReportResponseV1Schema = withRequestId({
  report: z.strictObject({
    reportId: opaqueIdSchema,
    category: questionReportCategorySchema,
    createdAt: isoDateTimeSchema,
  }),
})

export const wordLearningStatePathSchema = z.strictObject({
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
})

export const wordLearningStateResponseV1Schema = withRequestId({
  wordbookId: opaqueIdSchema,
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
  wordId: opaqueIdSchema,
  inProgressSession: trainingSessionSummaryV1Schema.nullable(),
  completed: z.boolean(),
  needsReviewCount: z.number().int().nonnegative(),
  nextPurpose: trainingSessionPurposeSchema,
  contentUpdated: z.boolean(),
})

export const wordbookProgressV1Schema = z.strictObject({
  totalWordCount: z.number().int().nonnegative(),
  completedWordCount: z.number().int().nonnegative(),
  inProgressWordCount: z.number().int().nonnegative(),
  needsReviewCount: z.number().int().nonnegative(),
  lastLearnedAt: isoDateTimeSchema.nullable(),
})

const learningStateWordbookBaseShape = {
  wordbookId: opaqueIdSchema,
  name: z.string().trim().min(1),
  progress: wordbookProgressV1Schema,
} as const

export const availableLearningStateWordbookV1Schema = z.strictObject({
  ...learningStateWordbookBaseShape,
  availability: z.literal('available'),
})

export const revokedLearningStateWordbookV1Schema = z.strictObject({
  ...learningStateWordbookBaseShape,
  availability: z.literal('revoked'),
  words: z.array(revokedWordSummaryV1Schema),
})

export const learningStateResponseV1Schema = withRequestId({
  currentWordbook: z
    .strictObject({
      wordbookId: opaqueIdSchema,
      name: z.string().trim().min(1),
      availability: z.enum(['available', 'revoked']),
      hasLearningHistory: z.boolean(),
    })
    .nullable(),
  resumableSessions: z.array(trainingSessionSummaryV1Schema),
  wordbooks: z.array(
    z.discriminatedUnion('availability', [
      availableLearningStateWordbookV1Schema,
      revokedLearningStateWordbookV1Schema,
    ]),
  ),
  lastLearnedAt: isoDateTimeSchema.nullable(),
})

export const bookmarkContextV1Schema = z.strictObject({
  wordbookId: opaqueIdSchema,
  wordbookName: z.string().trim().min(1),
  releaseId: opaqueIdSchema,
  releaseItemId: opaqueIdSchema,
})

export const bookmarkV1Schema = z.strictObject({
  wordId: opaqueIdSchema,
  word: z.string().trim().min(1),
  pronunciation: pronunciationV1Schema.nullable(),
  senses: z.array(senseSummaryV1Schema),
  contextWordbookId: opaqueIdSchema,
  contextAvailable: z.boolean(),
  availableContexts: z.array(bookmarkContextV1Schema),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
})

export const bookmarksResponseV1Schema = withRequestId({
  items: z.array(bookmarkV1Schema),
})

export const bookmarkPathSchema = z.strictObject({ wordId: opaqueIdSchema })

export const setBookmarkBodySchema = z.strictObject({ contextWordbookId: opaqueIdSchema })

export const bookmarkResponseV1Schema = withRequestId({ bookmark: bookmarkV1Schema })

export const removeBookmarkResponseV1Schema = withRequestId({ removed: z.boolean() })

export const setActiveWordbookBodySchema = z.strictObject({ wordbookId: opaqueIdSchema })

export const activeWordbookResponseV1Schema = withRequestId({
  activeWordbookId: opaqueIdSchema.nullable(),
})

export const statisticsQuerySchema = z.strictObject({ window: z.literal('7d') })

export const statisticsResponseV1Schema = withRequestId({
  window: z.literal('7d'),
  timezone: ianaTimeZoneSchema,
  totalNewWordCount: z.number().int().nonnegative(),
  totalHandledQuestionCount: z.number().int().nonnegative(),
  goalReachedDayCount: z.number().int().min(0).max(7),
  days: z
    .array(
      z.strictObject({
        date: isoDateSchema,
        newWordCount: z.number().int().nonnegative(),
        handledQuestionCount: z.number().int().nonnegative(),
        goalReached: z.boolean().nullable(),
        goalPlan: goalDaySchema.optional(),
      }),
    )
    .length(7),
})
