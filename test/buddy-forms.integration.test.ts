import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { defineBuddyProgression } from '@/modules/learning-rewards/buddy-progression'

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
const progression = defineBuddyProgression({
  levels: [
    { level: 1, minimumXp: 0 },
    { level: 2, minimumXp: 10 },
    { level: 3, minimumXp: 20 },
  ],
  forms: [
    { buddyId: 'timi', formId: 'test-reading', requiredLevel: 2 },
    { buddyId: 'timi', formId: 'test-yellow', requiredLevel: 3 },
    { buddyId: 'timi', formId: 'test-missing-art', requiredLevel: 2 },
    { buddyId: 'robot', formId: 'test-reading', requiredLevel: 2 },
    { buddyId: 'strawberry', formId: 'test-reading', requiredLevel: 2 },
  ],
})
let accountId: string
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>
let repository: ReturnType<
  typeof import('@/modules/learning-facts/repository').createDrizzleLearningFactsRepository
>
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
    buddyProgression: progression,
    isBuddyFormAvailable: (_buddyId, formId) => formId !== 'test-missing-art',
    learnerIdentity: createLearnerIdentityService({
      repository: createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
    }),
  })
  repository = createDrizzleLearningFactsRepository()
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
    await migrator`delete from learner_accounts where id = ${accountId}`
  }
  await Promise.all([app.end(), migrator.end()])
})

async function grantXp(amount: number) {
  const sourceId = randomUUID()
  cleanupSourceIds.push(sourceId)
  await migrator`insert into learning_reward_transactions
    (account_id, unit, amount, reason, source_type, source_id, occurred_at)
    values (${accountId}, 'xp', ${amount}, 'questionHandledFirst', 'learningEvent', ${sourceId}, now())`
}

describe('buddy form mechanisms with test-only registration', () => {
  it('requires ownership and keeps base selection', async () => {
    await expect(rewards.getBuddyForms(accountId, 'timi')).rejects.toMatchObject({
      code: 'BUDDY_NOT_OWNED',
    })
    await rewards.claimFreeBuddy(accountId, 'timi', randomUUID())
    const state = await rewards.getBuddyForms(accountId, 'timi')
    expect(state).toMatchObject({ accountLevel: 1, selectedFormId: 'base' })
    expect(state.forms.find((f) => f.formId === 'base')).toMatchObject({ unlocked: true })
    await expect(
      rewards.selectBuddyForm(accountId, 'timi', 'test-reading', randomUUID()),
    ).rejects.toMatchObject({ code: 'BUDDY_FORM_LOCKED' })
    await expect(
      rewards.selectBuddyForm(accountId, 'timi', 'unknown', randomUUID()),
    ).rejects.toMatchObject({ code: 'BUDDY_FORM_NOT_AVAILABLE' })
  })
  it('unlocks at the exact threshold once under concurrent reads', async () => {
    await grantXp(9)
    expect(
      (await rewards.getBuddyForms(accountId, 'timi')).forms.find(
        (f) => f.formId === 'test-reading',
      )?.unlocked,
    ).toBe(false)
    await grantXp(1)
    const states = await Promise.all(
      Array.from({ length: 6 }, () => rewards.getBuddyForms(accountId, 'timi')),
    )
    expect(states[0]?.accountLevel).toBe(2)
    const grants =
      await app`select * from learning_buddy_form_unlocks where account_id=${accountId}`
    expect(grants).toHaveLength(2)
    expect(
      new Set(
        states.map((s) => s.forms.find((f) => f.formId === 'test-reading')?.unlockedAt?.getTime()),
      ).size,
    ).toBe(1)
    await expect(
      rewards.selectBuddyForm(accountId, 'timi', 'test-missing-art', randomUUID()),
    ).rejects.toMatchObject({ code: 'BUDDY_FORM_NOT_AVAILABLE' })
  })
  it('catches up late ownership and stores independent selections without points', async () => {
    // Existing free Sunny ownership remains valid after its catalog acquisition changes.
    await app`insert into learning_buddy_ownership(account_id,buddy_id,acquisition,acquired_at)
      values (${accountId},'robot','free',now())`
    expect(
      (await rewards.getBuddyForms(accountId, 'robot')).forms.find(
        (f) => f.formId === 'test-reading',
      )?.unlocked,
    ).toBe(true)
    const key = randomUUID()
    const selected = await rewards.selectBuddyForm(accountId, 'timi', 'test-reading', key)
    expect(selected.selectedFormId).toBe('test-reading')
    await rewards.selectBuddyForm(accountId, 'robot', 'test-reading', randomUUID())
    await rewards.selectBuddy(accountId, 'robot', randomUUID())
    expect(
      (await rewards.getBuddies(accountId)).owned.every((b) => b.selectedFormId === 'test-reading'),
    ).toBe(true)
    await rewards.selectBuddyForm(accountId, 'timi', 'base', randomUUID())
    expect(
      (await rewards.selectBuddyForm(accountId, 'timi', 'test-reading', key)).selectedFormId,
    ).toBe('base')
    await expect(rewards.selectBuddyForm(accountId, 'timi', 'base', key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    })
    expect((await rewards.getRewards(accountId)).pointsBalance).toBe(0)
    await grantXp(10)
    const higher = await rewards.getBuddyForms(accountId, 'timi')
    expect(higher.accountLevel).toBe(3)
    expect(higher.forms.find((form) => form.formId === 'test-yellow')?.unlocked).toBe(true)
  })
  it('catches up a paid buddy on acquisition and isolates other accounts', async () => {
    const sourceId = randomUUID()
    cleanupSourceIds.push(sourceId)
    await migrator`insert into learning_reward_transactions (account_id, unit, amount, reason, source_type, source_id, occurred_at)
      values (${accountId}, 'points', 1000, 'firstWordCompletion', 'wordCompletion', ${sourceId}, now())`
    const result = await rewards.redeemBuddy(accountId, 'strawberry', randomUUID())
    cleanupRedemptionIds.push(result.redemption.redemptionId)
    expect(
      (await rewards.getBuddyForms(accountId, 'strawberry')).forms.find(
        (f) => f.formId === 'test-reading',
      )?.unlocked,
    ).toBe(true)
    const [other] = await app<
      Array<{ id: string }>
    >`insert into learner_accounts default values returning id`
    if (!other) throw new Error('Missing account')
    try {
      await rewards.claimFreeBuddy(other.id, 'timi', randomUUID())
      expect(
        (await rewards.getBuddyForms(other.id, 'timi')).forms.find(
          (f) => f.formId === 'test-reading',
        )?.unlocked,
      ).toBe(false)
      expect(
        await app`select * from learning_buddy_form_unlocks where account_id=${other.id}`,
      ).toHaveLength(0)
    } finally {
      await migrator`delete from learning_idempotency_records where account_id=${other.id}`
      await migrator`delete from learning_buddy_selections where account_id=${other.id}`
      await migrator`delete from learning_buddy_ownership where account_id=${other.id}`
      await migrator`delete from learner_accounts where id=${other.id}`
    }
  })
  it('never retracts existing unlocks when rules change', async () => {
    const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
    const { createDrizzleLearnerAccountRepository, createLearnerIdentityService } = await import(
      '@/modules/learner-identity'
    )
    const changed = createLearningRewardsService({
      learnerIdentity: createLearnerIdentityService({
        repository: createDrizzleLearnerAccountRepository(),
        subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
      }),
      buddyProgression: defineBuddyProgression({
        levels: [
          { level: 1, minimumXp: 0 },
          { level: 2, minimumXp: 100 },
        ],
        forms: progression.forms.filter((f) => f.requiredLevel === 2),
      }),
      isBuddyFormAvailable: () => true,
    })
    expect((await changed.getBuddyForms(accountId, 'robot')).accountLevel).toBe(1)
    expect(
      (await changed.selectBuddyForm(accountId, 'robot', 'test-reading', randomUUID()))
        .selectedFormId,
    ).toBe('test-reading')
  })
  it('keeps the production registry base-only and removes grants on account closure', async () => {
    const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
    const { createDrizzleLearnerAccountRepository, createLearnerIdentityService } = await import(
      '@/modules/learner-identity'
    )
    const production = createLearningRewardsService({
      learnerIdentity: createLearnerIdentityService({
        repository: createDrizzleLearnerAccountRepository(),
        subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
      }),
    })
    const state = await production.getBuddyForms(accountId, 'timi')
    expect(state.accountLevel).toBe(1)
    expect(state.forms.map((f) => f.formId)).toEqual(['base'])
    await repository.anonymizeAccount(accountId)
    expect(await rewards.getBuddies(accountId)).toEqual({ currentBuddyId: null, owned: [] })
    expect(
      await app`select * from learning_buddy_form_unlocks where account_id=${accountId}`,
    ).toHaveLength(0)
  })
})
