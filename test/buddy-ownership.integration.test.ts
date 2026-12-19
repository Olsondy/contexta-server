import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type ClientRewardsRuntime,
  handleClaimFreeBuddy,
  handleRedeemBuddy,
} from '@/modules/client-api/reward-handlers'
import type { LearnerAccount } from '@/modules/learner-identity/contracts'
import { requestHash } from '@/modules/learning-facts/domain'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const host = required('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Buddy integration tests require local PostgreSQL')
}
function connectionUrl(role: string, password: string) {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = required('CONTEXTA_DATABASE_PORT')
  url.pathname = required('CONTEXTA_DATABASE_NAME')
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const appUrl = connectionUrl(required('CONTEXTA_APP_ROLE'), required('CONTEXTA_APP_PASSWORD'))
const migratorUrl = connectionUrl(
  required('CONTEXTA_MIGRATOR_ROLE'),
  required('CONTEXTA_MIGRATOR_PASSWORD'),
)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'buddy-integration-secret-at-least-32-characters'
const app = postgres(appUrl, { prepare: false })
const migrator = postgres(migratorUrl, { prepare: false })
let accountId: string
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>
let repository: ReturnType<
  typeof import('@/modules/learning-facts/repository').createDrizzleLearningFactsRepository
>
let originalStrawberry: { price_points: number; enabled: boolean; updated_at: Date } | undefined
const cleanupSourceIds: string[] = []
const cleanupRedemptionIds: string[] = []

beforeAll(async () => {
  const [account] = await app<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Failed to create learner account')
  accountId = account.id
  const [
    { createLearningRewardsService },
    { createDrizzleLearningFactsRepository },
    { createDrizzleLearnerAccountRepository, createLearnerIdentityService },
  ] = await Promise.all([
    import('@/modules/learning-rewards/service'),
    import('@/modules/learning-facts/repository'),
    import('@/modules/learner-identity'),
  ])
  rewards = createLearningRewardsService({
    learnerIdentity: createLearnerIdentityService({
      repository: createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
    }),
  })
  repository = createDrizzleLearningFactsRepository()
  ;[originalStrawberry] = await migrator<NonNullable<typeof originalStrawberry>[]>`
    select price_points, enabled, updated_at from learning_buddy_catalog where buddy_id = 'strawberry'
  `
})

afterAll(async () => {
  if (accountId) {
    if (cleanupSourceIds.length > 0 || cleanupRedemptionIds.length > 0) {
      await migrator`delete from learning_reward_transactions
        where source_id in ${migrator([...cleanupSourceIds, ...cleanupRedemptionIds])}`
    }
    if (cleanupRedemptionIds.length > 0) {
      await migrator`delete from learning_buddy_redemptions
        where id in ${migrator(cleanupRedemptionIds)}`
    }
    await migrator`delete from learning_idempotency_records where account_id = ${accountId}`
    await migrator`delete from learning_buddy_selections where account_id = ${accountId}`
    await migrator`delete from learning_buddy_ownership where account_id = ${accountId}`
    await migrator`delete from learning_reward_badges where account_id = ${accountId}`
    await migrator`delete from learner_accounts where id = ${accountId}`
  }
  if (originalStrawberry) {
    await migrator`update learning_buddy_catalog
      set price_points = ${originalStrawberry.price_points}, enabled = ${originalStrawberry.enabled},
        updated_at = ${originalStrawberry.updated_at} where buddy_id = 'strawberry'`
  } else {
    await migrator`delete from learning_buddy_catalog where buddy_id = 'strawberry'`
  }
  await Promise.all([app.end(), migrator.end()])
})

function httpRuntime(id: string): ClientRewardsRuntime {
  return {
    allowedH5Origin: 'https://h5.example.com',
    publicAssetOrigin: 'https://api.example.com',
    rewards,
    learnerIdentity: {
      async authenticateAccessToken() {
        return {
          account: { id, status: 'active' } as LearnerAccount,
          session: { accountId: id } as never,
        }
      },
    },
  }
}

function buddyRequest(path: string, body: unknown, key = randomUUID()) {
  return new Request(`https://api.example.com/api/v1/me/buddies/${path}`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer test',
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(body),
  })
}

async function badgeFacts(id: string) {
  return app<Array<{ badge_id: string; granted_at: Date }>>`
    select badge_id,granted_at from learning_reward_badges
    where account_id=${id} and badge_id='firstBuddyRedemption'
  `
}

async function fundedAccount() {
  const [account] = await app<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Missing medal account')
  await migrator`insert into learning_reward_transactions(account_id,unit,amount,reason,source_type,source_id,occurred_at)
    values(${account.id},'points',500,'firstWordCompletion','wordCompletion',${randomUUID()},now())`
  return account.id
}

async function removeFundedAccount(id: string) {
  await migrator`delete from learning_idempotency_records where account_id=${id}`
  await migrator`delete from learning_reward_transactions where account_id=${id}`
  await migrator`delete from learning_buddy_redemptions where account_id=${id}`
  await migrator`delete from learning_buddy_selections where account_id=${id}`
  await migrator`delete from learning_buddy_ownership where account_id=${id}`
  await migrator`delete from learning_reward_badges where account_id=${id}`
  await migrator`delete from learner_accounts where id=${id}`
}

describe('free buddy ownership', () => {
  it('claims only Timi, preserving the first selection without spending points', async () => {
    const catalog = await rewards.listBuddies(accountId)
    expect(catalog).toHaveLength(9)
    expect(catalog.filter((buddy) => buddy.acquisition === 'free')).toMatchObject([
      { id: 'timi', name: 'Timi', kind: 'animal', pricePoints: 0 },
    ])
    expect(catalog.find((buddy) => buddy.id === 'robot')).toMatchObject({
      name: 'Sunny',
      acquisition: 'redeem',
      pricePoints: 30,
    })
    expect(await rewards.getBuddies(accountId)).toEqual({ currentBuddyId: null, owned: [] })
    const key = randomUUID()
    const response = await handleClaimFreeBuddy(
      buddyRequest('claims', {}, key),
      httpRuntime(accountId),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ buddies: { currentBuddyId: 'timi' } })
    const first = await rewards.claimFreeBuddy(accountId, undefined, key)
    expect(first.buddies.currentBuddyId).toBe('timi')
    expect(first.buddies.owned.map((item) => item.buddyId)).toEqual(['timi'])
    expect(await rewards.claimFreeBuddy(accountId, 'timi', key)).toEqual(first)
    expect(await rewards.claimFreeBuddy(accountId, 'timi', randomUUID())).toEqual(first)
    for (const buddyId of ['robot', 'robot-free', 'strawberry']) {
      const rejected = await handleClaimFreeBuddy(
        buddyRequest('claims', { buddyId }),
        httpRuntime(accountId),
      )
      expect(rejected.status).toBe(404)
      expect(await rejected.json()).toMatchObject({
        code: 'BUDDY_NOT_AVAILABLE',
        requestId: expect.any(String),
      })
    }
    await expect(rewards.selectBuddy(accountId, 'strawberry', randomUUID())).rejects.toMatchObject({
      code: 'BUDDY_NOT_OWNED',
    })
    expect((await rewards.getRewards(accountId)).pointsBalance).toBe(0)
    expect(await badgeFacts(accountId)).toHaveLength(0)
  })

  it('redeems a paid buddy once at the accepted price and retains it after delisting', async () => {
    await migrator`insert into learning_buddy_catalog (buddy_id, price_points, enabled)
      values ('strawberry', 20, true) on conflict (buddy_id)
      do update set price_points = 20, enabled = true`
    await expect(
      rewards.redeemBuddy(accountId, 'strawberry', `insufficient-${randomUUID()}`),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_POINTS' })
    expect((await rewards.getBuddies(accountId)).owned).toHaveLength(1)
    expect(await badgeFacts(accountId)).toHaveLength(0)

    const sourceId = randomUUID()
    cleanupSourceIds.push(sourceId)
    await migrator`insert into learning_reward_transactions
      (account_id, unit, amount, reason, source_type, source_id, occurred_at)
      values (${accountId}, 'points', 100, 'firstWordCompletion', 'wordCompletion', ${sourceId}, now())`

    const key = `redeem-${randomUUID()}`
    const first = await rewards.redeemBuddy(accountId, 'strawberry', key)
    cleanupRedemptionIds.push(first.redemption.redemptionId)
    expect(first.redemption).toMatchObject({ buddyId: 'strawberry', pointsSpent: 20 })
    expect(first.pointsBalance).toBe(80)
    expect(first.buddies.currentBuddyId).toBe('timi')
    expect(first.buddies.owned.some((item) => item.buddyId === 'strawberry')).toBe(true)
    expect(first.badgesGranted).toEqual(['firstBuddyRedemption'])
    const firstBadge = await badgeFacts(accountId)
    expect(firstBadge).toHaveLength(1)

    await migrator`update learning_buddy_catalog
      set price_points = 25, enabled = false where buddy_id = 'strawberry'`
    expect(
      (await rewards.listBuddies(accountId)).find((item) => item.id === 'strawberry'),
    ).toMatchObject({
      pricePoints: 25,
      available: false,
    })
    expect(await rewards.redeemBuddy(accountId, 'strawberry', key)).toEqual({
      ...first,
      badgesGranted: [],
    })
    expect(await badgeFacts(accountId)).toEqual(firstBadge)
    await expect(rewards.redeemBuddy(accountId, 'strawberry', randomUUID())).rejects.toMatchObject({
      code: 'BUDDY_ALREADY_OWNED',
    })
    expect((await rewards.getRewards(accountId)).pointsBalance).toBe(80)
    expect(
      (await rewards.selectBuddy(accountId, 'strawberry', `select-${randomUUID()}`)).buddies
        .currentBuddyId,
    ).toBe('strawberry')
    await migrator`delete from learning_idempotency_records
      where account_id = ${accountId} and command = 'redeemBuddy' and idempotency_key = ${key}`
    expect((await rewards.redeemBuddy(accountId, 'strawberry', key)).redemption).toEqual(
      first.redemption,
    )
    expect((await rewards.redeemBuddy(accountId, 'strawberry', key)).badgesGranted).toEqual([])
    expect(await badgeFacts(accountId)).toEqual(firstBadge)
    await expect(rewards.redeemBuddy(accountId, 'happy-fox', key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    })
    const [debit] = await app<Array<{ amount: number; reason: string }>>`
      select amount, reason from learning_reward_transactions
      where source_id = ${first.redemption.redemptionId}
    `
    expect(debit).toEqual({ amount: -20, reason: 'buddyRedemption' })
  })

  it('replays a successful legacy second-key redemption without allowing new purchases', async () => {
    const [redemption] = await app<Array<{ idempotency_key: string }>>`
      select idempotency_key from learning_buddy_redemptions
      where account_id=${accountId} and buddy_id='strawberry'
    `
    if (!redemption) throw new Error('Missing original redemption')
    const first = await rewards.redeemBuddy(accountId, 'strawberry', redemption.idempotency_key)
    const legacyKey = randomUUID()
    // Before ADR 0100, a second key succeeded with the existing redemption and
    // persisted this command record. Preserve that exact pre-upgrade fact.
    await migrator`insert into learning_idempotency_records
      (account_id,command,idempotency_key,request_hash,response,created_at,expires_at)
      values (${accountId},'redeemBuddy',${legacyKey},${requestHash({ buddyId: 'strawberry' })},
        '{"accepted":true}'::jsonb,now(),now() + interval '7 days')`
    const snapshot = async () => ({
      ledger:
        await app`select * from learning_reward_transactions where account_id=${accountId} order by id`,
      redemptions:
        await app`select * from learning_buddy_redemptions where account_id=${accountId} order by id`,
      ownership:
        await app`select * from learning_buddy_ownership where account_id=${accountId} order by buddy_id`,
      commands:
        await app`select * from learning_idempotency_records where account_id=${accountId} order by id`,
    })
    const before = await snapshot()
    expect(await rewards.redeemBuddy(accountId, 'strawberry', legacyKey)).toEqual(first)
    await expect(rewards.redeemBuddy(accountId, 'robot', legacyKey)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    })
    await expect(rewards.redeemBuddy(accountId, 'strawberry', randomUUID())).rejects.toMatchObject({
      code: 'BUDDY_ALREADY_OWNED',
    })
    expect((await rewards.getRewards(accountId)).pointsBalance).toBe(first.pointsBalance)
    expect(await snapshot()).toEqual(before)

    await migrator`update learning_idempotency_records set expires_at=now() - interval '1 second'
      where account_id=${accountId} and idempotency_key=${legacyKey}`
    const expired = await snapshot()
    await expect(rewards.redeemBuddy(accountId, 'strawberry', legacyKey)).rejects.toMatchObject({
      code: 'BUDDY_ALREADY_OWNED',
    })
    expect(await snapshot()).toEqual(expired)
  })

  it('redeems Sunny at its fallback price, rejects owned buddies and honors catalog prices', async () => {
    const key = randomUUID()
    const response = await handleRedeemBuddy(
      buddyRequest('redemptions', { buddyId: 'robot' }, key),
      httpRuntime(accountId),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ badgesGranted: [] })
    const first = await rewards.redeemBuddy(accountId, 'robot', key)
    cleanupRedemptionIds.push(first.redemption.redemptionId)
    expect(first.redemption.pointsSpent).toBe(30)
    expect(first.pointsBalance).toBe(50)
    expect(first.badgesGranted).toEqual([])
    const before =
      await app`select * from learning_reward_transactions where account_id=${accountId} order by id`
    const ownership =
      await app`select * from learning_buddy_ownership where account_id=${accountId} order by buddy_id`
    const rejected = await handleRedeemBuddy(
      buddyRequest('redemptions', { buddyId: 'robot' }),
      httpRuntime(accountId),
    )
    expect(rejected.status).toBe(409)
    expect(await rejected.json()).toMatchObject({
      code: 'BUDDY_ALREADY_OWNED',
      requestId: expect.any(String),
    })
    expect((await rewards.getRewards(accountId)).pointsBalance).toBe(50)
    expect(
      await app`select * from learning_reward_transactions where account_id=${accountId} order by id`,
    ).toEqual(before)
    expect(
      await app`select * from learning_buddy_ownership where account_id=${accountId} order by buddy_id`,
    ).toEqual(ownership)
    expect(
      await app`select * from learning_buddy_redemptions where account_id=${accountId} and buddy_id='robot'`,
    ).toHaveLength(1)

    const [other] = await app<
      Array<{ id: string }>
    >`insert into learner_accounts default values returning id`
    if (!other) throw new Error('Missing account')
    try {
      await migrator`insert into learning_reward_transactions(account_id,unit,amount,reason,source_type,source_id,occurred_at)
        values (${other.id},'points',100,'firstWordCompletion','wordCompletion',${randomUUID()},now())`
      await migrator`insert into learning_buddy_catalog(buddy_id,price_points,enabled) values ('robot',35,true)`
      expect(
        (await rewards.listBuddies(other.id)).find((item) => item.id === 'robot')?.pricePoints,
      ).toBe(35)
      const concurrent = await Promise.allSettled([
        rewards.redeemBuddy(other.id, 'robot', randomUUID()),
        rewards.redeemBuddy(other.id, 'robot', randomUUID()),
      ])
      expect(concurrent.filter((result) => result.status === 'fulfilled')).toMatchObject([
        { value: { redemption: { pointsSpent: 35 }, pointsBalance: 65 } },
      ])
      expect(concurrent.filter((result) => result.status === 'rejected')).toMatchObject([
        { reason: { code: 'BUDDY_ALREADY_OWNED' } },
      ])
    } finally {
      await migrator`delete from learning_buddy_catalog where buddy_id='robot'`
      await migrator`delete from learning_idempotency_records where account_id=${other.id}`
      await migrator`delete from learning_reward_transactions where account_id=${other.id}`
      await migrator`delete from learning_buddy_redemptions where account_id=${other.id}`
      await migrator`delete from learning_buddy_selections where account_id=${other.id}`
      await migrator`delete from learning_buddy_ownership where account_id=${other.id}`
      await migrator`delete from learning_reward_badges where account_id=${other.id}`
      await migrator`delete from learner_accounts where id=${other.id}`
    }
  })

  it('never charges an account that claimed Sunny for free', async () => {
    const [other] = await app<
      Array<{ id: string }>
    >`insert into learner_accounts default values returning id`
    if (!other) throw new Error('Missing account')
    const acquiredAt = new Date('2026-09-01T01:02:03Z')
    try {
      await migrator`insert into learning_buddy_ownership(account_id,buddy_id,acquisition,acquired_at)
        values (${other.id},'robot','free',${acquiredAt})`
      await migrator`insert into learning_buddy_selections(account_id,current_buddy_id,updated_at)
        values (${other.id},'robot',${acquiredAt})`
      expect(await rewards.getBuddies(other.id)).toMatchObject({
        currentBuddyId: 'robot',
        owned: [{ buddyId: 'robot' }],
      })
      // Historical ownership alone is enough to reject redemption, even with zero points.
      const before = await app`select * from learning_buddy_ownership where account_id=${other.id}`
      const rejected = await handleRedeemBuddy(
        buddyRequest('redemptions', { buddyId: 'robot' }),
        httpRuntime(other.id),
      )
      expect(rejected.status).toBe(409)
      expect(await rejected.json()).toMatchObject({ code: 'BUDDY_ALREADY_OWNED' })
      expect(
        await app`select * from learning_buddy_ownership where account_id=${other.id}`,
      ).toEqual(before)
      expect(
        await app`select * from learning_buddy_redemptions where account_id=${other.id}`,
      ).toHaveLength(0)
      expect(
        await app`select * from learning_reward_transactions where account_id=${other.id}`,
      ).toHaveLength(0)
      expect(
        await app`select * from learning_idempotency_records where account_id=${other.id}`,
      ).toHaveLength(0)
    } finally {
      await migrator`delete from learning_buddy_selections where account_id=${other.id}`
      await migrator`delete from learning_buddy_ownership where account_id=${other.id}`
      await migrator`delete from learner_accounts where id=${other.id}`
    }
  })

  it('serializes concurrent purchases against the same point balance', async () => {
    const [account] = await app<Array<{ id: string }>>`
      insert into learner_accounts default values returning id
    `
    if (!account) throw new Error('Failed to create concurrent account')
    try {
      const sourceId = randomUUID()
      await migrator`insert into learning_reward_transactions
        (account_id, unit, amount, reason, source_type, source_id, occurred_at)
        values (${account.id}, 'points', 70, 'firstWordCompletion', 'wordCompletion', ${sourceId}, now())`
      const results = await Promise.allSettled([
        rewards.redeemBuddy(account.id, 'dalmatian', `dog-${randomUUID()}`),
        rewards.redeemBuddy(account.id, 'american-shorthair-cat', `cat-${randomUUID()}`),
      ])
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
      expect((await rewards.getRewards(account.id)).pointsBalance).toBeGreaterThanOrEqual(0)
    } finally {
      await migrator`delete from learning_idempotency_records where account_id = ${account.id}`
      await migrator`delete from learning_reward_transactions where account_id = ${account.id}`
      await migrator`delete from learning_buddy_redemptions where account_id = ${account.id}`
      await migrator`delete from learning_buddy_selections where account_id = ${account.id}`
      await migrator`delete from learning_buddy_ownership where account_id = ${account.id}`
      await migrator`delete from learning_reward_badges where account_id = ${account.id}`
      await migrator`delete from learner_accounts where id = ${account.id}`
    }
  })

  it('blocks disabled awards without backfilling a replay and preserves owned medal history', async () => {
    const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
    const [admin] = await app<Array<{ id: string }>>`
      select id from admin_users where role='admin' order by created_at limit 1
    `
    if (!admin) throw new Error('Missing badge administrator')
    const actor = { adminUserId: admin.id, role: 'admin' as const }
    const id = await fundedAccount()
    const key = randomUUID()
    try {
      await setBadgeEnabled(actor, 'firstBuddyRedemption', false)
      const disabled = await rewards.redeemBuddy(id, 'robot', key)
      expect(disabled.badgesGranted).toEqual([])
      expect(await badgeFacts(id)).toHaveLength(0)
      await setBadgeEnabled(actor, 'firstBuddyRedemption', true)
      await rewards.getRewards(id)
      expect((await rewards.redeemBuddy(id, 'robot', key)).badgesGranted).toEqual([])
      expect(await badgeFacts(id)).toHaveLength(0)
      const response = await handleRedeemBuddy(
        buddyRequest('redemptions', { buddyId: 'dalmatian' }),
        httpRuntime(id),
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ badgesGranted: ['firstBuddyRedemption'] })
      const granted = await badgeFacts(id)
      expect(granted).toHaveLength(1)
      await setBadgeEnabled(actor, 'firstBuddyRedemption', false)
      expect((await rewards.redeemBuddy(id, 'robot', key)).badgesGranted).toEqual([])
      expect(
        (await rewards.redeemBuddy(id, 'american-shorthair-cat', randomUUID())).badgesGranted,
      ).toEqual([])
      expect(await badgeFacts(id)).toEqual(granted)
    } finally {
      await setBadgeEnabled(actor, 'firstBuddyRedemption', true)
      await removeFundedAccount(id)
    }
  })

  it('grants one medal across concurrent successful paid redemptions', async () => {
    const id = await fundedAccount()
    try {
      const results = await Promise.all([
        rewards.redeemBuddy(id, 'robot', randomUUID()),
        rewards.redeemBuddy(id, 'dalmatian', randomUUID()),
      ])
      expect(results.flatMap((result) => result.badgesGranted)).toEqual(['firstBuddyRedemption'])
      expect(await badgeFacts(id)).toHaveLength(1)
      expect(
        await app`select 1 from learning_buddy_redemptions where account_id=${id}`,
      ).toHaveLength(2)
    } finally {
      await removeFundedAccount(id)
    }
  })

  it('rolls back the medal, debit and ownership if the command cannot commit, then retries once', async () => {
    const id = await fundedAccount()
    const key = randomUUID()
    await migrator.unsafe(`create function reject_buddy_badge_command() returns trigger language plpgsql as $$
      begin if NEW.account_id='${id}'::uuid and NEW.command='redeemBuddy' then
      raise exception 'Buddy command failure probe'; end if; return NEW; end $$`)
    await migrator.unsafe(
      'create trigger reject_buddy_badge_command before insert on learning_idempotency_records for each row execute function reject_buddy_badge_command()',
    )
    try {
      await expect(rewards.redeemBuddy(id, 'robot', key)).rejects.toMatchObject({
        cause: { message: 'Buddy command failure probe' },
      })
      expect(await badgeFacts(id)).toHaveLength(0)
      expect(
        await app`select 1 from learning_buddy_redemptions where account_id=${id}`,
      ).toHaveLength(0)
      expect((await rewards.getBuddies(id)).owned).toEqual([])
      expect((await rewards.getRewards(id)).pointsBalance).toBe(500)
    } finally {
      await migrator.unsafe(
        'drop trigger reject_buddy_badge_command on learning_idempotency_records',
      )
      await migrator.unsafe('drop function reject_buddy_badge_command()')
    }
    try {
      const retried = await rewards.redeemBuddy(id, 'robot', key)
      expect(retried.badgesGranted).toEqual(['firstBuddyRedemption'])
      expect((await rewards.redeemBuddy(id, 'robot', key)).badgesGranted).toEqual([])
      expect(await badgeFacts(id)).toHaveLength(1)
    } finally {
      await removeFundedAccount(id)
    }
  })

  it('removes buddy ownership and selection during account anonymization', async () => {
    await repository.anonymizeAccount(accountId)
    expect(await rewards.getBuddies(accountId)).toEqual({ currentBuddyId: null, owned: [] })
  })
})
