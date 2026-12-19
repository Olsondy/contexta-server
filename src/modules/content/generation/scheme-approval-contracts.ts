import { z } from 'zod'
import { batchAudioSelectionSchema } from '@/modules/content/tts/batch-audio-selection'
import { MAX_LEMMA_LENGTH } from '@/modules/content/word-rules'
import {
  coverWordbookNameSchema,
  coverWordbookTitleEnSchema,
} from '@/modules/content/wordbook-cover-titles'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'

export const approvedSelectionSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('explicit_words'),
    lemmas: z.array(z.string().trim().min(1).max(MAX_LEMMA_LENGTH)).min(1).max(500),
  }),
  z.strictObject({
    mode: z.literal('select_by_criteria'),
    wordIds: z.array(z.uuid()).min(1).max(500),
  }),
])

export const generationSchemeApprovalInputSchema = z.strictObject({
  proposalId: z.uuid(),
  expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/i),
  expectedTargetVersion: z.string().trim().min(1).max(240).optional(),
  contentModelVersionId: z.uuid().optional(),
  title: z.string().trim().min(1).max(160),
  /** One entry per confirmed purpose: its final words and the wordbook that receives them. */
  purposes: z
    .array(
      z
        .strictObject({
          purposeCode: z.string().trim().min(1).max(40),
          /** Explicit operator confirmation that an unregistered purpose may be created. */
          createPurpose: z.boolean(),
          /** Join this wordbook of the same purpose; `name` and `titleEn` then name nothing. */
          existingWordbookId: z.uuid().optional(),
          /** Explicitly creates a new wordbook instead of joining the one the proposal suggests. */
          declineExistingWordbook: z.literal(true).optional(),
          name: z.string().trim().min(1).max(120),
          titleEn: z.string().trim().min(1).max(120),
          description: wordbookDescriptionSchema.optional(),
          /** Explicit lists confirm their ordered lemmas; criteria-based selection picks words. */
          selection: approvedSelectionSchema,
          /** Confirm the proposed identity and exact current scope; optional only for historical readers. */
          theme: z
            .discriminatedUnion('mode', [
              z.strictObject({
                mode: z.literal('existing'),
                themeId: z.uuid(),
                expectedScopeRevisionId: z.uuid(),
              }),
              z.strictObject({ mode: z.literal('new'), name: z.string().trim().min(1).max(80) }),
            ])
            .optional(),
          /** Words with approved content in this exact purpose/theme chosen for regeneration. */
          regenerateWordIds: z.array(z.uuid()).max(500).default([]),
        })
        // A new wordbook prints its titles on the cover, so they meet the cover limits (ADR 0101 §5).
        .superRefine((purpose, context) => {
          if (purpose.existingWordbookId && purpose.declineExistingWordbook) {
            context.addIssue({
              code: 'custom',
              path: ['declineExistingWordbook'],
              message: '加入已有词本与新建词本只能选择一种',
            })
          }
          if (purpose.existingWordbookId) return
          for (const [field, schema] of [
            ['name', coverWordbookNameSchema],
            ['titleEn', coverWordbookTitleEnSchema],
          ] as const) {
            for (const issue of schema.safeParse(purpose[field]).error?.issues ?? []) {
              context.addIssue({ code: 'custom', path: [field], message: issue.message })
            }
          }
        }),
    )
    .min(1)
    .max(8),
  audioSelection: batchAudioSelectionSchema.optional(),
  // Compatibility for the simulator's existing invocation format.
  automaticTts: z.strictObject({ enabled: z.boolean() }).optional(),
})

export const approveGenerationSchemeSchema = generationSchemeApprovalInputSchema.refine(
  ({ audioSelection, automaticTts }) => Boolean(audioSelection) !== Boolean(automaticTts),
  {
    path: ['audioSelection'],
    message: '请确认本批音频设置',
  },
)
