import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

process.env.BETTER_AUTH_SECRET ??= 'user-agreement-integration-secret-at-least-32-characters'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 2, prepare: false })

type Agreements = typeof import('@/modules/user-agreements')
let agreements: Agreements
const accounts: string[] = []

async function createAccount() {
  const [account] = await sql<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Failed to create learner account')
  accounts.push(account.id)
  return account.id
}

beforeAll(async () => {
  agreements = await import('@/modules/user-agreements')
})

afterAll(async () => {
  if (accounts.length > 0) {
    await sql`delete from user_agreement_acceptances where account_id = any(${accounts})`
    await sql`delete from learner_accounts where id = any(${accounts})`
  }
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('User Agreement acceptances (ADR 0102)', () => {
  it('records each version once, reports the latest and asks again after a new version', async () => {
    const accountId = await createAccount()
    const repository = agreements.createDrizzleUserAgreementAcceptanceRepository()
    let version = '2026-11-27'
    let clock = new Date('2026-11-28T00:00:00.000Z')
    const service = agreements.createUserAgreementService({
      repository,
      currentVersion: () => version,
      now: () => clock,
    })

    expect(await service.state(accountId)).toEqual({
      currentVersion: '2026-11-27',
      acceptedVersion: null,
      acceptanceRequired: true,
    })
    await service.accept({ accountId, version: '2026-11-27', source: 'login' })
    await service.accept({ accountId, version: '2026-11-27', source: 'prompt' })
    const rows = await sql`
      select version, source from user_agreement_acceptances where account_id = ${accountId}
    `
    expect(rows).toEqual([{ version: '2026-11-27', source: 'login' }])
    expect((await service.state(accountId)).acceptanceRequired).toBe(false)

    version = '2027-03-01'
    expect(await service.state(accountId)).toEqual({
      currentVersion: '2027-03-01',
      acceptedVersion: '2026-11-27',
      acceptanceRequired: true,
    })
    expect(await service.accept({ accountId, version: '2026-11-27', source: 'prompt' })).toEqual({
      status: 'outdated',
      currentVersion: '2027-03-01',
    })

    clock = new Date('2027-03-02T00:00:00.000Z')
    await service.accept({ accountId, version: '2027-03-01', source: 'prompt' })
    expect(await service.state(accountId)).toEqual({
      currentVersion: '2027-03-01',
      acceptedVersion: '2027-03-01',
      acceptanceRequired: false,
    })
  })

  it('deletes the account acceptances through the closure participant', async () => {
    const accountId = await createAccount()
    const other = await createAccount()
    const repository = agreements.createDrizzleUserAgreementAcceptanceRepository()
    const at = new Date('2026-11-28T00:00:00.000Z')
    await repository.recordAcceptance({ accountId, version: '2026-11-27', source: 'prompt', at })
    await repository.recordAcceptance({
      accountId: other,
      version: '2026-11-27',
      source: 'prompt',
      at,
    })

    const participant = agreements.createUserAgreementClosureParticipant(repository)
    await participant.finalize({ closureRequestId: 'closure-1', accountId })
    await participant.finalize({ closureRequestId: 'closure-1', accountId })

    const remaining = await sql<Array<{ account_id: string }>>`
      select account_id from user_agreement_acceptances where account_id = any(${[accountId, other]})
    `
    expect(remaining.map((row) => row.account_id)).toEqual([other])
  })

  it('rejects a malformed version or source at the database', async () => {
    const accountId = await createAccount()
    await expect(
      sql`insert into user_agreement_acceptances (account_id, version, source) values (${accountId}, 'latest', 'prompt')`,
    ).rejects.toThrow()
    await expect(
      sql`insert into user_agreement_acceptances (account_id, version, source) values (${accountId}, '2026-11-27', 'admin')`,
    ).rejects.toThrow()
  })
})
