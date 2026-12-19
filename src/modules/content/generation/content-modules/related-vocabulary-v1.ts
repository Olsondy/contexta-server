import { z } from 'zod'
import { contentKeySchema, contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const relatedVocabularyPayloadV1Schema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        relatedWordKey: contentKeySchema,
        position: z.number().int().positive().max(50),
        term: contentTextSchema,
        relation: z.enum(['synonym', 'antonym', 'derivative', 'collocation', 'confusable']),
        meaningZh: contentTextSchema,
        noteZh: contentTextSchema,
        senseKey: contentKeySchema.optional(),
      }),
    )
    .min(1)
    .max(50),
})

export const relatedVocabularyModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('related-vocabulary'),
  schemaVersion: z.literal('related-vocabulary.v1'),
  payload: relatedVocabularyPayloadV1Schema,
})

export type RelatedVocabularyModuleV1 = z.infer<typeof relatedVocabularyModuleV1Schema>
