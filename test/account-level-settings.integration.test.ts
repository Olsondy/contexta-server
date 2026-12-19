import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

const host = required('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Reward rule integration tests require local PostgreSQL')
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
process.env.BETTER_AUTH_SECRET ??= 'reward-rule-integration-secret-at-least-32-characters'
const app = postgres(appUrl, { prepare: false })
const migrator = postgres(migratorUrl, { prepare: false })

vi.mock('@/modules/learning-rewards/buddy-progression', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/learning-rewards/buddy-progression')>()),
  registeredAdvancedBuddyForms: [{ buddyId: 'timi', formId: 'test-advanced', name: '进阶形态' }],
}))

const requestId = `account-levels-${randomUUID()}`
let service: typeof import('@/modules/learning-rewards/admin-progression-service').adminProgressionService
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>
let adminId: string
let accountId: string | undefined
let originalLevels: Array<{ level: number; minimum_xp: number; updated_at: Date }> = []
let originalForms: Array<{
  buddy_id: string
  form_id: string
  required_level: number
  updated_at: Date
}> = []
const sourceIds: string[] = []
const levels = [
  { level: 1, minimumXp: 0 },
  { level: 2, minimumXp: 10 },
  { level: 3, minimumXp: 20 },
]
const forms = [{ buddyId: 'timi', formId: 'test-advanced', requiredLevel: 3 }]
const configuration = { levels, forms }
const actor = () => ({ adminUserId: adminId, role: 'admin' as const, requestId })

beforeAll(async () => {
  ;({ adminProgressionService: service } = await import(
    '@/modules/learning-rewards/admin-progression-service'
  ))
  const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
  const { createDrizzleLearnerAccountRepository, createLearnerIdentityService } = await import(
    '@/modules/learner-identity'
  )
  rewards = createLearningRewardsService({
    learnerIdentity: createLearnerIdentityService({
      repository: createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 14).toString('base64'),
    }),
    isBuddyFormAvailable: () => true,
  })
  const [admin] = await app<
    Array<{ id: string }>
  >`select id from admin_users where role = 'admin' order by created_at limit 1`
  if (!admin) throw new Error('An administrator is required')
  adminId = admin.id
  originalLevels = await migrator`select * from learning_account_levels`
  originalForms = await migrator`select * from learning_buddy_form_levels`
})

beforeEach(async () => {
  await migrator`delete from learning_buddy_form_levels`
  await migrator`delete from learning_account_levels`
})
afterEach(async () => {
  if (accountId) {
    if (sourceIds.length)
      await migrator`delete from learning_reward_transactions where source_id in ${migrator(sourceIds)}`
    await migrator`delete from learning_idempotency_records where account_id = ${accountId}`
    await migrator`delete from learning_buddy_selections where account_id = ${accountId}`
    await migrator`delete from learning_buddy_ownership where account_id = ${accountId}`
    await migrator`delete from learner_accounts where id = ${accountId}`
    accountId = undefined
    sourceIds.length = 0
  }
})
afterAll(async () => {
  await migrator`delete from learning_buddy_form_levels`
  await migrator`delete from learning_account_levels`
  if (originalLevels.length)
    await migrator`insert into learning_account_levels ${migrator(originalLevels)}`
  if (originalForms.length)
    await migrator`insert into learning_buddy_form_levels ${migrator(originalForms)}`
  await Promise.all([app.end(), migrator.end()])
})

async function createAccount(xp: number) {
  const [account] = await app<
    Array<{ id: string }>
  >`insert into learner_accounts default values returning id`
  if (!account) throw new Error('Missing account')
  accountId = account.id
  if (xp > 0) {
    const sourceId = randomUUID()
    sourceIds.push(sourceId)
    await migrator`insert into learning_reward_transactions
      (account_id, unit, amount, reason, source_type, source_id, occurred_at)
      values (${accountId}, 'xp', ${xp}, 'questionHandledFirst', 'learningEvent', ${sourceId}, now())`
  }
  return accountId
}

describe('account level and buddy form parameter management', () => {
  it('restricts reads and writes and rejects invalid thresholds and unregistered forms', async () => {
    for (const role of ['editor', 'publisher'] as const) {
      await expect(service.list({ ...actor(), role })).rejects.toMatchObject({
        code: 'INSUFFICIENT_PERMISSION',
      })
      await expect(service.save(configuration, { ...actor(), role })).rejects.toMatchObject({
        code: 'INSUFFICIENT_PERMISSION',
      })
    }
    for (const invalid of [
      { ...configuration, levels: [] },
      { ...configuration, levels: [{ level: 1, minimumXp: 1 }] },
      { ...configuration, levels: [levels[0], { level: 3, minimumXp: 10 }] },
      { ...configuration, levels: [levels[0], { level: 2, minimumXp: 0 }] },
      { ...configuration, levels: [levels[0], { level: 2, minimumXp: 1.5 }] },
      {
        ...configuration,
        levels: Array.from({ length: 31 }, (_, i) => ({ level: i + 1, minimumXp: i })),
      },
      { ...configuration, forms: [{ ...forms[0], requiredLevel: 4 }] },
      { ...configuration, forms: [{ ...forms[0], formId: 'unregistered' }] },
      { ...configuration, forms: [] },
      { ...configuration, forms: [forms[0], forms[0]] },
    ]) {
      await expect(service.save(invalid, actor())).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect((await service.list(actor())).levels).toEqual([])
  })

  it('stores up to thirty levels without accounts and records before and after audit values', async () => {
    await service.save(configuration, actor())
    const extended = Array.from({ length: 30 }, (_, i) => ({ level: i + 1, minimumXp: i * 100 }))
    await service.save({ levels: extended, forms }, actor())
    expect((await service.list(actor())).levels).toEqual(extended)
    const [audit] = await app<Array<{ metadata: { before: unknown; after: unknown } }>>`
      select metadata from audit_logs where request_id = ${requestId} and action = 'account_progression.updated'
      order by created_at desc limit 1`
    expect(audit?.metadata).toMatchObject({
      before: configuration,
      after: { levels: extended, forms },
    })
  })

  it('rejects raised or removed thresholds that downgrade an active account without writing an audit', async () => {
    await service.save(configuration, actor())
    const id = await createAccount(10)
    await rewards.claimFreeBuddy(id, 'timi', randomUUID())
    expect((await rewards.getBuddyForms(id, 'timi')).accountLevel).toBe(2)
    const rejectedActor = { ...actor(), requestId: randomUUID() }
    await expect(
      service.save(
        { levels: [levels[0], { level: 2, minimumXp: 11 }, levels[2]], forms },
        rejectedActor,
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      fieldErrors: { levels: [expect.stringContaining('降级')] },
    })
    await expect(
      service.save(
        { levels: [levels[0]], forms: [{ ...forms[0], requiredLevel: 1 }] },
        rejectedActor,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await service.list(actor())).levels).toEqual(levels)
    expect(
      await app`select id from audit_logs where request_id = ${rejectedActor.requestId}`,
    ).toHaveLength(0)
    await service.save(
      { levels: [levels[0], levels[1], { level: 3, minimumXp: 30 }], forms },
      actor(),
    )
    expect((await rewards.getBuddyForms(id, 'timi')).accountLevel).toBe(2)
  })

  it('uses edited parameters on the next read and never retracts an unlocked form', async () => {
    const id = await createAccount(10)
    await rewards.claimFreeBuddy(id, 'timi', randomUUID())
    expect((await rewards.getBuddyForms(id, 'timi')).accountLevel).toBe(1)
    await service.save(configuration, actor())
    expect(
      (await rewards.getBuddyForms(id, 'timi')).forms.find(
        (form) => form.formId === 'test-advanced',
      )?.unlocked,
    ).toBe(false)
    await service.save({ levels, forms: [{ ...forms[0], requiredLevel: 2 }] }, actor())
    const unlocked = (await rewards.getBuddyForms(id, 'timi')).forms.find(
      (form) => form.formId === 'test-advanced',
    )
    expect(unlocked).toMatchObject({ requiredLevel: 2, unlocked: true })
    await service.save(configuration, actor())
    const retained = (await rewards.getBuddyForms(id, 'timi')).forms.find(
      (form) => form.formId === 'test-advanced',
    )
    expect(retained).toMatchObject({
      requiredLevel: 3,
      unlocked: true,
      unlockedAt: unlocked?.unlockedAt,
    })
    expect(
      (await rewards.selectBuddyForm(id, 'timi', 'test-advanced', randomUUID())).selectedFormId,
    ).toBe('test-advanced')
    expect(
      await app`select * from learning_buddy_form_unlocks where account_id = ${id}`,
    ).toHaveLength(1)
  })

  it('serializes concurrent parameter edits without undoing a level already reached', async () => {
    await service.save(configuration, actor())
    const id = await createAccount(9)
    await rewards.claimFreeBuddy(id, 'timi', randomUUID())
    const [lowered] = await Promise.allSettled([
      service.save({ levels: [levels[0], { level: 2, minimumXp: 9 }, levels[2]], forms }, actor()),
      service.save({ levels: [levels[0], { level: 2, minimumXp: 11 }, levels[2]], forms }, actor()),
    ])
    expect(lowered.status).toBe('fulfilled')
    expect((await rewards.getBuddyForms(id, 'timi')).accountLevel).toBe(2)
  })

  it('saves thresholds without touching form levels and names the form a removed level breaks', async () => {
    await service.save(configuration, actor())
    const raised = [levels[0], levels[1], { level: 3, minimumXp: 25 }]
    await service.saveLevels({ levels: raised }, actor())
    expect(await service.list(actor())).toMatchObject({
      levels: raised,
      forms: [expect.objectContaining({ formId: 'test-advanced', requiredLevel: 3 })],
    })
    const rejectedActor = { ...actor(), requestId: randomUUID() }
    await expect(
      service.saveLevels({ levels: [levels[0], levels[1]] }, rejectedActor),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      fieldErrors: { levels: [expect.stringContaining('进阶形态需要 Lv 3')] },
    })
    expect(
      await app`select id from audit_logs where request_id = ${rejectedActor.requestId}`,
    ).toHaveLength(0)
    await expect(service.saveLevels({ levels, forms }, actor())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('edits an advanced form level with its buddy, within the configured levels', async () => {
    const { saveBuddyCatalogItem, listBuddyCatalog } = await import(
      '@/modules/learning-rewards/admin-buddy-service'
    )
    await service.save(configuration, actor())
    const buddyActor = { ...actor(), requestId: randomUUID() }
    const form = { formId: 'test-advanced', name: '进阶形态' }
    await saveBuddyCatalogItem(
      { buddyId: 'timi', forms: [{ ...form, requiredLevel: 2 }] },
      buddyActor,
    )
    const item = (await listBuddyCatalog(actor())).find((entry) => entry.id === 'timi')
    expect(item?.maximumLevel).toBe(3)
    expect(item?.forms.find((entry) => entry.formId === 'test-advanced')?.requiredLevel).toBe(2)
    expect(item?.forms.find((entry) => entry.formId === 'base')?.requiredLevel).toBeNull()
    const [audit] = await app<Array<{ metadata: { before: unknown; after: unknown } }>>`
      select metadata from audit_logs where request_id = ${buddyActor.requestId}
        and action = 'buddy_catalog.updated'`
    expect(audit?.metadata).toMatchObject({
      before: { forms: expect.arrayContaining([{ ...form, requiredLevel: 3 }]) },
      after: { forms: expect.arrayContaining([{ ...form, requiredLevel: 2 }]) },
    })
    await expect(
      saveBuddyCatalogItem({ buddyId: 'timi', forms: [{ ...form, requiredLevel: 4 }] }, actor()),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      fieldErrors: { 'forms.0.requiredLevel': [expect.stringContaining('最高 Lv 3')] },
    })
    await expect(
      saveBuddyCatalogItem(
        {
          buddyId: 'timi',
          forms: [{ formId: 'base', name: item?.forms[0]?.name ?? '', requiredLevel: 1 }],
        },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await service.list(actor())).forms[0]?.requiredLevel).toBe(2)
  })
})
