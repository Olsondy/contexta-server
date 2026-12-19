import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const host = required('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Daily goal integration tests require local PostgreSQL')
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
process.env.BETTER_AUTH_SECRET ??= 'daily-goal-integration-secret-at-least-32-characters'
const app = postgres(appUrl, { prepare: false })
const migrator = postgres(migratorUrl, { prepare: false })
const accountIds: string[] = []
let accountId: string
let at = new Date('2026-09-29T08:00:00.000Z')
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>
let facts: ReturnType<typeof import('@/modules/learning-facts/service').createLearningFactsService>
let repository: ReturnType<
  typeof import('@/modules/learning-facts/repository').createDrizzleLearningFactsRepository
>

beforeAll(async () => {
  const [
    { createLearningRewardsService },
    { createDrizzleLearningFactsRepository },
    { createLearningFactsService },
    { createLearningReleaseReader },
    { createDrizzleLearnerAccountRepository, createLearnerIdentityService },
  ] = await Promise.all([
    import('@/modules/learning-rewards/service'),
    import('@/modules/learning-facts/repository'),
    import('@/modules/learning-facts/service'),
    import('@/modules/content/release/learning-reader'),
    import('@/modules/learner-identity'),
  ])
  const learnerIdentity = createLearnerIdentityService({
    repository: createDrizzleLearnerAccountRepository(),
    subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
  })
  repository = createDrizzleLearningFactsRepository()
  rewards = createLearningRewardsService({ learnerIdentity, now: () => at })
  facts = createLearningFactsService({
    repository,
    releaseReader: createLearningReleaseReader('local'),
    learnerIdentity,
    now: () => at,
  })
})

beforeEach(async () => {
  const [account] = await app<
    Array<{ id: string }>
  >`insert into learner_accounts default values returning id`
  if (!account) throw new Error('Failed to create learner account')
  accountId = account.id
  accountIds.push(accountId)
  at = new Date('2026-09-29T08:00:00.000Z')
})

afterAll(async () => {
  for (const id of accountIds) {
    await migrator`delete from learning_idempotency_records where account_id = ${id}`
    await migrator`delete from learning_daily_goal_history where account_id = ${id}`
    await migrator`delete from learning_daily_goals where account_id = ${id}`
    await migrator`delete from learning_daily_question_claims where account_id = ${id}`
    await migrator`delete from learner_accounts where id = ${id}`
  }
  await Promise.all([app.end(), migrator.end()])
})

async function handled(date: string, count: number, owner = accountId) {
  for (let index = 0; index < count; index++) {
    await app`insert into learning_daily_question_claims (account_id, question_id, activity_date, first_event_id)
      values (${owner}, ${randomUUID()}, ${date}, ${randomUUID()})`
  }
}

async function statistics() {
  return facts.getSevenDayNewWordStatistics({ accountId })
}

describe('daily goal history and seven-day question statistics', () => {
  it('returns null without recorded goals and shares question counts with rewards', async () => {
    await handled('2026-09-29', 3)
    await handled('2026-09-28', 2)
    await handled('2026-09-22', 9)
    const result = await statistics()
    expect(result.days).toHaveLength(7)
    expect(result.days[0]?.date).toBe('2026-09-23')
    expect(result).toMatchObject({
      totalNewWordCount: 0,
      totalHandledQuestionCount: 5,
      goalReachedDayCount: 0,
    })
    expect(result.days.every((day) => day.goalReached === null)).toBe(true)
    expect(result.days.reduce((sum, day) => sum + day.handledQuestionCount, 0)).toBe(5)
    expect(result.days.at(-1)?.handledQuestionCount).toBe(
      (await rewards.getRewards(accountId)).daily.handledQuestionCount,
    )
  })

  it('uses the last goal before each Shanghai day ends and carries it across idle days', async () => {
    at = new Date('2026-09-20T08:00:00.000Z')
    await rewards.setDailyGoal(accountId, 5, randomUUID())
    await handled('2026-09-23', 5)
    await handled('2026-09-24', 4)
    at = new Date('2026-09-25T15:59:59.999Z')
    await rewards.setDailyGoal(accountId, 10, randomUUID())
    await handled('2026-09-25', 5)
    at = new Date('2026-09-25T16:00:00.000Z')
    await rewards.setDailyGoal(accountId, 3, randomUUID())
    await handled('2026-09-26', 3)
    at = new Date('2026-09-27T08:00:00.000Z')
    await rewards.setDailyGoal(accountId, null, randomUUID())
    at = new Date('2026-09-29T08:00:00.000Z')
    const result = await statistics()
    expect(result.days.map((day) => day.goalReached)).toEqual([
      true,
      false,
      false,
      true,
      null,
      null,
      null,
    ])
    expect(result.goalReachedDayCount).toBe(2)
    expect(result.totalHandledQuestionCount).toBe(17)
  })

  it('updates today after lowering or disabling the goal without rewriting past dates', async () => {
    at = new Date('2026-09-28T08:00:00.000Z')
    await rewards.setDailyGoal(accountId, 10, randomUUID())
    await handled('2026-09-28', 5)
    at = new Date('2026-09-29T08:00:00.000Z')
    await handled('2026-09-29', 5)
    expect((await statistics()).days.at(-1)?.goalReached).toBe(false)
    await rewards.setDailyGoal(accountId, 5, randomUUID())
    expect((await statistics()).days.at(-1)?.goalReached).toBe(true)
    await rewards.setDailyGoal(accountId, null, randomUUID())
    const closed = await statistics()
    expect(closed.days.at(-1)?.goalReached).toBe(null)
    expect(closed.days.at(-2)?.goalReached).toBe(false)
    expect(closed.totalHandledQuestionCount).toBe(10)
    expect((await rewards.getRewards(accountId)).xpTotal).toBe(0)
  })

  it('orders same-timestamp changes and keeps idempotent replays from restoring old goals', async () => {
    await handled('2026-09-29', 5)
    const key = randomUUID()
    await rewards.setDailyGoal(accountId, 10, key)
    await rewards.setDailyGoal(accountId, 5, randomUUID())
    const replay = await rewards.setDailyGoal(accountId, 10, key)
    expect(replay.daily.goalQuestionCount).toBe(5)
    expect((await statistics()).days.at(-1)?.goalReached).toBe(true)
    await expect(rewards.setDailyGoal(accountId, 4, key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
    })
    const history =
      await app`select question_count from learning_daily_goal_history where account_id = ${accountId} order by id`
    expect(history.map((row) => row.question_count)).toEqual([10, 5])
  })

  it('does not use changes after the read time and isolates other accounts', async () => {
    await handled('2026-09-29', 5)
    await rewards.setDailyGoal(accountId, 10, randomUUID())
    at = new Date('2026-09-29T10:00:00.000Z')
    await rewards.setDailyGoal(accountId, 5, randomUUID())
    at = new Date('2026-09-29T09:00:00.000Z')
    expect((await statistics()).days.at(-1)?.goalReached).toBe(false)
    const [other] = await app<
      Array<{ id: string }>
    >`insert into learner_accounts default values returning id`
    if (!other) throw new Error('Missing isolated fixture')
    accountIds.push(other.id)
    await handled('2026-09-29', 12, other.id)
    expect((await statistics()).totalHandledQuestionCount).toBe(5)
  })

  it('rolls back history with failed projection writes and removes it during account closure', async () => {
    await rewards.setDailyGoal(accountId, 5, randomUUID())
    // A transaction failure after the append must not leave history ahead of the current goal.
    const trigger = 'daily_goal_test_failure'
    try {
      await migrator.unsafe(
        `create function ${trigger}() returns trigger language plpgsql as $$ begin if NEW.account_id = '${accountId}'::uuid then raise exception 'test goal write failure'; end if; return NEW; end $$`,
      )
      await migrator.unsafe(
        `create trigger ${trigger} before update on learning_daily_goals for each row execute function ${trigger}()`,
      )
      await expect(rewards.setDailyGoal(accountId, 8, randomUUID())).rejects.toThrow()
      expect((await rewards.getRewards(accountId)).daily.goalQuestionCount).toBe(5)
      const history =
        await app`select question_count from learning_daily_goal_history where account_id = ${accountId}`
      expect(history.map((row) => row.question_count)).toEqual([5])
    } finally {
      await migrator.unsafe(`drop trigger if exists ${trigger} on learning_daily_goals`)
      await migrator.unsafe(`drop function if exists ${trigger}()`)
    }
    await repository.anonymizeAccount(accountId)
    await repository.anonymizeAccount(accountId)
    expect(
      await app`select id from learning_daily_goal_history where account_id = ${accountId}`,
    ).toHaveLength(0)
    expect(
      await app`select account_id from learning_daily_goals where account_id = ${accountId}`,
    ).toHaveLength(0)
  })
})
