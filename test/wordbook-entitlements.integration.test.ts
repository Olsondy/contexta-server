import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'wordbook-entitlement-integration-secret-at-least-32-chars'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })

type Service = typeof import('@/modules/wordbook-entitlements/service')
let entitlements: Service

const fixture = {
  adminId: '',
  wordbookId: '',
  trialItemId: '',
  paidItemId: '',
}
let clock = new Date('2026-12-01T02:00:00Z')
const day = 24 * 60 * 60_000

function service() {
  return entitlements.createWordbookEntitlementService({
    now: () => clock,
    trialWordCount: async () => 10,
  })
}

function admin() {
  return { adminUserId: fixture.adminId, role: 'admin' as const }
}

async function createAccount() {
  const [account] = await sql<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Failed to create learner account')
  return account.id
}

async function createCodes(input: {
  durationDays: number | null
  count?: number
  scope?: { type: 'allPaid' } | { type: 'wordbook'; wordbookId: string }
  codesExpireAt?: Date
}) {
  const batchId = await service().createRedemptionBatch(admin(), {
    name: `Batch ${randomUUID().slice(0, 8)}`,
    purpose: 'gift',
    scope: input.scope ?? { type: 'allPaid' },
    durationDays: input.durationDays,
    codeCount: input.count ?? 1,
    codesExpireAt: input.codesExpireAt ?? new Date(clock.getTime() + 30 * day),
  })
  const rows = await sql<Array<{ code: string }>>`
    select code from redemption_codes where batch_id = ${batchId} order by code
  `
  return rows.map((row) => row.code)
}

async function failureCode(work: Promise<unknown>) {
  try {
    await work
  } catch (error) {
    return (error as { code?: string }).code
  }
  return 'no error'
}

beforeAll(async () => {
  entitlements = await import('@/modules/wordbook-entitlements/service')
  const [adminRow] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!adminRow) throw new Error('Entitlement tests require an administrator')
  fixture.adminId = adminRow.id
  const suffix = randomUUID()
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Entitlements ${suffix}`}, 'manual', '集成测试原创来源', ${adminRow.id}) returning id
  `
  if (!source) throw new Error('Failed to create source')
  const { themeId, scopeId } = await createTestContentTheme(sql, adminRow.id)
  const purpose = await ensureTestLearningPurpose(sql)
  const [wordbook] = await sql<Array<{ id: string }>>`
    insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
    values (${`paid-${suffix}`}, '付费词本', 'Paid', ${purpose.id}, ${themeId}, 'arch-book', ${adminRow.id})
    returning id
  `
  if (!wordbook) throw new Error('Failed to create wordbook')
  fixture.wordbookId = wordbook.id
  const [release] = await sql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes, activated_at,
      created_by_admin_user_id, activated_by_admin_user_id
    ) values (${wordbook.id}, 'local', 1, 'active', 'Paid', now(), ${adminRow.id}, ${adminRow.id})
    returning id
  `
  if (!release) throw new Error('Failed to create release')
  for (const position of [1, 11]) {
    const lemma = `paid-${position}-${suffix}`
    const [word] = await sql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${lemma}, ${lemma}, ${adminRow.id}) returning id
    `
    if (!word) throw new Error('Failed to create word')
    const [revision] = await sql<Array<{ id: string }>>`
      insert into word_revisions (
        word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
        status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at
      ) values (
        ${word.id}, ${purpose.id}, ${themeId}, ${scopeId}, 'manual', 1, 'approved',
        ${'b'.repeat(64)}, ${adminRow.id}, ${adminRow.id}, now()
      ) returning id
    `
    if (!revision) throw new Error('Failed to create revision')
    const [item] = await sql<Array<{ id: string }>>`
      insert into wordbook_release_items (
        release_id, word_id, word_revision_id, position, snapshot_schema_version, snapshot_hash,
        content_snapshot, frozen_at
      ) values (
        ${release.id}, ${word.id}, ${revision.id}, ${position}, 'release-content-snapshot.v1',
        ${'c'.repeat(64)}, '{}'::jsonb, now()
      ) returning id
    `
    if (!item) throw new Error('Failed to create release item')
    if (position === 1) fixture.trialItemId = item.id
    else fixture.paidItemId = item.id
  }
})

afterAll(async () => {
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('wordbook entitlements (ADR 0104 phase 1)', () => {
  it('keeps free wordbooks open and gates paid non-trial words until an entitlement exists', async () => {
    const accountId = await createAccount()
    const check = (releaseItemId: string, account: string | null = accountId) =>
      failureCode(
        service().assertWordLearnable({
          accountId: account,
          wordbookId: fixture.wordbookId,
          releaseItemId,
        }),
      )
    expect(await check(fixture.paidItemId)).toBe('no error')

    await service().setWordbookAccessTier(admin(), fixture.wordbookId, 'paid')
    expect(await check(fixture.trialItemId, null)).toBe('no error')
    expect(await check(fixture.paidItemId)).toBe('WORDBOOK_ACCESS_REQUIRED')
    expect(await check(fixture.paidItemId, null)).toBe('WORDBOOK_ACCESS_REQUIRED')
    expect(
      (await service().getWordbookAccess(accountId, [fixture.wordbookId])).get(fixture.wordbookId),
    ).toMatchObject({ tier: 'paid', learnable: 'trial' })

    const entitlementId = await service().grantEntitlement(admin(), {
      accountId,
      scope: { type: 'allPaid' },
      durationDays: 90,
      reason: '客服补发',
    })
    expect(await check(fixture.paidItemId)).toBe('no error')
    const access = (await service().getWordbookAccess(accountId, [fixture.wordbookId])).get(
      fixture.wordbookId,
    )
    expect(access?.expiresAt?.getTime()).toBe(clock.getTime() + 90 * day)

    await service().revokeEntitlement(admin(), { entitlementId, reason: '误发更正' })
    expect(await check(fixture.paidItemId)).toBe('WORDBOOK_ACCESS_REQUIRED')
    const audit = await sql<Array<{ action: string }>>`
      select action from audit_logs
      where target_id in (${accountId}, ${fixture.wordbookId})
        and action in ('wordbook.accessTier', 'wordbookEntitlement.grant', 'wordbookEntitlement.revoke')
      order by created_at
    `
    expect(audit.map((row) => row.action)).toEqual([
      'wordbook.accessTier',
      'wordbookEntitlement.grant',
      'wordbookEntitlement.revoke',
    ])
  })

  it('redeems a code once, replays it for the same account and rejects everyone else', async () => {
    const [code] = await createCodes({ durationDays: 90 })
    if (!code) throw new Error('No code generated')
    const owner = await createAccount()
    const other = await createAccount()
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4, 8)} ${code.slice(8)}`

    const first = await service().redeem({
      accountId: owner,
      code: typed,
      idempotencyKey: 'key-0001',
    })
    const replay = await service().redeem({ accountId: owner, code, idempotencyKey: 'key-0001' })
    expect(replay.entitlementId).toBe(first.entitlementId)
    expect(first.scope).toEqual({ type: 'allPaid' })
    expect(first.expiresAt?.getTime()).toBe(clock.getTime() + 90 * day)

    expect(
      await failureCode(service().redeem({ accountId: other, code, idempotencyKey: 'key-0002' })),
    ).toBe('REDEMPTION_CODE_INVALID')
    const [other1] = await createCodes({ durationDays: 90 })
    expect(
      await failureCode(
        service().redeem({ accountId: owner, code: other1 ?? '', idempotencyKey: 'key-0001' }),
      ),
    ).toBe('IDEMPOTENCY_KEY_CONFLICT')
  })

  it('extends a limited entitlement after the current expiry and refuses an owned permanent scope', async () => {
    const accountId = await createAccount()
    const [season] = await createCodes({ durationDays: 90 })
    const [year] = await createCodes({ durationDays: 365 })
    const first = await service().redeem({
      accountId,
      code: season ?? '',
      idempotencyKey: 'stack-0001',
    })
    clock = new Date(clock.getTime() + 10 * day)
    const second = await service().redeem({
      accountId,
      code: year ?? '',
      idempotencyKey: 'stack-0002',
    })
    expect(second.startsAt.getTime()).toBe(first.expiresAt?.getTime())
    expect(second.expiresAt?.getTime()).toBe((first.expiresAt?.getTime() ?? 0) + 365 * day)
    expect(await service().listActiveEntitlements(accountId)).toHaveLength(2)

    const [permanent, another] = await createCodes({
      durationDays: null,
      count: 2,
      scope: { type: 'wordbook', wordbookId: fixture.wordbookId },
    })
    await service().redeem({ accountId, code: permanent ?? '', idempotencyKey: 'stack-0003' })
    expect(
      await failureCode(
        service().redeem({ accountId, code: another ?? '', idempotencyKey: 'stack-0004' }),
      ),
    ).toBe('ENTITLEMENT_ALREADY_OWNED')
    const [unused] = await sql<Array<{ redeemedAt: Date | null }>>`
      select redeemed_at as "redeemedAt" from redemption_codes where code = ${another ?? ''}
    `
    expect(unused?.redeemedAt).toBeNull()
  })

  it('rejects expired codes and rate-limits repeated wrong guesses', async () => {
    const accountId = await createAccount()
    const [expired] = await createCodes({
      durationDays: 90,
      codesExpireAt: new Date(clock.getTime() + day),
    })
    clock = new Date(clock.getTime() + 2 * day)
    expect(
      await failureCode(
        service().redeem({ accountId, code: expired ?? '', idempotencyKey: 'expired-0001' }),
      ),
    ).toBe('REDEMPTION_CODE_EXPIRED')

    for (let attempt = 0; attempt < 10; attempt++) {
      expect(
        await failureCode(
          service().redeem({
            accountId,
            code: 'ABCDABCDABCD',
            idempotencyKey: `guess-${attempt}-key`,
          }),
        ),
      ).toBe('REDEMPTION_CODE_INVALID')
    }
    expect(
      await failureCode(
        service().redeem({ accountId, code: 'ABCDABCDABCD', idempotencyKey: 'guess-final-key' }),
      ),
    ).toBe('RATE_LIMITED')
    clock = new Date(clock.getTime() + 61 * 60_000)
    expect(
      await failureCode(
        service().redeem({ accountId, code: 'ABCDABCDABCD', idempotencyKey: 'guess-later-key' }),
      ),
    ).toBe('REDEMPTION_CODE_INVALID')
  })

  it('voids active entitlements when the account is finally closed', async () => {
    const accountId = await createAccount()
    await service().grantEntitlement(admin(), {
      accountId,
      scope: { type: 'allPaid' },
      durationDays: 365,
      reason: '合作赠送',
    })
    await entitlements
      .createWordbookEntitlementClosureParticipant(() => clock)
      .finalize({ accountId, closureRequestId: randomUUID() })
    expect(await service().listActiveEntitlements(accountId)).toEqual([])
    const [row] = await sql<Array<{ revokeReason: string }>>`
      select revoke_reason as "revokeReason" from wordbook_entitlements where account_id = ${accountId}
    `
    expect(row?.revokeReason).toBe('accountClosed')
  })
})

describe('yearly membership medals across redemption codes and operator grants', () => {
  const badgeId = 'yearlyMembershipActivated'
  const badgeFacts = (accountId: string) => sql<Array<{ grantedAt: Date }>>`
    select granted_at as "grantedAt" from learning_reward_badges
    where account_id=${accountId} and badge_id=${badgeId}
  `

  async function rejectAudit(action: string, work: () => Promise<void>) {
    const url = new URL(process.env.DATABASE_URL ?? '')
    url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
    url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
    const migrator = postgres(url.toString(), { max: 1, prepare: false })
    await migrator.unsafe(`create function reject_membership_medal_audit() returns trigger language plpgsql as $$
      begin if NEW.action = '${action}' then raise exception 'Membership audit rollback probe'; end if; return NEW; end $$`)
    await migrator.unsafe(
      'create trigger reject_membership_medal_audit before insert on audit_logs for each row execute function reject_membership_medal_audit()',
    )
    try {
      await work()
    } finally {
      await migrator.unsafe('drop trigger reject_membership_medal_audit on audit_logs')
      await migrator.unsafe('drop function reject_membership_medal_audit()')
      await migrator.end()
    }
  }

  it('reports only the first yearly code award, excludes quarterly and single-book terms, and preserves the original date across renewals', async () => {
    const accountId = await createAccount()
    const [quarter] = await createCodes({ durationDays: 90 })
    const [single] = await createCodes({
      durationDays: null,
      scope: { type: 'wordbook', wordbookId: fixture.wordbookId },
    })
    for (const code of [quarter, single]) {
      const result = await service().redeem({
        accountId,
        code: code ?? '',
        idempotencyKey: randomUUID(),
      })
      expect(result.badgesGranted).toEqual([])
      expect(await badgeFacts(accountId)).toHaveLength(0)
    }
    const [year, renewal] = await createCodes({ durationDays: 365, count: 2 })
    const input = { accountId, code: year ?? '', idempotencyKey: randomUUID() }
    const first = await service().redeem(input)
    expect(first.badgesGranted).toEqual([badgeId])
    const original = await badgeFacts(accountId)
    expect(original).toEqual([{ grantedAt: clock }])
    expect((await service().redeem(input)).badgesGranted).toEqual([])
    expect(
      (await service().redeem({ ...input, idempotencyKey: randomUUID() })).badgesGranted,
    ).toEqual([])
    clock = new Date(clock.getTime() + day)
    expect(
      (await service().redeem({ accountId, code: renewal ?? '', idempotencyKey: randomUUID() }))
        .badgesGranted,
    ).toEqual([])
    const operatorResult = await service().grantEntitlement(admin(), {
      accountId,
      scope: { type: 'allPaid' },
      durationDays: 365,
      reason: '续期赠送',
    })
    expect(typeof operatorResult).toBe('string')
    expect(await badgeFacts(accountId)).toEqual(original)
  })

  it('silently awards an operator yearly grant and never re-awards through a different activation channel', async () => {
    const accountId = await createAccount()
    for (const terms of [
      { scope: { type: 'allPaid' as const }, durationDays: 90 },
      { scope: { type: 'wordbook' as const, wordbookId: fixture.wordbookId }, durationDays: null },
    ]) {
      expect(
        typeof (await service().grantEntitlement(admin(), {
          accountId,
          ...terms,
          reason: '非年度权益',
        })),
      ).toBe('string')
      expect(await badgeFacts(accountId)).toHaveLength(0)
    }
    const entitlementId = await service().grantEntitlement(admin(), {
      accountId,
      scope: { type: 'allPaid' },
      durationDays: 365,
      reason: '年度合作赠送',
    })
    expect(typeof entitlementId).toBe('string')
    const original = await badgeFacts(accountId)
    expect(original).toHaveLength(1)
    const [code] = await createCodes({ durationDays: 365 })
    expect(
      (await service().redeem({ accountId, code: code ?? '', idempotencyKey: randomUUID() }))
        .badgesGranted,
    ).toEqual([])
    await service().revokeEntitlement(admin(), { entitlementId, reason: '结束合作' })
    expect(await badgeFacts(accountId)).toEqual(original)
  })

  it('blocks disabled first awards and never backfills one when an already redeemed code is retried after restoration', async () => {
    const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
    const accountId = await createAccount()
    const operatorAccount = await createAccount()
    const [code, fresh] = await createCodes({ durationDays: 365, count: 2 })
    const input = { accountId, code: code ?? '', idempotencyKey: randomUUID() }
    await setBadgeEnabled(admin(), badgeId, false)
    try {
      expect((await service().redeem(input)).badgesGranted).toEqual([])
      await service().grantEntitlement(admin(), {
        accountId: operatorAccount,
        scope: { type: 'allPaid' },
        durationDays: 365,
        reason: '停用期间赠送',
      })
      expect(await badgeFacts(accountId)).toHaveLength(0)
      expect(await badgeFacts(operatorAccount)).toHaveLength(0)
    } finally {
      await setBadgeEnabled(admin(), badgeId, true)
    }
    expect((await service().redeem(input)).badgesGranted).toEqual([])
    await service().listActiveEntitlements(operatorAccount)
    expect(await badgeFacts(accountId)).toHaveLength(0)
    expect(await badgeFacts(operatorAccount)).toHaveLength(0)
    expect(
      (await service().redeem({ accountId, code: fresh ?? '', idempotencyKey: randomUUID() }))
        .badgesGranted,
    ).toEqual([badgeId])
    const original = await badgeFacts(accountId)
    await setBadgeEnabled(admin(), badgeId, false)
    try {
      expect((await service().redeem(input)).badgesGranted).toEqual([])
      expect(await badgeFacts(accountId)).toEqual(original)
    } finally {
      await setBadgeEnabled(admin(), badgeId, true)
    }
  })

  it('serializes an operator grant with a code redemption and keeps exactly one award', async () => {
    const accountId = await createAccount()
    const [code] = await createCodes({ durationDays: 365 })
    const [granted, redeemed] = await Promise.all([
      service().grantEntitlement(admin(), {
        accountId,
        scope: { type: 'allPaid' },
        durationDays: 365,
        reason: '并发年度赠送',
      }),
      service().redeem({ accountId, code: code ?? '', idempotencyKey: randomUUID() }),
    ])
    expect(typeof granted).toBe('string')
    expect([[], [badgeId]]).toContainEqual(redeemed.badgesGranted)
    expect(await badgeFacts(accountId)).toHaveLength(1)
    expect(await service().listActiveEntitlements(accountId)).toHaveLength(2)
  })

  it.each(['grant', 'redeem'] as const)(
    'rolls back the %s entitlement and medal if the final audit write fails',
    async (channel) => {
      const accountId = await createAccount()
      const [code] = await createCodes({ durationDays: 365 })
      const input = { accountId, code: code ?? '', idempotencyKey: randomUUID() }
      const grant = () =>
        service().grantEntitlement(admin(), {
          accountId,
          scope: { type: 'allPaid' as const },
          durationDays: 365,
          reason: '原子发放测试',
        })
      const mutate = channel === 'grant' ? grant : () => service().redeem(input)
      await rejectAudit(`wordbookEntitlement.${channel}`, async () => {
        await expect(mutate()).rejects.toThrow()
        expect(await badgeFacts(accountId)).toHaveLength(0)
        expect(
          await sql`select id from wordbook_entitlements where account_id=${accountId}`,
        ).toHaveLength(0)
        const [unused] =
          await sql`select redeemed_at from redemption_codes where code=${input.code}`
        expect(unused?.redeemed_at).toBeNull()
      })
      const retried = await mutate()
      if (typeof retried === 'string') expect(retried).toBeTruthy()
      else expect(retried.badgesGranted).toEqual([badgeId])
      expect(await badgeFacts(accountId)).toHaveLength(1)
    },
  )
  it('summarizes current membership chains and unlocked wordbooks for the learner list', async () => {
    const member = await createAccount()
    const bookOnly = await createAccount()
    const revoked = await createAccount()
    const none = await createAccount()
    const grant = (
      accountId: string,
      scope: { type: 'allPaid' } | { type: 'wordbook'; wordbookId: string },
      durationDays: number | null,
    ) =>
      service().grantEntitlement(admin(), {
        accountId,
        scope,
        durationDays,
        reason: '列表汇总测试',
      })
    await grant(member, { type: 'allPaid' }, 90)
    // A renewal starts at the current end and extends the chain without being current itself.
    await grant(member, { type: 'allPaid' }, 90)
    await grant(bookOnly, { type: 'wordbook', wordbookId: fixture.wordbookId }, null)
    const revokedId = await grant(revoked, { type: 'allPaid' }, 365)
    await service().revokeEntitlement(admin(), { entitlementId: revokedId, reason: '列表汇总测试' })

    const summary = await service().summarizeAccountEntitlements(admin(), [
      member,
      bookOnly,
      revoked,
      none,
    ])
    expect(summary.get(member)).toEqual({
      membershipExpiresAt: new Date(clock.getTime() + 180 * day),
      wordbookCount: 0,
    })
    expect(summary.get(bookOnly)).toEqual({ membershipExpiresAt: null, wordbookCount: 1 })
    expect(summary.get(revoked)).toEqual({ membershipExpiresAt: null, wordbookCount: 0 })
    expect(summary.get(none)).toEqual({ membershipExpiresAt: null, wordbookCount: 0 })
  })
})
