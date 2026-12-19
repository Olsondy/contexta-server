import { z } from 'zod'
import {
  contentKeySchema,
  contentModuleEnvelopeShape,
  contentTextSchema,
  localizedTextSchema,
} from './primitives'

const questionBaseShape = {
  questionKey: contentKeySchema,
  position: z.number().int().positive().max(100),
  focus: z.enum(['reading-comprehension', 'vocabulary-in-context']),
  context: z.strictObject({
    contextKey: contentKeySchema,
    text: localizedTextSchema,
    targetText: contentTextSchema,
  }),
  prompt: localizedTextSchema,
  senseKey: contentKeySchema.optional(),
} as const

export const singleChoiceQuestionV1Schema = z.strictObject({
  ...questionBaseShape,
  questionType: z.literal('single-choice.v1'),
  options: z
    .array(
      z.strictObject({
        optionKey: contentKeySchema,
        position: z.number().int().positive().max(10),
        text: localizedTextSchema,
      }),
    )
    .length(4),
  answer: z.strictObject({ optionKey: contentKeySchema }),
})

export const trueFalseQuestionV1Schema = z.strictObject({
  ...questionBaseShape,
  questionType: z.literal('true-false.v1'),
  statement: localizedTextSchema,
  answer: z.strictObject({ value: z.boolean() }),
})

export const practiceQuestionV1Schema = z.discriminatedUnion('questionType', [
  singleChoiceQuestionV1Schema,
  trueFalseQuestionV1Schema,
])

export const practiceSetPayloadV1Schema = z
  .strictObject({
    practiceSetKey: contentKeySchema,
    questions: z.array(practiceQuestionV1Schema).min(1).max(100),
  })
  .superRefine((payload, context) => {
    const questionKeys = new Set<string>()
    const positions = new Set<number>()
    for (const [questionIndex, question] of payload.questions.entries()) {
      if (questionKeys.has(question.questionKey)) {
        context.addIssue({
          code: 'custom',
          path: ['questions', questionIndex, 'questionKey'],
          message: '题目业务键必须唯一',
        })
      }
      questionKeys.add(question.questionKey)
      if (positions.has(question.position)) {
        context.addIssue({
          code: 'custom',
          path: ['questions', questionIndex, 'position'],
          message: '题目位置必须唯一',
        })
      }
      positions.add(question.position)
      if (question.focus === 'vocabulary-in-context' && !question.senseKey) {
        context.addIssue({
          code: 'custom',
          path: ['questions', questionIndex, 'senseKey'],
          message: '语境词汇题必须引用词义',
        })
      }
      if (question.questionType === 'single-choice.v1') {
        const optionKeys = new Set<string>()
        const optionPositions = new Set<number>()
        for (const [optionIndex, option] of question.options.entries()) {
          if (optionKeys.has(option.optionKey)) {
            context.addIssue({
              code: 'custom',
              path: ['questions', questionIndex, 'options', optionIndex, 'optionKey'],
              message: '选项业务键必须唯一',
            })
          }
          optionKeys.add(option.optionKey)
          if (optionPositions.has(option.position)) {
            context.addIssue({
              code: 'custom',
              path: ['questions', questionIndex, 'options', optionIndex, 'position'],
              message: '选项位置必须唯一',
            })
          }
          optionPositions.add(option.position)
        }
        if (!optionKeys.has(question.answer.optionKey)) {
          context.addIssue({
            code: 'custom',
            path: ['questions', questionIndex, 'answer', 'optionKey'],
            message: '单选题答案必须引用当前题目的一个选项',
          })
        }
      }
    }
  })

export const practiceSetModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('practice-set'),
  schemaVersion: z.literal('practice-set.v1'),
  payload: practiceSetPayloadV1Schema,
})

export type PracticeQuestionV1 = z.infer<typeof practiceQuestionV1Schema>
export type PracticeSetModuleV1 = z.infer<typeof practiceSetModuleV1Schema>
