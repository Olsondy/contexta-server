import { z } from 'zod'

export const conversationTaskSummarySchema = z.strictObject({
  total: z.number().int().nonnegative(),
  batches: z
    .array(
      z.strictObject({
        id: z.uuid(),
        schemeName: z.string(),
        status: z.enum(['pending', 'running']),
      }),
    )
    .max(10),
})
export type ConversationTaskSummary = z.infer<typeof conversationTaskSummarySchema>
