import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/db/client'
import { createDrizzleLearningFactsRepository } from '@/modules/learning-facts/repository'
import {
  listGoalConfiguration,
  mutateGoalConfiguration,
} from '@/modules/learning-rewards/admin-goal-service'
import { defaultGoalMapping } from '@/modules/learning-rewards/goal-plan-definition'
import { goalConfiguration } from '@/modules/learning-rewards/goal-plan-repository'
import { createLearningRewardsService } from '@/modules/learning-rewards/service'

const { DATABASE_URL, CONTEXTA_MIGRATOR_ROLE, CONTEXTA_MIGRATOR_PASSWORD } = process.env
if (!DATABASE_URL || !CONTEXTA_MIGRATOR_ROLE || !CONTEXTA_MIGRATOR_PASSWORD)
  throw new Error('Test database credentials missing')
const app = postgres(DATABASE_URL, { max: 2, prepare: false })
const url = new URL(DATABASE_URL)
url.username = CONTEXTA_MIGRATOR_ROLE
url.password = CONTEXTA_MIGRATOR_PASSWORD
const admin = postgres(url.toString(), { max: 1, prepare: false })
let at = new Date('2026-10-17T04:00:00Z')
const rewards = createLearningRewardsService({
  learnerIdentity: {
    async requireCapability() {
      return undefined as never
    },
  },
  now: () => at,
})
const accounts: string[] = []
let adminId: string
let original: Awaited<ReturnType<typeof listGoalConfiguration>>
const actor = () => ({ adminUserId: adminId, role: 'admin' as const })
async function account(required = false) {
  const [a] =
    await app`insert into learner_accounts(goal_onboarding) values(${required ? 'required' : 'exempt'}) returning id`
  if (!a) throw new Error('Account insert failed')
  accounts.push(a.id)
  return a.id as string
}
beforeAll(async () => {
  const [a] = await app`select id from admin_users where role='admin' limit 1`
  if (!a) throw new Error('Test administrator missing')
  adminId = a.id
  original = await listGoalConfiguration(actor())
})
afterAll(async () => {
  for (const id of accounts) {
    await createDrizzleLearningFactsRepository().anonymizeAccount(id)
    await admin`delete from learner_accounts where id=${id}`
  }
  await admin.begin(async (tx) => {
    await tx`delete from learning_goal_configuration`
    await tx`delete from learning_goal_presets`
    for (const p of original.presets) await tx`insert into learning_goal_presets ${tx(p)}`
    await tx`insert into learning_goal_configuration(id,mapping,revision) values(1,${tx.json(original.mapping)},${original.revision})`
  })
  await Promise.all([app.end(), admin.end()])
})
describe('goal plans in PostgreSQL', () => {
  it('reads the database business timezone when the process uses a different timezone', async () => {
    const id = await account(true)
    const script = `
      (async () => {
        const { initializeBusinessCalendarRuntime } = await import('./src/modules/business-calendar/runtime')
        const { createGoalPlanService } = await import('./src/modules/learning-rewards/goal-plan-service')
        const { sql } = await import('./src/db/client')
        try {
          await initializeBusinessCalendarRuntime()
          const service = createGoalPlanService({ learnerIdentity: { requireCapability: async () => undefined } })
          const result = await service.getGoalPlan(${JSON.stringify(id)})
          console.log(JSON.stringify({ timezone: result.goalPlan.timezone, days: result.history.length }))
        } finally { await sql.end() }
      })().catch((error) => { console.error(error); process.exitCode = 1 })
    `
    const output = execFileSync('pnpm', ['exec', 'tsx', '-e', script], {
      env: { ...process.env, TZ: 'Asia/Singapore' },
      encoding: 'utf8',
    })
    expect(JSON.parse(output.trim())).toEqual({ timezone: 'Asia/Shanghai', days: 7 })
  }, 20_000)
  it('restores missing configuration without overwriting existing presets', async () => {
    const rollback = new Error('rollback test transaction')
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`delete from learning_goal_configuration`)
        await tx.execute(
          sql`update learning_goal_presets set name = '自定义套组' where id = ${defaultGoalMapping[0]}`,
        )
        const config = await goalConfiguration(tx)
        expect(config.mapping).toEqual(defaultGoalMapping)
        const [preset] = await tx.execute<{ name: string }>(
          sql`select name from learning_goal_presets where id = ${defaultGoalMapping[0]}`,
        )
        expect(preset?.name).toBe('自定义套组')
        throw rollback
      }),
    ).rejects.toBe(rollback)
  })
  it('preserves legacy exemptions, marks new accounts required and atomically saves both answers', async () => {
    const legacy = await account(),
      fresh = await account(true)
    expect((await rewards.getGoalPlan(legacy)).goalPlan).toMatchObject({
      onboarding: 'exempt',
      mode: 'legacy',
    })
    expect((await rewards.getGoalPlan(fresh)).goalPlan.onboarding).toBe('required')
    const key = randomUUID()
    await expect(
      rewards.submitGoalAnswers(fresh, { schedule: 'Z', intensity: 'A' }, key),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await rewards.getGoalPlan(fresh)).goalPlan.onboarding).toBe('required')
    expect(
      (await rewards.submitGoalAnswers(fresh, { schedule: 'B', intensity: 'C' }, key)).goalPlan,
    ).toMatchObject({ onboarding: 'completed', targets: { minutes: 25, questions: 18, words: 5 } })
    await rewards.updateGoalPlan(
      fresh,
      { targets: { minutes: 2, questions: 3, words: 4 }, enabled: false },
      randomUUID(),
    )
    expect(
      await rewards.submitGoalAnswers(fresh, { schedule: 'B', intensity: 'C' }, key),
    ).toMatchObject({
      replayed: true,
      goalPlan: { targets: { minutes: 2, questions: 3, words: 4 }, enabled: false },
    })
    await expect(
      rewards.submitGoalAnswers(fresh, { schedule: 'A', intensity: 'A' }, key),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' })
    expect(
      (await rewards.submitGoalAnswers(fresh, { schedule: 'D', intensity: 'D' }, randomUUID()))
        .goalPlan.targets?.minutes,
    ).toBe(2)
    expect(
      (
        await rewards.submitGoalAnswers(
          fresh,
          { schedule: 'D', intensity: 'D', intent: 'replace' },
          randomUUID(),
        )
      ).goalPlan.targets?.minutes,
    ).toBe(120)
    await expect(rewards.setDailyGoal(fresh, 12, randomUUID())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
  it('supports all initial answer combinations', async () => {
    const id = await account(true)
    const config = await listGoalConfiguration(actor())
    expect(config.mapping).toEqual(defaultGoalMapping)
    for (let i = 0; i < 16; i++) {
      const p = config.presets.find((p) => p.id === config.mapping[i])
      if (!p) throw new Error('Mapped preset missing')
      const result = await rewards.submitGoalAnswers(
        id,
        { schedule: 'ABCD'[Math.floor(i / 4)], intensity: 'ABCD'[i % 4], intent: 'replace' },
        randomUUID(),
      )
      expect(result.goalPlan.targets).toEqual({
        minutes: p.minutes,
        questions: p.questions,
        words: p.words,
      })
    }
  })
  it('requires admin permission and replaces references atomically without changing learner snapshots', async () => {
    const id = await account(true)
    await rewards.submitGoalAnswers(id, { schedule: 'A', intensity: 'A' }, randomUUID())
    let config = await listGoalConfiguration(actor())
    await expect(listGoalConfiguration({ ...actor(), role: 'editor' })).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(
      mutateGoalConfiguration({ ...actor(), role: 'publisher' }, 'save', {
        name: '禁止',
        minutes: 1,
        questions: 1,
        words: 1,
        revision: config.revision,
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await mutateGoalConfiguration(actor(), 'save', {
      name: '自定义套组',
      minutes: 2,
      questions: 2,
      words: 2,
      revision: config.revision,
    })
    config = await listGoalConfiguration(actor())
    const added = config.presets.find((p) => p.name === '自定义套组')
    if (!added) throw new Error('Inserted preset missing')
    await expect(
      mutateGoalConfiguration(actor(), 'delete', {
        id: config.mapping[0],
        revision: config.revision,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await listGoalConfiguration(actor())).revision).toBe(config.revision)
    await mutateGoalConfiguration(actor(), 'delete', {
      id: config.mapping[0],
      replacementId: added.id,
      revision: config.revision,
    })
    const after = await listGoalConfiguration(actor())
    expect(after.mapping[0]).toBe(added.id)
    expect(after.presets.some((p) => p.id === config.mapping[0])).toBe(false)
    expect((await rewards.getGoalPlan(id)).goalPlan.targets).toEqual({
      minutes: 15,
      questions: 12,
      words: 3,
    })
    expect(
      (await listGoalConfiguration(actor())).presets.some((p) => p.id === config.mapping[0]),
    ).toBe(false)
    await expect(
      mutateGoalConfiguration(actor(), 'mapping', {
        mapping: after.mapping,
        revision: config.revision,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const results = await Promise.allSettled([
      mutateGoalConfiguration(actor(), 'mapping', {
        mapping: after.mapping,
        revision: after.revision,
      }),
      mutateGoalConfiguration(actor(), 'save', {
        id: added.id,
        name: '并发编辑',
        minutes: 3,
        questions: 3,
        words: 3,
        revision: after.revision,
      }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    config = await listGoalConfiguration(actor())
    await expect(
      mutateGoalConfiguration(actor(), 'mapping', {
        revision: config.revision,
        mapping: config.mapping.slice(1),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      mutateGoalConfiguration(actor(), 'mapping', {
        revision: config.revision,
        mapping: Array(16).fill(randomUUID()),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const submitting = await account(true)
    const replacement = config.presets.find((p) => p.id !== added.id)
    if (!replacement) throw new Error('Replacement missing')
    const beforeDeletion = config.presets.find((p) => p.id === config.mapping[0])
    if (!beforeDeletion) throw new Error('Mapped preset missing')
    const [submission] = await Promise.all([
      rewards.submitGoalAnswers(submitting, { schedule: 'A', intensity: 'A' }, randomUUID()),
      mutateGoalConfiguration(actor(), 'delete', {
        id: added.id,
        replacementId: replacement.id,
        revision: config.revision,
      }),
    ])
    expect(
      [beforeDeletion, replacement].map(({ minutes, questions, words }) => ({
        minutes,
        questions,
        words,
      })),
    ).toContainEqual(submission.goalPlan.targets)
    const final = await listGoalConfiguration(actor())
    expect(final.mapping.every((id) => final.presets.some((p) => p.id === id))).toBe(true)
    expect(final.presets.some((p) => p.id === added.id)).toBe(false)
    const audit = await app`select 1 from audit_logs where action like 'goalConfiguration.%'`
    expect(audit.length).toBeGreaterThan(0)
  })
  it('requires all three thresholds before recording an achievement and clears account data', async () => {
    const id = await account(true)
    await rewards.submitGoalAnswers(id, { schedule: 'A', intensity: 'A' }, randomUUID())
    await rewards.updateGoalPlan(
      id,
      { targets: { minutes: 1, questions: 1, words: 1 }, enabled: false },
      randomUUID(),
    )
    // Seed already accepted facts; the event/interval integration seam is covered in learning-facts tests.
    await app`insert into learning_daily_question_claims(account_id,question_id,activity_date,first_event_id) values(${id},${randomUUID()},'2026-10-17',${randomUUID()})`
    await app`insert into learning_goal_word_days(account_id,word_id,date,completed_at) values(${id},${randomUUID()},'2026-10-17',${at})`
    // No duration: neither re-enable nor lower question thresholds may invent an achievement.
    expect(
      (
        await rewards.updateGoalPlan(
          id,
          { targets: { minutes: 1, questions: 1, words: 1 }, enabled: true },
          randomUUID(),
        )
      ).goalPlan.achievement,
    ).toBeNull()
    expect((await rewards.getGoalPlan(id)).history.at(-1)).toMatchObject({
      mode: 'threePart',
      progress: { questions: 1, words: 1, seconds: 0 },
      achievement: null,
    })
    at = new Date(+at + 1000)
    await createDrizzleLearningFactsRepository().anonymizeAccount(id)
    expect(await app`select 1 from learning_goal_plans where account_id=${id}`).toHaveLength(0)
    expect(await app`select 1 from learning_goal_plan_history where account_id=${id}`).toHaveLength(
      0,
    )
  })
})
