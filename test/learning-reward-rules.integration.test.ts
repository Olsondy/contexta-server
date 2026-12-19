import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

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
const eventCode = 'correctAnswerBonus'
const requestId = `reward-rule-${randomUUID()}`
let original:
  | { amount: number; threshold_percent: number | null; enabled: boolean; updated_at: Date }
  | undefined
let service: typeof import('@/modules/learning-rewards/admin-rule-service')
let buddyService: typeof import('@/modules/learning-rewards/admin-buddy-service')
let adminId: string
const buddyProductId = 'happy-fox'
let originalBuddyProduct: { price_points: number; enabled: boolean; updated_at: Date } | undefined

beforeAll(async () => {
  service = await import('@/modules/learning-rewards/admin-rule-service')
  buddyService = await import('@/modules/learning-rewards/admin-buddy-service')
  const [admin] = await app<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('An administrator is required')
  adminId = admin.id
  ;[original] = await migrator<NonNullable<typeof original>[]>`
    select amount, threshold_percent, enabled, updated_at
    from learning_reward_rules where event_code = ${eventCode}
  `
  ;[originalBuddyProduct] = await migrator<NonNullable<typeof originalBuddyProduct>[]>`
    select price_points, enabled, updated_at from learning_buddy_catalog
    where buddy_id = ${buddyProductId}
  `
})

afterAll(async () => {
  await migrator`delete from learning_reward_rules where event_code = ${eventCode}`
  if (original) {
    await migrator`
      insert into learning_reward_rules (event_code, amount, threshold_percent, enabled, updated_at)
      values (${eventCode}, ${original.amount}, ${original.threshold_percent}, ${original.enabled}, ${original.updated_at})
    `
  }
  if (originalBuddyProduct) {
    await migrator`update learning_buddy_catalog
      set price_points = ${originalBuddyProduct.price_points},
        enabled = ${originalBuddyProduct.enabled},
        updated_at = ${originalBuddyProduct.updated_at}
      where buddy_id = ${buddyProductId}`
  } else {
    await migrator`delete from learning_buddy_catalog where buddy_id = ${buddyProductId}`
  }
  await Promise.all([app.end(), migrator.end()])
})

describe('global reward rule management', () => {
  it('restricts access, validates registered events and records create, update and delete', async () => {
    const admin = { adminUserId: adminId, role: 'admin' as const, requestId }
    const publisher = { ...admin, role: 'publisher' as const }
    await expect(service.listRewardRules(publisher)).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(
      service.saveRewardRule(
        { eventCode, amount: 2, thresholdPercent: null, enabled: true },
        publisher,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(
      service.saveRewardRule(
        { eventCode: 'newEvent', amount: 2, thresholdPercent: null, enabled: true },
        admin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      service.saveRewardRule(
        { eventCode, amount: -1, thresholdPercent: null, enabled: true },
        admin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      service.saveRewardRule(
        { eventCode: 'activeCorrectnessBonus', amount: 2, thresholdPercent: null, enabled: true },
        admin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    await service.deleteRewardRule(eventCode, admin)
    await service.saveRewardRule(
      { eventCode, amount: 3, thresholdPercent: null, enabled: true },
      admin,
    )
    expect(
      (await service.listRewardRules(admin)).find((rule) => rule.code === eventCode),
    ).toMatchObject({
      configured: true,
      amount: 3,
      enabled: true,
    })
    await service.saveRewardRule(
      { eventCode, amount: 5, thresholdPercent: null, enabled: false },
      admin,
    )
    expect(
      (await service.listRewardRules(admin)).find((rule) => rule.code === eventCode),
    ).toMatchObject({
      amount: 5,
      enabled: false,
    })
    await service.deleteRewardRule(eventCode, admin)
    expect(
      (await service.listRewardRules(admin)).find((rule) => rule.code === eventCode),
    ).toMatchObject({
      configured: false,
      enabled: false,
    })
    const actions = await app<Array<{ action: string }>>`
      select action from audit_logs where request_id = ${requestId}
      order by created_at
    `
    expect(actions.map((row) => row.action)).toContain('reward_rule.created')
    expect(actions.map((row) => row.action)).toContain('reward_rule.updated')
    expect(actions.map((row) => row.action)).toContain('reward_rule.deleted')
  })
})

describe('question type XP overrides', () => {
  it('saves a complete XP row, preserves disabled overrides, and restores inherited values', async () => {
    const rowRequestId = `xp-row-${randomUUID()}`
    const admin = { adminUserId: adminId, role: 'admin' as const, requestId: rowRequestId }
    const questionType = 'true-false.v1'
    const previous =
      await migrator`select * from learning_xp_rule_overrides where question_type = ${questionType}`
    const input = {
      questionType,
      rules: [
        { eventCode: 'questionHandledFirst', mode: 'custom', amount: 0 },
        { eventCode: 'questionHandledRepeat', mode: 'disabled', amount: 7 },
        { eventCode: 'correctAnswerBonus', mode: 'custom', amount: 4 },
      ],
    }
    try {
      await expect(
        service.saveXpRuleRow(input, { ...admin, role: 'publisher' }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
      await service.saveXpRuleRow(input, admin)
      let rows = (await service.listRewardRules(admin)).filter(
        (rule) => rule.questionType === questionType,
      )
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'questionHandledFirst',
            configured: true,
            amount: 0,
            enabled: true,
          }),
          expect.objectContaining({
            code: 'questionHandledRepeat',
            configured: true,
            amount: 7,
            enabled: false,
          }),
          expect.objectContaining({
            code: 'correctAnswerBonus',
            configured: true,
            amount: 4,
            enabled: true,
          }),
        ]),
      )
      await service.saveXpRuleRow(
        {
          ...input,
          rules: input.rules.map((rule) =>
            rule.eventCode === 'correctAnswerBonus'
              ? { ...rule, mode: 'inherit', amount: null }
              : rule,
          ),
        },
        admin,
      )
      rows = (await service.listRewardRules(admin)).filter(
        (rule) => rule.questionType === questionType,
      )
      expect(rows.find((rule) => rule.code === 'correctAnswerBonus')).toMatchObject({
        configured: false,
      })
      expect(rows.find((rule) => rule.code === 'questionHandledRepeat')).toMatchObject({
        configured: true,
        enabled: false,
        amount: 7,
      })
      const audit =
        await app`select action, target_id, metadata from audit_logs where request_id = ${rowRequestId}`
      // The second save only restores one value; unchanged values write no audit.
      expect(audit).toHaveLength(4)
      expect(audit).toContainEqual(
        expect.objectContaining({
          action: 'reward_rule.deleted',
          target_id: `correctAnswerBonus:${questionType}`,
        }),
      )
      expect(audit.every((row) => row.metadata.questionType === questionType)).toBe(true)
    } finally {
      await migrator`delete from learning_xp_rule_overrides where question_type = ${questionType}`
      for (const row of previous)
        await migrator`insert into learning_xp_rule_overrides ${migrator(row)}`
    }
  })

  it('rejects incomplete, duplicate or invalid row input before changing any value', async () => {
    const admin = { adminUserId: adminId, role: 'admin' as const }
    const rules = [
      { eventCode: 'questionHandledFirst', mode: 'custom', amount: 9 },
      { eventCode: 'questionHandledRepeat', mode: 'custom', amount: 8 },
      { eventCode: 'correctAnswerBonus', mode: 'custom', amount: 7 },
    ]
    const before = await service.listRewardRules(admin)
    for (const input of [
      { questionType: 'invented', rules },
      { questionType: 'single-choice.v1', rules: rules.slice(0, 2) },
      { questionType: 'single-choice.v1', rules: [rules[0], rules[0], rules[2]] },
      {
        questionType: 'single-choice.v1',
        rules: [...rules.slice(0, 2), { ...rules[2], amount: -1 }],
      },
      {
        questionType: 'single-choice.v1',
        rules: [...rules.slice(0, 2), { ...rules[2], amount: null }],
      },
      {
        questionType: null,
        rules: [{ ...rules[0], mode: 'inherit', amount: null }, ...rules.slice(1)],
      },
    ]) {
      await expect(service.saveXpRuleRow(input, admin)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    await expect(
      service.saveXpRuleRow(
        {
          questionType: 'single-choice.v1',
          rules: [...rules.slice(0, 2), { ...rules[2], amount: Number.NaN }],
        },
        admin,
      ),
    ).rejects.toMatchObject({ fieldErrors: { 'rules.2.amount': ['请输入奖励数值'] } })
    expect(await service.listRewardRules(admin)).toEqual(before)
  })

  it('saves global XP as a row and rolls back values when audit insertion fails', async () => {
    const admin = {
      adminUserId: adminId,
      role: 'admin' as const,
      requestId: `global-xp-row-${randomUUID()}`,
    }
    const previous =
      await migrator`select * from learning_reward_rules where event_code in ('questionHandledFirst', 'questionHandledRepeat', 'correctAnswerBonus')`
    const input = {
      questionType: null,
      rules: [
        { eventCode: 'questionHandledFirst', mode: 'custom', amount: 3 },
        { eventCode: 'questionHandledRepeat', mode: 'disabled', amount: 2 },
        { eventCode: 'correctAnswerBonus', mode: 'custom', amount: 5 },
      ],
    }
    try {
      await migrator`delete from learning_reward_rules where event_code in ('questionHandledFirst', 'questionHandledRepeat', 'correctAnswerBonus')`
      await service.saveXpRuleRow(input, admin)
      const before = await service.listRewardRules(admin)
      expect(before.filter((rule) => rule.questionType === null)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'questionHandledFirst', amount: 3, enabled: true }),
          // Disabling a never-configured global rule leaves it unconfigured.
          expect.objectContaining({ code: 'questionHandledRepeat', configured: false }),
          expect.objectContaining({ code: 'correctAnswerBonus', amount: 5, enabled: true }),
        ]),
      )
      await expect(
        service.saveXpRuleRow(
          { ...input, rules: input.rules.map((rule) => ({ ...rule, amount: 100 })) },
          { ...admin, adminUserId: `missing-${randomUUID()}` },
        ),
      ).rejects.toThrow()
      expect(await service.listRewardRules(admin)).toEqual(before)
      await service.saveXpRuleRow(input, admin)
      const audit = await app`select action from audit_logs where request_id = ${admin.requestId}`
      expect(audit).toHaveLength(2)
    } finally {
      await migrator`delete from learning_reward_rules where event_code in ('questionHandledFirst', 'questionHandledRepeat', 'correctAnswerBonus')`
      for (const row of previous) await migrator`insert into learning_reward_rules ${migrator(row)}`
    }
  })

  it('validates scope, audits overrides, and distinguishes disabled values from default fallback', async () => {
    const admin = { adminUserId: adminId, role: 'admin' as const, requestId }
    const questionType = 'single-choice.v1'
    const input = { eventCode, questionType, amount: 5, thresholdPercent: null, enabled: true }
    const previous = await migrator`select * from learning_xp_rule_overrides`
    try {
      await expect(
        service.saveRewardRule(input, { ...admin, role: 'editor' }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
      await expect(
        service.saveRewardRule({ ...input, questionType: 'invented' }, admin),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(
        service.saveRewardRule({ ...input, eventCode: 'firstWordCompletion' }, admin),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await service.saveRewardRule(input, admin)
      expect(
        (await service.listRewardRules(admin)).find(
          (rule) => rule.code === eventCode && rule.questionType === questionType,
        ),
      ).toMatchObject({ amount: 5, enabled: true })
      await service.saveRewardRule({ ...input, questionType: 'true-false.v1', amount: 3 }, admin)
      const { db } = await import('@/db/client')
      const { readXpRules, quoteQuestionXp } = await import('@/modules/learning-rewards/xp-rules')
      let rules = await readXpRules(db)
      expect(quoteQuestionXp(rules, questionType, true).correctBonus).toBe(5)
      expect(quoteQuestionXp(rules, 'true-false.v1', true).correctBonus).toBe(3)
      expect(quoteQuestionXp(rules, questionType, false).correctBonus).toBe(0)
      await service.saveRewardRule(
        { eventCode, amount: 2, thresholdPercent: null, enabled: true },
        admin,
      )
      await service.saveRewardRule({ ...input, enabled: false }, admin)
      rules = await readXpRules(db)
      expect(quoteQuestionXp(rules, questionType, true).correctBonus).toBe(0)
      await service.deleteRewardRule(eventCode, admin, questionType)
      rules = await readXpRules(db)
      expect(quoteQuestionXp(rules, questionType, true).correctBonus).toBe(2)
      const audit =
        await app`select metadata from audit_logs where request_id = ${requestId} and target_id = ${`${eventCode}:${questionType}`}`
      expect(audit).toHaveLength(3)
    } finally {
      await migrator`delete from learning_xp_rule_overrides`
      for (const row of previous)
        await migrator`insert into learning_xp_rule_overrides ${migrator(row)}`
    }
  })
})

describe('registered buddy catalog', () => {
  it('allows only administrators to price registered paid buddies and audits edits', async () => {
    const admin = { adminUserId: adminId, role: 'admin' as const, requestId }
    const publisher = { ...admin, role: 'publisher' as const }
    await expect(buddyService.listBuddyCatalog(publisher)).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(
      buddyService.saveBuddyCatalogItem(
        { buddyId: buddyProductId, pricePoints: 95, enabled: true },
        publisher,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    for (const buddyId of ['timi', 'invented-buddy']) {
      await expect(
        buddyService.saveBuddyCatalogItem({ buddyId, pricePoints: 95, enabled: true }, admin),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(
      buddyService.saveBuddyCatalogItem(
        { buddyId: buddyProductId, pricePoints: 0, enabled: true },
        admin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    await buddyService.saveBuddyCatalogItem(
      { buddyId: buddyProductId, pricePoints: 95, enabled: false },
      admin,
    )
    expect(
      (await buddyService.listBuddyCatalog(admin)).find((item) => item.id === buddyProductId),
    ).toMatchObject({ pricePoints: 95, enabled: false, acquisition: 'redeem' })
    expect(
      (await buddyService.listBuddyCatalog(admin))
        .filter((item) => item.acquisition === 'free')
        .map((item) => item.id),
    ).toEqual(['timi'])
    expect(
      (await buddyService.listBuddyCatalog(admin)).find((item) => item.id === 'timi'),
    ).toMatchObject({ pricePoints: 0, enabled: true, acquisition: 'free' })
    const [audit] = await app<Array<{ action: string }>>`
      select action from audit_logs where request_id = ${requestId}
        and target_id = ${buddyProductId} order by created_at desc limit 1
    `
    expect(audit?.action).toBe('buddy_catalog.updated')
  })

  it('renames free and paid buddies and their forms without touching registry identities', async () => {
    const admin = { adminUserId: adminId, role: 'admin' as const, requestId }
    const { db } = await import('@/db/client')
    const { readBuddyNames } = await import('@/modules/learning-rewards/buddy-names')
    const { adminProgressionService } = await import(
      '@/modules/learning-rewards/admin-progression-service'
    )
    try {
      await buddyService.saveBuddyCatalogItem(
        { buddyId: 'timi', name: ' 小黄 ', forms: [{ formId: 'base', name: '原装' }] },
        admin,
      )
      await buddyService.saveBuddyCatalogItem(
        {
          buddyId: 'dalmatian',
          name: '斑斑',
          forms: [{ formId: 'street-cool', name: '墨镜酷狗' }],
        },
        admin,
      )
      const catalog = await buddyService.listBuddyCatalog(admin)
      expect(catalog.find((item) => item.id === 'timi')).toMatchObject({
        name: '小黄',
        defaultName: 'Timi',
        forms: [{ formId: 'base', name: '原装', defaultName: 'Original' }],
      })
      expect(
        catalog.find((item) => item.id === 'dalmatian')?.forms.map((form) => form.name),
      ).toEqual(['Original', 'Sleuth', '墨镜酷狗', 'Dapper'])
      const names = await readBuddyNames(db)
      expect([names.buddy('dalmatian'), names.form('dalmatian', 'street-cool')]).toEqual([
        '斑斑',
        '墨镜酷狗',
      ])
      expect(
        (await adminProgressionService.list(admin)).forms.find(
          (form) => form.formId === 'street-cool',
        ),
      ).toMatchObject({ buddyName: '斑斑', name: '墨镜酷狗' })

      for (const input of [
        { buddyId: 'timi', name: '' },
        { buddyId: 'timi', name: '一二三四五六七八九十一二三四五六七八九十一' },
        { buddyId: 'timi', forms: [{ formId: 'detective', name: '借用' }] },
        { buddyId: 'timi', name: '小黄', pricePoints: 10, enabled: true },
        { buddyId: 'invented-buddy', name: '新伙伴' },
      ]) {
        await expect(buddyService.saveBuddyCatalogItem(input, admin)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        })
      }

      // Saving the code default removes the override instead of freezing a copy.
      await buddyService.saveBuddyCatalogItem(
        { buddyId: 'timi', name: 'Timi', forms: [{ formId: 'base', name: 'Original' }] },
        admin,
      )
      const [overrides] = await app<Array<{ count: number }>>`
        select count(*)::int as count from learning_buddy_names where buddy_id = 'timi'
      `
      expect(overrides?.count).toBe(0)
      const [audit] = await app<Array<{ metadata: { after: { name: string } } }>>`
        select metadata from audit_logs where request_id = ${requestId}
          and target_id = 'dalmatian' order by created_at desc limit 1
      `
      expect(audit?.metadata.after.name).toBe('斑斑')
    } finally {
      await migrator`delete from learning_buddy_names where buddy_id in ('timi', 'dalmatian')`
      await migrator`delete from learning_buddy_form_names where buddy_id in ('timi', 'dalmatian')`
    }
  })
})

describe('ADR 0050 initial XP configuration', () => {
  it('settles registered question types, incorrect answers, reveals and skip-then-answer without persisting test grants', async () => {
    const { db } = await import('@/db/client')
    const { learnerAccounts } = await import('@/db/schema/learner-identity')
    const { learningRewardRules } = await import('@/db/schema/learning-rewards')
    const { learningXpRuleOverrides } = await import('@/db/schema/learning-xp-overrides')
    const { settleAcceptedLearningEvent } = await import('@/modules/learning-rewards/repository')
    const { lockRewardAccount } = await import('@/modules/learning-rewards/buddy-form-repository')
    const rolledBack = new Error('Rollback isolated initial-configuration verification')
    await expect(
      db.transaction(async (tx) => {
        const accountId = randomUUID()
        await tx.insert(learnerAccounts).values({ id: accountId })
        await lockRewardAccount(tx, accountId)
        for (const [code, amount] of [
          ['questionHandledFirst', 1],
          ['questionHandledRepeat', 1],
          ['correctAnswerBonus', 1],
          ['repeatPracticeDailyLimit', 30],
        ] as const) {
          await tx
            .insert(learningRewardRules)
            .values({ eventCode: code, amount, enabled: true })
            .onConflictDoUpdate({
              target: learningRewardRules.eventCode,
              set: { amount, enabled: true },
            })
        }
        await tx.delete(learningXpRuleOverrides)
        await tx.insert(learningXpRuleOverrides).values([
          {
            eventCode: 'correctAnswerBonus',
            questionType: 'single-choice.v1',
            amount: 5,
            enabled: true,
          },
          {
            eventCode: 'correctAnswerBonus',
            questionType: 'true-false.v1',
            amount: 3,
            enabled: true,
          },
        ])
        const common = {
          accountId,
          sessionId: randomUUID(),
          wordbookId: randomUUID(),
          wordId: randomUUID(),
          wordRevisionId: randomUUID(),
          firstWordbookCompleted: false,
          purpose: 'practice' as const,
          newWordCompletionId: null,
          activeCorrectCount: 0,
          questionCount: 1,
          completed: false,
          occurredAt: new Date('2030-01-02T04:00:00Z'),
        }
        for (const [questionType, correctXp] of [
          ['single-choice.v1', 6],
          ['true-false.v1', 4],
        ] as const) {
          for (const [eventType, correct, expected] of [
            ['answer', true, correctXp],
            ['answer', false, 1],
            ['reveal', null, 1],
          ] as const) {
            const result = await settleAcceptedLearningEvent(tx, {
              ...common,
              questionId: randomUUID(),
              eventId: randomUUID(),
              questionType,
              eventType,
              correct,
            })
            expect(result.eventXpGranted).toBe(expected)
          }
        }
        const questionId = randomUUID()
        const questionType = 'single-choice.v1'
        expect(
          (
            await settleAcceptedLearningEvent(tx, {
              ...common,
              questionId,
              questionType,
              eventId: randomUUID(),
              eventType: 'skip',
              correct: null,
            })
          ).eventXpGranted,
        ).toBe(0)
        expect(
          (
            await settleAcceptedLearningEvent(tx, {
              ...common,
              questionId,
              questionType,
              eventId: randomUUID(),
              eventType: 'answer',
              correct: true,
            })
          ).eventXpGranted,
        ).toBe(6)
        expect(
          (
            await settleAcceptedLearningEvent(tx, {
              ...common,
              questionId,
              questionType,
              eventId: randomUUID(),
              eventType: 'answer',
              correct: true,
            })
          ).eventXpGranted,
        ).toBe(0)
        await tx.delete(learningXpRuleOverrides)
        expect(
          (
            await settleAcceptedLearningEvent(tx, {
              ...common,
              questionId: randomUUID(),
              questionType,
              eventId: randomUUID(),
              eventType: 'answer',
              correct: true,
            })
          ).eventXpGranted,
        ).toBe(2)
        throw rolledBack
      }),
    ).rejects.toBe(rolledBack)
  })
})
