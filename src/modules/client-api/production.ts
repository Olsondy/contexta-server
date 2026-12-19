import { getServerEnvironment } from '@/config/env'
import {
  createCardReadingLikeService,
  createDrizzleCardReadingLikeRepository,
} from '@/modules/card-reading-likes'
import type { BuddyAssetRuntime } from '@/modules/client-api/buddy-asset-handlers'
import type { ClientCardReadingLikeRuntime } from '@/modules/client-api/card-reading-like-handlers'
import type { ClientContentRuntime } from '@/modules/client-api/content-handlers'
import type { ClientEntitlementRuntime } from '@/modules/client-api/entitlement-handlers'
import type { ClientIdentityRuntime } from '@/modules/client-api/identity-handlers'
import type { ClientLearningRuntime } from '@/modules/client-api/learning-handlers'
import type { ClientLegalRuntime } from '@/modules/client-api/legal-handlers'
import type { ClientMediaRuntime } from '@/modules/client-api/media-handlers'
import { createDrizzleAudioPlaybackRepository } from '@/modules/client-api/media-playback-repository'
import { createMediaPlaybackService } from '@/modules/client-api/media-playback-service'
import type { ClientQuestionReportRuntime } from '@/modules/client-api/question-report-handlers'
import type { ClientRewardsRuntime } from '@/modules/client-api/reward-handlers'
import type { ClientShareChallengeRuntime } from '@/modules/client-api/share-challenge-handlers'
import type { ClientStoreRuntime } from '@/modules/client-api/store-handlers'
import { createClientReleaseReader } from '@/modules/content/release/client-reader'
import {
  createProductionLearnerAvatarService,
  createProductionLearnerIdentityService,
} from '@/modules/learner-identity/production'
import { createQqProviderClient } from '@/modules/learner-identity/production-provider-adapters'
import { createProductionLearningFactsService } from '@/modules/learning-facts/production'
import { createLearningRewardsService } from '@/modules/learning-rewards/service'
import { readSessionXpPreviews } from '@/modules/learning-rewards/xp-preview'
import { getResourceStorageProvider } from '@/modules/object-storage'
import { getPurchaseService } from '@/modules/purchases/production'
import {
  createDrizzleQuestionReportRepository,
  createQuestionReportService,
} from '@/modules/question-reports'
import {
  createDrizzleShareChallengeRepository,
  createShareChallengeService,
} from '@/modules/share-challenges'
import { createShareImagePublisher } from '@/modules/share-challenges/share-image'
import {
  createDrizzleUserAgreementAcceptanceRepository,
  createUserAgreementService,
  type UserAgreementService,
} from '@/modules/user-agreements'
import {
  createWordbookEntitlementService,
  type WordbookEntitlementService,
} from '@/modules/wordbook-entitlements/service'

let identityRuntime: ClientIdentityRuntime | null = null
export function getProductionClientStoreRuntime(): ClientStoreRuntime {
  const identity = getProductionClientIdentityRuntime()
  return {
    learnerIdentity: identity.service,
    purchases: getPurchaseService(),
    allowedH5Origin: identity.allowedH5Origin,
  }
}
let contentRuntime: ClientContentRuntime | null = null
let mediaRuntime: ClientMediaRuntime | null = null
let userAgreementService: UserAgreementService | null = null

function getProductionUserAgreementService(): UserAgreementService {
  userAgreementService ??= createUserAgreementService({
    repository: createDrizzleUserAgreementAcceptanceRepository(),
  })
  return userAgreementService
}

export function getProductionBuddyAssetRuntime(): BuddyAssetRuntime {
  const environment = getServerEnvironment()
  return {
    publicAssetOrigin: environment.CLIENT_API_ORIGIN ?? 'http://127.0.0.1:3100',
  }
}

export function getProductionClientIdentityRuntime(): ClientIdentityRuntime {
  if (identityRuntime) return identityRuntime
  const environment = getServerEnvironment()
  const qqProvider =
    environment.QQ_CONNECT_APP_ID &&
    environment.QQ_CONNECT_APP_KEY &&
    environment.QQ_OAUTH_CALLBACK_URL
      ? createQqProviderClient({
          appId: environment.QQ_CONNECT_APP_ID,
          appKey: environment.QQ_CONNECT_APP_KEY,
          callbackUrl: environment.QQ_OAUTH_CALLBACK_URL,
        })
      : null
  const service = createProductionLearnerIdentityService({
    qqAdapter: qqProvider?.identityAdapter,
  })
  const runtime: ClientIdentityRuntime = {
    service,
    avatars: createProductionLearnerAvatarService(service),
    userAgreements: getProductionUserAgreementService(),
    qqProvider,
    qqProviderCallbackUrl: environment.QQ_OAUTH_CALLBACK_URL ?? null,
    h5QqCallbackUrl: environment.CLIENT_H5_QQ_CALLBACK_URL ?? null,
    allowedH5Origin: environment.CLIENT_H5_ORIGIN,
    publicAssetOrigin: environment.CLIENT_API_ORIGIN ?? 'http://127.0.0.1:3100',
    secureCookies: environment.APP_ENV === 'staging' || environment.APP_ENV === 'production',
  }
  identityRuntime = runtime
  return runtime
}

export function getProductionClientContentRuntime(): ClientContentRuntime {
  if (contentRuntime) return contentRuntime
  const environment = getServerEnvironment()
  const identity = getProductionClientIdentityRuntime()
  contentRuntime = {
    releaseReader: createClientReleaseReader(environment.APP_ENV),
    learnerIdentity: identity.service,
    learningFacts: createProductionLearningFactsService({ learnerIdentity: identity.service }),
    wordbookAccess: getProductionWordbookEntitlementService(),
    allowedH5Origin: environment.CLIENT_H5_ORIGIN,
    publicAssetOrigin: environment.CLIENT_API_ORIGIN ?? 'http://127.0.0.1:3100',
  }
  return contentRuntime
}

let entitlementService: WordbookEntitlementService | null = null
function getProductionWordbookEntitlementService(): WordbookEntitlementService {
  entitlementService ??= createWordbookEntitlementService()
  return entitlementService
}

let entitlementRuntime: ClientEntitlementRuntime | null = null
export function getProductionClientEntitlementRuntime(): ClientEntitlementRuntime {
  if (entitlementRuntime) return entitlementRuntime
  const identity = getProductionClientIdentityRuntime()
  entitlementRuntime = {
    learnerIdentity: identity.service,
    entitlements: getProductionWordbookEntitlementService(),
    allowedH5Origin: identity.allowedH5Origin,
  }
  return entitlementRuntime
}

export function getProductionClientLearningRuntime(): ClientLearningRuntime {
  return { ...getProductionClientContentRuntime(), questionXpPreviews: readSessionXpPreviews }
}

let questionReportRuntime: ClientQuestionReportRuntime | null = null
export function getProductionClientQuestionReportRuntime(): ClientQuestionReportRuntime {
  if (questionReportRuntime) return questionReportRuntime
  const identity = getProductionClientIdentityRuntime()
  questionReportRuntime = {
    learnerIdentity: identity.service,
    questionReports: createQuestionReportService({
      repository: createDrizzleQuestionReportRepository(),
      learnerIdentity: identity.service,
    }),
    allowedH5Origin: getServerEnvironment().CLIENT_H5_ORIGIN,
  }
  return questionReportRuntime
}

let shareChallengeRuntime: ClientShareChallengeRuntime | null = null
export function getProductionClientShareChallengeRuntime(): ClientShareChallengeRuntime {
  if (shareChallengeRuntime) return shareChallengeRuntime
  const content = getProductionClientContentRuntime()
  shareChallengeRuntime = {
    learnerIdentity: content.learnerIdentity,
    shareChallenges: createShareChallengeService({
      repository: createDrizzleShareChallengeRepository(),
      learnerIdentity: getProductionClientIdentityRuntime().service,
      releaseReader: content.releaseReader,
      environment: getServerEnvironment().APP_ENV,
      shareImage: createShareImagePublisher({
        storage: () => getResourceStorageProvider('share_image'),
      }),
    }),
    allowedH5Origin: content.allowedH5Origin,
  }
  return shareChallengeRuntime
}

let cardReadingLikeRuntime: ClientCardReadingLikeRuntime | null = null
export function getProductionClientCardReadingLikeRuntime(): ClientCardReadingLikeRuntime {
  if (cardReadingLikeRuntime) return cardReadingLikeRuntime
  const content = getProductionClientContentRuntime()
  cardReadingLikeRuntime = {
    learnerIdentity: content.learnerIdentity,
    releaseReader: content.releaseReader,
    cardReadingLikes: createCardReadingLikeService({
      repository: createDrizzleCardReadingLikeRepository(),
      learnerIdentity: getProductionClientIdentityRuntime().service,
    }),
    allowedH5Origin: content.allowedH5Origin,
  }
  return cardReadingLikeRuntime
}

export function getProductionClientMediaRuntime(): ClientMediaRuntime {
  if (mediaRuntime) return mediaRuntime
  const environment = getServerEnvironment()
  const identity = getProductionClientIdentityRuntime()
  if (!environment.LEARNER_IDENTITY_SECRET_KEY) {
    throw new TypeError('LEARNER_IDENTITY_SECRET_KEY is required for Client media playback')
  }
  mediaRuntime = {
    learnerIdentity: identity.service,
    mediaPlayback: createMediaPlaybackService({
      environment: environment.APP_ENV,
      rateLimitDigestKey: environment.LEARNER_IDENTITY_SECRET_KEY,
      repository: createDrizzleAudioPlaybackRepository(),
    }),
    allowedH5Origin: environment.CLIENT_H5_ORIGIN,
  }
  return mediaRuntime
}

let rewardsRuntime: ClientRewardsRuntime | null = null
export function getProductionClientRewardsRuntime(): ClientRewardsRuntime {
  if (rewardsRuntime) return rewardsRuntime
  const environment = getServerEnvironment()
  const identity = getProductionClientIdentityRuntime()
  rewardsRuntime = {
    learnerIdentity: identity.service,
    rewards: createLearningRewardsService({ learnerIdentity: identity.service }),
    allowedH5Origin: environment.CLIENT_H5_ORIGIN,
    publicAssetOrigin: environment.CLIENT_API_ORIGIN ?? 'http://127.0.0.1:3100',
  }
  return rewardsRuntime
}

let legalRuntime: ClientLegalRuntime | null = null
export function getProductionClientLegalRuntime(): ClientLegalRuntime {
  if (legalRuntime) return legalRuntime
  const identity = getProductionClientIdentityRuntime()
  legalRuntime = {
    learnerIdentity: identity.service,
    userAgreements: getProductionUserAgreementService(),
    allowedH5Origin: identity.allowedH5Origin,
  }
  return legalRuntime
}
