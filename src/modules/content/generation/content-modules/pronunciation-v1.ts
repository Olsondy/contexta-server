import { z } from 'zod'
import { contentModuleEnvelopeShape, contentTextSchema } from './primitives'

export const pronunciationPayloadV1Schema = z.strictObject({
  ipa: contentTextSchema,
  us: contentTextSchema,
  uk: contentTextSchema,
})

export const pronunciationModuleV1Schema = z.strictObject({
  ...contentModuleEnvelopeShape,
  moduleType: z.literal('pronunciation'),
  schemaVersion: z.literal('pronunciation.v1'),
  payload: pronunciationPayloadV1Schema,
})

export type PronunciationModuleV1 = z.infer<typeof pronunciationModuleV1Schema>
