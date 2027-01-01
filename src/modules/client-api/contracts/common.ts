import { z } from 'zod'

export const clientApiVersion = '12.10.0' as const
export const clientContentSchemaVersion = 'client-content.v2' as const

export const opaqueIdSchema = z.string().trim().min(1).max(200)
/**
 * An ID the Client sends back for a UUID-keyed record. The contract keeps IDs opaque; a value
 * that cannot be one is an invalid request, not a failed database query.
 */
export const recordIdSchema = opaqueIdSchema.refine((value) => z.guid().safeParse(value).success)
export const requestIdSchema = z.string().trim().min(1).max(200)
export const isoDateTimeSchema = z.string().datetime({ offset: true })
export const isoDateSchema = z.string().date()
/** A User Agreement version: its effective date, plus `-n` for later same-day revisions. */
export const userAgreementVersionSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}(-\d+)?$/)

export const emptyObjectSchema = z.strictObject({})

export const idempotencyKeyHeaderSchema = z.strictObject({
  'idempotency-key': z.string().trim().min(1).max(200),
})

export const bearerAuthorizationHeaderSchema = z.strictObject({
  authorization: z.string().regex(/^Bearer\s+\S+$/i),
})

export const apiErrorDetailsSchema = z.record(z.string(), z.unknown())

export const apiErrorSchema = z.strictObject({
  code: z.string().trim().min(1),
  message: z.string().trim().min(1),
  requestId: requestIdSchema,
  details: apiErrorDetailsSchema.optional(),
})

export function withRequestId<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject({ ...shape, requestId: requestIdSchema })
}

export const localizedTextV1Schema = z.strictObject({
  en: z.string(),
  zh: z.string(),
})

export const avatarV1Schema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('preset'),
    presetId: opaqueIdSchema,
    url: z.url(),
  }),
  z.strictObject({
    type: z.literal('custom'),
    avatarId: opaqueIdSchema,
    url: z.url(),
  }),
])

export type ApiError = z.infer<typeof apiErrorSchema>
