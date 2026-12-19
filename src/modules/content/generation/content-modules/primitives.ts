import { z } from 'zod'

export const contentKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)

export const contentTextSchema = z.string().trim().min(1).max(20_000)
export const contentHashSchema = z.string().regex(/^[a-f0-9]{64}$/i)

export const localizedTextSchema = z.strictObject({
  en: contentTextSchema,
  zh: contentTextSchema,
})

export const partOfSpeechSchema = z.enum([
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'pronoun',
  'interjection',
  'other',
])

export const modulePositionSchema = z.number().int().positive().max(100)

export const contentModuleEnvelopeShape = {
  moduleKey: contentKeySchema,
  position: modulePositionSchema,
  contentHash: contentHashSchema,
} as const
