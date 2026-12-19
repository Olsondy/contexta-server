import { z } from 'zod'
import { contentKeySchema, contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const anchorReadingPayloadV1Schema = z.strictObject({
  contextKey: contentKeySchema,
  title: z.strictObject({
    en: contentTextSchema,
    zh: contentTextSchema,
  }),
  paragraphs: z
    .array(
      z.strictObject({
        paragraphKey: contentKeySchema,
        position: z.number().int().positive().max(20),
        textEn: contentTextSchema,
        translationZh: contentTextSchema,
      }),
    )
    .min(1)
    .max(20),
  wordCount: z.number().int().positive().max(2_000),
  targetOccurrences: z
    .array(
      z.strictObject({
        paragraphKey: contentKeySchema,
        text: contentTextSchema,
        senseKey: contentKeySchema.optional(),
      }),
    )
    .min(1)
    .max(50),
  originalityStatement: contentTextSchema,
})

export const anchorReadingModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('anchor-reading'),
  schemaVersion: z.literal('anchor-reading.v1'),
  payload: anchorReadingPayloadV1Schema,
})

export type AnchorReadingModuleV1 = z.infer<typeof anchorReadingModuleV1Schema>
