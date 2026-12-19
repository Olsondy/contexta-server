import { getServerEnvironment } from '@/config/env'
import { createCardReadingLikeClosureParticipant } from '@/modules/card-reading-likes/adapters'
import { createDrizzleCardReadingLikeRepository } from '@/modules/card-reading-likes/repository'
import { processLearnerAvatarImage } from '@/modules/learner-identity/avatar-image'
import { createDrizzleLearnerAvatarRepository } from '@/modules/learner-identity/avatar-repository'
import {
  createLearnerAvatarClosureParticipant,
  createLearnerAvatarService,
  type LearnerAvatarService,
} from '@/modules/learner-identity/avatar-service'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type {
  LearnerActivitySummaryReader,
  LearnerIdentityService,
} from '@/modules/learner-identity/contracts'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import { getIpRegionResolver } from '@/modules/learner-identity/ip-region-resolver'
import {
  createQqProviderClient,
  createWechatProviderAdapters,
} from '@/modules/learner-identity/production-provider-adapters'
import type {
  QqIdentityAdapter,
  WechatIdentityAdapter,
  WechatPhoneAdapter,
} from '@/modules/learner-identity/provider-adapters'
import { createDrizzleLearnerAccountRepository } from '@/modules/learner-identity/repository'
import { createLearnerIdentityService } from '@/modules/learner-identity/service'
import {
  createLearningFactsActivitySummaryReader,
  createLearningFactsClosureParticipant,
} from '@/modules/learning-facts/adapters'
import { createDrizzleLearningFactsRepository } from '@/modules/learning-facts/repository'
import { createPurchaseClosureParticipant } from '@/modules/purchases/closure'
import { createQuestionReportClosureParticipant } from '@/modules/question-reports/adapters'
import { createDrizzleQuestionReportRepository } from '@/modules/question-reports/repository'
import { createShareChallengeClosureParticipant } from '@/modules/share-challenges/adapters'
import { createDrizzleShareChallengeRepository } from '@/modules/share-challenges/repository'
import { getAvatarUploadLimit } from '@/modules/system-parameters/service'
import { createUserAgreementClosureParticipant } from '@/modules/user-agreements/adapters'
import { createDrizzleUserAgreementAcceptanceRepository } from '@/modules/user-agreements/repository'
import { createWordbookEntitlementClosureParticipant } from '@/modules/wordbook-entitlements/service'

export type ProductionLearnerIdentityServiceOptions = {
  wechatAdapter?: WechatIdentityAdapter
  qqAdapter?: QqIdentityAdapter
  wechatPhoneAdapter?: WechatPhoneAdapter
  activitySummaryReader?: LearnerActivitySummaryReader
  closureParticipants?: readonly ClosureParticipant[]
}

export function createProductionLearnerIdentityService(
  options: ProductionLearnerIdentityServiceOptions = {},
): LearnerIdentityService {
  const environment = getServerEnvironment()
  const subjectDigestKey = requireSubjectDigestKey()
  const wechat =
    environment.WECHAT_MINI_APP_ID && environment.WECHAT_MINI_APP_SECRET
      ? createWechatProviderAdapters({
          appId: environment.WECHAT_MINI_APP_ID,
          appSecret: environment.WECHAT_MINI_APP_SECRET,
        })
      : null
  const qq =
    environment.QQ_CONNECT_APP_ID &&
    environment.QQ_CONNECT_APP_KEY &&
    environment.QQ_OAUTH_CALLBACK_URL
      ? createQqProviderClient({
          appId: environment.QQ_CONNECT_APP_ID,
          appKey: environment.QQ_CONNECT_APP_KEY,
          callbackUrl: environment.QQ_OAUTH_CALLBACK_URL,
        })
      : null
  const learningFactsRepository = createDrizzleLearningFactsRepository()
  return createLearnerIdentityService({
    repository: createDrizzleLearnerAccountRepository(),
    subjectDigestKey,
    activitySummaryReader:
      options.activitySummaryReader ??
      createLearningFactsActivitySummaryReader(learningFactsRepository),
    closureParticipants: options.closureParticipants ?? [
      createLearningFactsClosureParticipant(learningFactsRepository),
      createLearnerAvatarClosureParticipant({
        repository: createDrizzleLearnerAvatarRepository(),
      }),
      createQuestionReportClosureParticipant(createDrizzleQuestionReportRepository()),
      createCardReadingLikeClosureParticipant(createDrizzleCardReadingLikeRepository()),
      createUserAgreementClosureParticipant(createDrizzleUserAgreementAcceptanceRepository()),
      createPurchaseClosureParticipant(),
      createWordbookEntitlementClosureParticipant(),
      createShareChallengeClosureParticipant(createDrizzleShareChallengeRepository()),
    ],
    wechatAdapter: options.wechatAdapter ?? wechat?.identityAdapter,
    wechatPhoneAdapter: options.wechatPhoneAdapter ?? wechat?.phoneAdapter,
    qqAdapter: options.qqAdapter ?? qq?.identityAdapter,
    ipRegionResolver: getIpRegionResolver(environment.IP_REGION_DATA_DIR),
  })
}

function requireSubjectDigestKey(): string {
  const subjectDigestKey = getServerEnvironment().LEARNER_IDENTITY_SECRET_KEY
  if (!subjectDigestKey) {
    throw new LearnerIdentityError('系统尚未配置学习者身份保护密钥', 'INVALID_INPUT')
  }
  return subjectDigestKey
}

export function createProductionLearnerAvatarService(
  identity: LearnerIdentityService = createProductionLearnerIdentityService(),
): LearnerAvatarService {
  return createLearnerAvatarService({
    identity,
    repository: createDrizzleLearnerAvatarRepository(),
    credentialKey: requireSubjectDigestKey(),
    processImage: processLearnerAvatarImage,
    uploadsEnabled: getServerEnvironment().LEARNER_AVATAR_UPLOAD_ENABLED,
    getDailyUploadLimit: getAvatarUploadLimit,
  })
}
