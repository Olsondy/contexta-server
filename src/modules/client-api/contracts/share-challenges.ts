import { z } from 'zod'
import {
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import {
  pronunciationV1Schema,
  questionContentV1Schema,
  singleChoiceQuestionV1Schema,
  trueFalseQuestionV1Schema,
} from '@/modules/client-api/contracts/content'
import { shareChallengeTokenPattern } from '@/modules/share-challenges/domain'

/** API 12.5.0 (ADR 0103 §2): single-question challenges shared with WeChat friends. */
export const shareChallengeTokenSchema = z.string().regex(shareChallengeTokenPattern)

export const issueShareChallengePathSchema = z.strictObject({
  sessionId: opaqueIdSchema,
  questionId: opaqueIdSchema,
})

export const issueShareChallengeResponseV1Schema = withRequestId({
  challenge: z.strictObject({
    token: shareChallengeTokenSchema,
    createdAt: isoDateTimeSchema,
    /** Signed PNG of the question for the WeChat card, valid for an hour; null uses the default. */
    shareImageUrl: z.url().nullable(),
  }),
})

export const shareChallengePathSchema = z.strictObject({ token: shareChallengeTokenSchema })

/** The shared question before answering: the same content as in training, without the solution. */
export const challengeQuestionV1Schema = z.discriminatedUnion('questionType', [
  singleChoiceQuestionV1Schema.omit({ solution: true }),
  trueFalseQuestionV1Schema.omit({ solution: true }),
])

export const shareChallengeV1Schema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('available'),
    wordbookId: opaqueIdSchema,
    releaseId: opaqueIdSchema,
    releaseItemId: opaqueIdSchema,
    wordId: opaqueIdSchema,
    /** API 12.6.0: the word and its pronunciation for the challenge header; audio plays like training. */
    word: z.string().trim().min(1),
    pronunciation: pronunciationV1Schema,
    /** True when the reader is the sharer, who answers in training instead (OWN_SHARE_CHALLENGE). */
    sharedByMe: z.boolean(),
    question: challengeQuestionV1Schema,
  }),
  z.strictObject({ status: z.literal('unavailable'), wordbookId: opaqueIdSchema }),
])

export const shareChallengeResponseV1Schema = withRequestId({ challenge: shareChallengeV1Schema })

export const shareChallengeAnswerBodySchema = z.strictObject({
  answer: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('singleChoice'), selectedOptionId: opaqueIdSchema }),
    z.strictObject({ kind: z.literal('trueFalse'), value: z.boolean() }),
  ]),
})

export const shareChallengeAnswerResponseV1Schema = withRequestId({
  result: z.strictObject({
    correct: z.boolean(),
    /** API 12.9.0: rounded question accuracy across tokens in this environment; null below 20 answers. */
    questionAccuracy: z.number().int().min(0).max(100).nullable(),
    wordbookId: opaqueIdSchema,
    question: questionContentV1Schema,
  }),
})
