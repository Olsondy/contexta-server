import { z } from 'zod'

/** Audio slot keys an export can be limited to; matches `revision_audio_bindings.slot_key`. */
export const AUDIO_SLOT_KEYS = [
  'word.pronunciation.us',
  'word.pronunciation.uk',
  'card.reading',
  'question.context',
] as const
export type AudioSlotKey = (typeof AUDIO_SLOT_KEYS)[number]

export const migrationRequestSchema = z
  .object({
    adminEmail: z.email(),
    dryRun: z.boolean().default(false),
    audioOnly: z.boolean().default(false),
    sourceEnv: z.literal('staging').optional(),
    wordbookCodes: z.array(z.string()).optional(),
    lemmas: z.array(z.string()).optional(),
    statuses: z.array(z.enum(['draft', 'in_review', 'approved'])).optional(),
    skipAudio: z.boolean().optional(),
    skipMissingAudio: z.boolean().optional(),
    audioSlots: z.array(z.enum(AUDIO_SLOT_KEYS)).optional(),
    forceWords: z.array(z.string().trim().min(1)).optional(),
  })
  .refine((request) => !(request.skipAudio && request.audioSlots?.length), {
    message: '--slot 不能与 --skip-audio 同时使用',
    path: ['audioSlots'],
  })
  .refine((request) => !(request.audioOnly && request.forceWords?.length), {
    message: '--force-word 不能与 --audio-only 同时使用',
    path: ['forceWords'],
  })
