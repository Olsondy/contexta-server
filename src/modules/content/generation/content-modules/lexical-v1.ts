import { z } from 'zod'
import {
  contentKeySchema,
  contentModuleEnvelopeShape,
  contentTextSchema,
  partOfSpeechSchema,
} from './primitives'

export const lexicalPayloadV1Schema = z.strictObject({
  senses: z
    .array(
      z.strictObject({
        senseKey: contentKeySchema,
        position: z.number().int().positive().max(20),
        partOfSpeech: partOfSpeechSchema,
        definitionZh: contentTextSchema,
        definitionEn: contentTextSchema,
        usageNoteZh: contentTextSchema,
        examples: z
          .array(
            z.strictObject({
              exampleKey: contentKeySchema,
              position: z.number().int().positive().max(20),
              sentence: contentTextSchema,
              translationZh: contentTextSchema,
              targetText: contentTextSchema,
            }),
          )
          .min(1)
          .max(10),
      }),
    )
    .min(1)
    .max(20),
})

export const lexicalModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('lexical'),
  schemaVersion: z.literal('lexical.v1'),
  payload: lexicalPayloadV1Schema,
})

export type LexicalModuleV1 = z.infer<typeof lexicalModuleV1Schema>
