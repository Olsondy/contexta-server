import { z } from 'zod'
import { contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const learningPriorityPayloadV1Schema = z.strictObject({
  level: z.enum(['high', 'medium', 'low']),
  reasonZh: contentTextSchema,
  basis: z.literal('editorial_assessment'),
})

export const learningPriorityModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('learning-priority'),
  schemaVersion: z.literal('learning-priority.v1'),
  payload: learningPriorityPayloadV1Schema,
})

export type LearningPriorityModuleV1 = z.infer<typeof learningPriorityModuleV1Schema>
