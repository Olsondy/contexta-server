import { createLearningReleaseReader } from '@/modules/content/release/learning-reader'
import {
  registerReleaseActivationParticipant,
  registerReleaseRevocationParticipant,
} from '@/modules/content/release/service'
import {
  createProductionLearnerIdentityService,
  type LearnerIdentityService,
} from '@/modules/learner-identity'
import {
  createLearningFactsActivitySummaryReader,
  createLearningFactsClosureParticipant,
  createLearningFactsReleaseActivationParticipant,
  createLearningFactsReleaseRevocationParticipant,
} from '@/modules/learning-facts/adapters'
import type { LearningFactsService } from '@/modules/learning-facts/contracts'
import { createDrizzleLearningFactsRepository } from '@/modules/learning-facts/repository'
import { createLearningFactsService } from '@/modules/learning-facts/service'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'

export type ProductionLearningFactsServiceOptions = {
  learnerIdentity?: Pick<LearnerIdentityService, 'requireCapability'>
}

export function createProductionLearningFactsService(
  options: ProductionLearningFactsServiceOptions = {},
): LearningFactsService {
  const repository = createDrizzleLearningFactsRepository()
  return createLearningFactsService({
    repository,
    releaseReader: createLearningReleaseReader(),
    learnerIdentity: options.learnerIdentity ?? createProductionLearnerIdentityService(),
    wordbookAccess: createWordbookEntitlementService(),
  })
}

export function registerProductionLearningFactsReleaseParticipants(): void {
  const repository = createDrizzleLearningFactsRepository()
  registerReleaseActivationParticipant(createLearningFactsReleaseActivationParticipant(repository))
  registerReleaseRevocationParticipant(createLearningFactsReleaseRevocationParticipant(repository))
}

export function productionLearningFactsIdentityAdapters() {
  const repository = createDrizzleLearningFactsRepository()
  return {
    activitySummaryReader: createLearningFactsActivitySummaryReader(repository),
    closureParticipants: [createLearningFactsClosureParticipant(repository)],
  }
}
