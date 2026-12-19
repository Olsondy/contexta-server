import { z } from 'zod'
import { userAgreementStateV1Schema } from '@/modules/client-api/contracts/auth'
import {
  isoDateSchema,
  userAgreementVersionSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'

const paragraphSchema = z.string().trim().min(1)

/** The current User Agreement as titled sections of plain paragraphs (ADR 0102). */
export const userAgreementDocumentV1Schema = z.strictObject({
  version: userAgreementVersionSchema,
  effectiveDate: isoDateSchema,
  title: z.string().trim().min(1),
  preamble: z.array(paragraphSchema),
  sections: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1),
        paragraphs: z.array(paragraphSchema).min(1),
      }),
    )
    .min(1),
})

export const userAgreementResponseV1Schema = withRequestId({
  agreement: userAgreementDocumentV1Schema,
})

export const acceptUserAgreementBodySchema = z.strictObject({
  version: userAgreementVersionSchema,
})

export const acceptUserAgreementResponseV1Schema = withRequestId({
  userAgreement: userAgreementStateV1Schema,
})
