import { z } from 'zod'
import {
  avatarV1Schema,
  isoDateTimeSchema,
  opaqueIdSchema,
  requestIdSchema,
  userAgreementVersionSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import { clientPlatforms, clientRuntimes } from '@/modules/learner-identity/contracts'

export const learnerAccountStatusSchema = z.enum(['active', 'suspended', 'closurePending'])
export const loginProviderSchema = z.enum(['wechat', 'qq'])

export const learnerAccountSummaryV1Schema = z.strictObject({
  accountId: opaqueIdSchema,
  status: learnerAccountStatusSchema,
  nickname: z.string().trim().min(1).max(24),
  avatar: avatarV1Schema,
})

export const learnerProfileV1Schema = learnerAccountSummaryV1Schema.extend({
  loginProviders: z.array(loginProviderSchema).min(1),
  maskedPhone: z.string().nullable(),
})

const accessCredentialShape = {
  accessToken: z.string().min(1),
  accessTokenExpiresAt: isoDateTimeSchema,
  sessionId: opaqueIdSchema,
} as const

export const loginCredentialV1Schema = z.strictObject({
  purpose: z.literal('login'),
  ...accessCredentialShape,
  account: learnerAccountSummaryV1Schema,
})

export const closureActionCredentialV1Schema = z.strictObject({
  purpose: z.literal('closureAction'),
  account: learnerAccountSummaryV1Schema,
  closureRequestId: opaqueIdSchema,
  scheduledCloseAt: isoDateTimeSchema,
  closureActionToken: z.string().min(1),
  expiresAt: isoDateTimeSchema,
})

export const closureReauthCredentialV1Schema = z.strictObject({
  purpose: z.literal('accountClosure'),
  account: learnerAccountSummaryV1Schema,
  closureReauthToken: z.string().min(1),
  expiresAt: isoDateTimeSchema,
})

export const wechatLoginBodySchema = z.strictObject({
  code: z.string().trim().min(1).max(512),
  purpose: z.enum(['login', 'account-closure']).optional(),
  /** The User Agreement version the learner ticked in the login sheet; ignored for closure. */
  acceptedUserAgreementVersion: userAgreementVersionSchema.optional(),
  client: z
    .strictObject({
      instanceId: z
        .string()
        .trim()
        .min(16)
        .max(128)
        .regex(/^[A-Za-z0-9_-]+$/),
      runtime: z.enum(clientRuntimes),
      platform: z.enum(clientPlatforms),
      appVersion: z.string().trim().min(1).max(64),
    })
    .optional(),
  /**
   * First-touch launch context from WeChat (ADR 0103). Stored only when this login creates the
   * account; an unusable scene, channel or share token is dropped instead of failing the login.
   */
  acquisition: z
    .strictObject({
      scene: z.number().optional(),
      channel: z.string().max(256).optional(),
      /** API 12.5.0: token of the single-question challenge link that opened the app. */
      shareToken: z.string().max(256).optional(),
    })
    .optional(),
})

export const wechatLoginResponseV1Schema = z.discriminatedUnion('purpose', [
  loginCredentialV1Schema.extend({ requestId: requestIdSchema }),
  closureReauthCredentialV1Schema.extend({ requestId: requestIdSchema }),
  closureActionCredentialV1Schema.extend({ requestId: requestIdSchema }),
])

export const qqOAuthTransactionBodySchema = z.strictObject({
  purpose: z.enum(['login', 'account-closure']),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
})

export const qqOAuthTransactionResponseV1Schema = withRequestId({
  authorizationUrl: z.url(),
  expiresAt: isoDateTimeSchema,
})

export const qqOAuthCallbackQuerySchema = z.strictObject({
  code: z.string().trim().min(1).max(2048).optional(),
  state: z.string().trim().min(1).max(2048),
  error: z.string().trim().min(1).max(200).optional(),
  error_description: z.string().trim().min(1).max(500).optional(),
})

export const qqHandoffExchangeBodySchema = z.strictObject({
  handoffCode: z.string().trim().min(1).max(2048),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
})

export const qqHandoffExchangeResponseV1Schema = z.discriminatedUnion('purpose', [
  loginCredentialV1Schema.extend({ requestId: requestIdSchema }),
  closureReauthCredentialV1Schema.extend({ requestId: requestIdSchema }),
  closureActionCredentialV1Schema.extend({ requestId: requestIdSchema }),
])

export const refreshResponseV1Schema = withRequestId({
  ...accessCredentialShape,
  account: learnerAccountSummaryV1Schema,
})

export const logoutResponseV1Schema = withRequestId({
  loggedOut: z.literal(true),
})

/** Whether the account has accepted the current User Agreement (ADR 0102). */
export const userAgreementStateV1Schema = z.strictObject({
  currentVersion: userAgreementVersionSchema,
  acceptedVersion: userAgreementVersionSchema.nullable(),
  acceptanceRequired: z.boolean(),
})

export const meResponseV1Schema = withRequestId({
  account: learnerProfileV1Schema,
  userAgreement: userAgreementStateV1Schema,
})

/** Account writes return the updated profile; the agreement state is only read through `/me`. */
const learnerProfileResponseV1Schema = withRequestId({
  account: learnerProfileV1Schema,
})

export const updateProfileBodySchema = z.strictObject({
  nickname: z.string().trim().min(1).max(24),
})

export const updateProfileResponseV1Schema = learnerProfileResponseV1Schema

export const uploadAvatarResponseV1Schema = learnerProfileResponseV1Schema

export const learnerAvatarPathSchema = z.strictObject({
  avatarId: z.uuid(),
})

export const bindWechatPhoneBodySchema = z.strictObject({
  phoneCode: z.string().trim().min(1).max(512),
  loginCode: z.string().trim().min(1).max(512).optional(),
})

export const bindWechatPhoneResponseV1Schema = learnerProfileResponseV1Schema

export const createClosureRequestBodySchema = z.strictObject({
  closureReauthToken: z.string().trim().min(1).max(2048),
  confirmed: z.literal(true),
})

export const closureRequestResponseV1Schema = withRequestId({
  closureRequestId: opaqueIdSchema,
  status: z.enum(['pending', 'finalizing', 'cancelled', 'completed']),
  scheduledCloseAt: isoDateTimeSchema,
})

export const closureRequestPathSchema = z.strictObject({
  closureRequestId: opaqueIdSchema,
})

export const cancelClosureResponseV1Schema = withRequestId({
  closureRequestId: opaqueIdSchema,
  status: z.literal('cancelled'),
  accountStatus: z.enum(['active', 'suspended']),
})
