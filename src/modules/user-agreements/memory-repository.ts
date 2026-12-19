import type {
  UserAgreementAcceptanceRepository,
  UserAgreementAcceptanceSource,
} from '@/modules/user-agreements/repository'

/** Process-local acceptances for tests and fixtures; never wired into production. */
export function createInMemoryUserAgreementAcceptanceRepository(): UserAgreementAcceptanceRepository & {
  rows: { accountId: string; version: string; source: UserAgreementAcceptanceSource; at: Date }[]
} {
  const rows: {
    accountId: string
    version: string
    source: UserAgreementAcceptanceSource
    at: Date
  }[] = []
  return {
    rows,
    async readAcceptance(accountId, version) {
      const own = rows.filter((row) => row.accountId === accountId)
      const latest = own.reduce<(typeof own)[number] | null>(
        (best, row) => (!best || row.at >= best.at ? row : best),
        null,
      )
      return {
        latestVersion: latest?.version ?? null,
        acceptedVersion: own.some((row) => row.version === version),
      }
    },
    async recordAcceptance(input) {
      if (rows.some((row) => row.accountId === input.accountId && row.version === input.version)) {
        return
      }
      rows.push({ ...input })
    },
    async deleteAccountAcceptances(accountId) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (rows[index]?.accountId === accountId) rows.splice(index, 1)
      }
    },
  }
}
