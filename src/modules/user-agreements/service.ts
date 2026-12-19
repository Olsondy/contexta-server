import {
  currentUserAgreementVersion,
  loadCurrentUserAgreement,
  type UserAgreementDocument,
} from '@/modules/user-agreements/document'
import type {
  UserAgreementAcceptanceRepository,
  UserAgreementAcceptanceSource,
} from '@/modules/user-agreements/repository'

/** What `/me` reports about an account and the current User Agreement (ADR 0102). */
export type UserAgreementState = {
  currentVersion: string
  acceptedVersion: string | null
  acceptanceRequired: boolean
}

export type UserAgreementAcceptResult =
  | { status: 'accepted'; state: UserAgreementState }
  | { status: 'outdated'; currentVersion: string }

export type UserAgreementServiceDependencies = {
  repository: UserAgreementAcceptanceRepository
  currentVersion?: () => string
  document?: () => UserAgreementDocument
  now?: () => Date
}

export type UserAgreementService = {
  currentDocument(): UserAgreementDocument
  state(accountId: string): Promise<UserAgreementState>
  /** Records acceptance of `version` when it is still the current one; otherwise reports it. */
  accept(input: {
    accountId: string
    version: string
    source: UserAgreementAcceptanceSource
  }): Promise<UserAgreementAcceptResult>
}

export function createUserAgreementService(
  dependencies: UserAgreementServiceDependencies,
): UserAgreementService {
  const currentVersion = dependencies.currentVersion ?? (() => currentUserAgreementVersion)
  const document = dependencies.document ?? loadCurrentUserAgreement
  const now = dependencies.now ?? (() => new Date())

  async function state(accountId: string): Promise<UserAgreementState> {
    const version = currentVersion()
    const acceptance = await dependencies.repository.readAcceptance(accountId, version)
    return {
      currentVersion: version,
      acceptedVersion: acceptance.acceptedVersion ? version : acceptance.latestVersion,
      acceptanceRequired: !acceptance.acceptedVersion,
    }
  }

  return {
    currentDocument: document,
    state,
    async accept(input) {
      const version = currentVersion()
      if (input.version !== version) return { status: 'outdated', currentVersion: version }
      await dependencies.repository.recordAcceptance({
        accountId: input.accountId,
        version,
        source: input.source,
        at: now(),
      })
      return { status: 'accepted', state: await state(input.accountId) }
    },
  }
}
