import { z } from 'zod'
import { contentKeySchema, contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const morphologyPayloadV1Schema = z.strictObject({
  summaryZh: contentTextSchema,
  morphemes: z
    .array(
      z.strictObject({
        morphemeKey: contentKeySchema,
        position: z.number().int().positive().max(20),
        form: contentTextSchema,
        kind: z.enum(['root', 'prefix', 'suffix', 'base', 'inflection']),
        meaningZh: contentTextSchema,
        contributionZh: contentTextSchema,
      }),
    )
    .min(1)
    .max(20),
  senseKeys: z.array(contentKeySchema).min(1).max(20),
})

export const morphologyModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('morphology'),
  schemaVersion: z.literal('morphology.v1'),
  payload: morphologyPayloadV1Schema,
})

export type MorphologyModuleV1 = z.infer<typeof morphologyModuleV1Schema>
