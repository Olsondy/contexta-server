import { z } from 'zod'
import { contentKeySchema, contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const memoryStrategyPayloadV1Schema = z.strictObject({
  strategies: z
    .array(
      z.strictObject({
        strategyKey: contentKeySchema,
        position: z.number().int().positive().max(20),
        kind: z.enum([
          'semantic-association',
          'context-recall',
          'confusable-contrast',
          'review-cue',
        ]),
        cueZh: contentTextSchema,
        explanationZh: contentTextSchema,
        senseKey: contentKeySchema.optional(),
        questionKey: contentKeySchema.optional(),
      }),
    )
    .min(1)
    .max(20),
})

export const memoryStrategyModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('memory-strategy'),
  schemaVersion: z.literal('memory-strategy.v1'),
  payload: memoryStrategyPayloadV1Schema,
})

export type MemoryStrategyModuleV1 = z.infer<typeof memoryStrategyModuleV1Schema>
