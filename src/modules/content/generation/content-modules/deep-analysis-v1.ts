import { z } from 'zod'
import { contentKeySchema, contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const deepAnalysisPayloadV1Schema = z.strictObject({
  questionAnalyses: z
    .array(
      z.strictObject({
        questionKey: contentKeySchema,
        coreAnalysisZh: contentTextSchema,
        answerExplanationZh: contentTextSchema,
        evidence: z
          .array(
            z.strictObject({
              contextKey: contentKeySchema,
              quote: contentTextSchema,
              explanationZh: contentTextSchema,
            }),
          )
          .min(1)
          .max(10),
        optionAnalyses: z
          .array(
            z.strictObject({
              optionKey: contentKeySchema,
              role: z.enum(['correct', 'strongest-distractor', 'excluded']),
              analysisZh: contentTextSchema,
            }),
          )
          .max(10),
        distractorComparison: z
          .strictObject({
            correctOptionKey: contentKeySchema,
            distractorOptionKey: contentKeySchema,
            overviewZh: contentTextSchema,
            correctPointZh: contentTextSchema,
            distractorPointZh: contentTextSchema,
            conclusionZh: contentTextSchema,
          })
          .optional(),
      }),
    )
    .min(1)
    .max(100),
})

export const deepAnalysisModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('deep-analysis'),
  schemaVersion: z.literal('deep-analysis.v1'),
  payload: deepAnalysisPayloadV1Schema,
})

export type DeepAnalysisModuleV1 = z.infer<typeof deepAnalysisModuleV1Schema>
