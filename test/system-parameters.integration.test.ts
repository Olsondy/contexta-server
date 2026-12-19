import { randomUUID } from 'node:crypto'
import { eq, inArray, sql as query } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, sql } from '@/db/client'
import { systemParameterOverrides } from '@/db/schema/system-parameters'
import type { StorageRoutingOverrides } from '@/modules/object-storage/routing-policy'
import { storeConfigurationParameter, storeConfigurationSchema } from '@/modules/purchases/domain'
import {
  accentVoicesParameter,
  avatarUploadLimitParameter,
  storageRoutingParameter,
  trialWordCountParameter,
} from '@/modules/system-parameters/registry'
import {
  getAvatarUploadLimit,
  getStorageRoutingConfiguration,
  getStorageRoutingOverrides,
  getStoreConfiguration,
  getTrialWordCount,
  listAccentVoiceSettings,
  listStorageRouting,
  listStoreConfiguration,
  listSystemParameters,
  resetAccentVoices,
  resetStorageRouting,
  saveAccentVoices,
  saveAvatarUploadLimit,
  saveStorageRouting,
  saveStoreConfiguration,
  saveTrialWordCount,
} from '@/modules/system-parameters/service'
import { readWordPronunciationUpgradeSql } from './fixtures/word-pronunciation-upgrade'

const environment = vi.hoisted(() => ({
  value: 'test' as 'local' | 'test' | 'staging' | 'production',
  backend: 's3' as 'local' | 's3' | 'fake',
}))
vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({
      ...actual.getServerEnvironment(),
      APP_ENV: environment.value,
      OBJECT_STORAGE_BACKEND: environment.backend,
    }),
  }
})

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('Test credentials missing')
const url = new URL(databaseUrl)
if (
  url.pathname !== '/contexta_test' ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
)
  throw new Error('System parameter tests only run against local contexta_test')
const keys = [
  accentVoicesParameter.key,
  avatarUploadLimitParameter.key,
  storageRoutingParameter.key,
  trialWordCountParameter.key,
  storeConfigurationParameter.key,
]
let requestId = ''
let adminUserId = ''
let original: (typeof systemParameterOverrides.$inferSelect)[] | undefined
const actor = () => ({ adminUserId, role: 'admin' as const, requestId })

beforeAll(async () => {
  const [admin] = await sql`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Test administrator missing')
  adminUserId = admin.id
  original = await db
    .select()
    .from(systemParameterOverrides)
    .where(inArray(systemParameterOverrides.key, keys))
})

beforeEach(async () => {
  requestId = `system-parameters-${randomUUID()}`
  environment.value = 'test'
  environment.backend = 's3'
  await db.delete(systemParameterOverrides).where(inArray(systemParameterOverrides.key, keys))
})

afterAll(async () => {
  const snapshot = original
  try {
    if (snapshot) {
      await db.transaction(async (tx) => {
        await tx.delete(systemParameterOverrides).where(inArray(systemParameterOverrides.key, keys))
        if (snapshot.length) await tx.insert(systemParameterOverrides).values(snapshot)
      })
    }
  } finally {
    await sql.end()
  }
})

describe('accent voices in PostgreSQL', () => {
  async function voiceFixture() {
    const governance = await import('@/modules/content/tts/governance-service')
    const code = `test-voice-${randomUUID()}`
    const service = await governance.createTtsProviderVersion(
      {
        code,
        displayName: 'Fixture speech',
        adapterKey: 'fake',
        baseUrl: 'https://tts.invalid',
        credentials: 'not-a-real-key',
        allowedEnvironments: ['test'],
        voices: [
          {
            voiceCode: 'reader',
            supplierVoiceId: 'test-reader',
            displayName: 'Fixture reader',
            language: 'en',
          },
        ],
      },
      actor(),
    )
    await governance.checkTtsProviderConnection(
      { providerVersionId: service.id, environment: 'test' },
      actor(),
      async () => ({ status: 'passed' }),
    )
    await governance.setTtsProviderAvailability(
      { providerVersionId: service.id, enabled: true },
      actor(),
    )
    return { ...service, code, identity: { providerCode: code, voiceCode: 'reader' } }
  }

  it('saves current voice identities, validates availability, and audits versioned save and reset', async () => {
    const service = await voiceFixture()
    const initial = await listAccentVoiceSettings(actor())
    expect(initial).toMatchObject({
      revision: null,
      accents: {
        american: { status: 'unset' },
        british: { status: 'unset' },
      },
    })
    await saveAccentVoices(actor(), { american: service.identity, british: null }, initial.revision)
    const saved = await listAccentVoiceSettings(actor())
    expect(saved.accents.american).toEqual({
      status: 'usable',
      voiceCode: 'reader',
      displayName: 'Fixture reader',
    })
    await expect(
      saveAccentVoices(actor(), { american: null, british: null }, null),
    ).rejects.toThrow('参数已被更新')
    await sql`update tts_voice_versions set validation_status = 'failed' where provider_version_id = ${service.id}`
    expect((await listAccentVoiceSettings(actor())).accents.american).toEqual({
      status: 'unavailable',
    })
    await expect(
      saveAccentVoices(actor(), { american: service.identity, british: null }, saved.revision),
    ).rejects.toThrow('原音色已不可用')
    if (saved.revision === null) throw new Error('Missing saved revision')
    await resetAccentVoices(actor(), saved.revision)
    expect((await listAccentVoiceSettings(actor())).accents.american).toEqual({ status: 'unset' })
    const audit =
      await sql`select action from audit_logs where request_id = ${requestId} and target_id = ${accentVoicesParameter.key}`
    expect(audit.map((row) => row.action).sort()).toEqual([
      'systemParameter.delete',
      'systemParameter.save',
    ])
  })

  it('seeds only the active service defaults and preserves a subsequently edited override', async () => {
    const previous = await voiceFixture()
    const current = await voiceFixture()
    await sql`insert into tts_default_voices (provider_code, accent, voice_code, updated_by_admin_user_id)
      values (${previous.code}, 'american', 'reader', ${adminUserId}),
             (${current.code}, 'british', 'reader', ${adminUserId})`
    const migration = await readWordPronunciationUpgradeSql('accent-voices')
    await sql.unsafe(migration)
    const seeded = await listAccentVoiceSettings(actor())
    expect(seeded).toMatchObject({
      providerCode: current.code,
      revision: 1,
      accents: {
        american: { status: 'unset' },
        british: { status: 'usable', voiceCode: 'reader' },
      },
    })
    await saveAccentVoices(actor(), { american: current.identity, british: null }, seeded.revision)
    const edited = await listAccentVoiceSettings(actor())
    await sql.unsafe(migration)
    expect(await listAccentVoiceSettings(actor())).toEqual(edited)
  })
})

describe('system parameters in PostgreSQL', () => {
  it('persists store listing and prices with optimistic revision checks and audits, without accepting credentials', async () => {
    expect(await getStoreConfiguration()).toEqual(storeConfigurationSchema.parse({}))
    const tierId = randomUUID()
    const bookId = randomUUID()
    const value = storeConfigurationSchema.parse({
      memberships: {
        ...storeConfigurationSchema.parse({}).memberships,
        quarterly: {
          currentItem: { productId: 'membership_quarter', name: '季度会员', priceFen: 7000 },
          listed: true,
          scheduledSwitch: null,
        },
      },
      tiers: [
        {
          id: tierId,
          currentItem: { productId: 'tier_standard', name: '单本词本永久解锁', priceFen: 2990 },
          scheduledSwitch: {
            item: { productId: 'tier_next', name: '单本词本永久解锁·新版', priceFen: 3990 },
            switchAt: '2030-04-01T00:00:00Z',
          },
          listed: true,
          active: true,
        },
      ],
      wordbookTiers: { [bookId]: tierId },
    })
    await saveStoreConfiguration(actor(), value, null)
    const current = await listStoreConfiguration(actor())
    expect(current.value).toEqual(value)
    expect(current.revision).toEqual(expect.any(Number))
    expect(await getStoreConfiguration()).toEqual(value)
    await expect(saveStoreConfiguration(actor(), value, null)).rejects.toThrow('参数已被更新')
    await expect(
      saveStoreConfiguration({ ...actor(), role: 'editor' }, value, current.revision),
    ).rejects.toThrow()
    expect(() => storeConfigurationSchema.parse({ ...value, appKey: 'forbidden' })).toThrow()
    const [audit] =
      await sql`select target_id,metadata from audit_logs where request_id=${requestId}`
    expect(audit?.target_id).toBe('store.virtual_payment')
    expect(audit?.metadata).toMatchObject({ value })
  })

  it('saves the default backend and purpose overrides together in one row', async () => {
    expect(await getStorageRoutingConfiguration()).toEqual({ defaultBackend: 's3', overrides: {} })
    await saveStorageRouting(
      actor(),
      { defaultBackend: 'local', overrides: { tts_reference: 's3' } },
      null,
    )
    const current = await listStorageRouting(actor())
    expect(current).toMatchObject({ defaultBackend: 'local', overrides: { tts_reference: 's3' } })
    expect(current.revision).toEqual(expect.any(Number))
    const rows = await db
      .select()
      .from(systemParameterOverrides)
      .where(eq(systemParameterOverrides.key, storageRoutingParameter.key))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.value).toEqual({ defaultBackend: 'local', overrides: { tts_reference: 's3' } })
    expect(await getStorageRoutingConfiguration()).toEqual({
      defaultBackend: 'local',
      overrides: { tts_reference: 's3' },
    })
    if (current.revision === null) throw new Error('Missing revision')
    await resetStorageRouting(actor(), current.revision)
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: 's3',
      overrides: {},
      revision: null,
    })
  })

  it('retains a custom default without exceptions and restores the environment default', async () => {
    await saveStorageRouting(actor(), { defaultBackend: 'local', overrides: {} }, null)
    const current = await listStorageRouting(actor())
    expect(current).toMatchObject({ defaultBackend: 'local', overrides: {} })
    expect(current.revision).toEqual(expect.any(Number))
    expect(await getStorageRoutingConfiguration()).toEqual({
      defaultBackend: 'local',
      overrides: {},
    })
    await expect(
      saveStorageRouting(actor(), { defaultBackend: 's3', overrides: { content: 'local' } }, null),
    ).rejects.toThrow('参数已被更新')
    expect(await listStorageRouting(actor())).toEqual(current)
    if (current.revision === null) throw new Error('Missing revision')
    await resetStorageRouting(actor(), current.revision)
    expect(await getStorageRoutingConfiguration()).toEqual({ defaultBackend: 's3', overrides: {} })
  })

  it('reads legacy exceptions without changing their version and saves the combined format', async () => {
    await db.insert(systemParameterOverrides).values({
      key: storageRoutingParameter.key,
      value: { tts_reference: 's3' },
      revision: 11,
    })
    environment.backend = 'local'
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: 'local',
      overrides: { tts_reference: 's3' },
      revision: 11,
    })
    await saveStorageRouting(actor(), { defaultBackend: 's3', overrides: { content: 'local' } }, 11)
    expect(await getStorageRoutingConfiguration()).toEqual({
      defaultBackend: 's3',
      overrides: { content: 'local' },
    })
  })

  it('uses defaults only for missing records and keeps numeric avatar parameters compatible', async () => {
    expect(await getStorageRoutingOverrides()).toEqual({})
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
    expect(await getAvatarUploadLimit()).toBe(10)
    await saveAvatarUploadLimit(actor(), 23, null)
    expect(await getAvatarUploadLimit()).toBe(23)
    expect(await listSystemParameters(actor())).toMatchObject({ value: 23 })
    const [row] = await sql`
      select value, jsonb_typeof(value) as kind from system_parameter_overrides
      where key = ${avatarUploadLimitParameter.key}
    `
    expect(row).toEqual({ value: 23, kind: 'number' })
    await db
      .update(systemParameterOverrides)
      .set({ value: '23' })
      .where(eq(systemParameterOverrides.key, avatarUploadLimitParameter.key))
    await expect(getAvatarUploadLimit()).rejects.toThrow('整数')
  })

  it('keeps trial word counts on whole home word groups', async () => {
    expect(await getTrialWordCount()).toBe(12)
    await expect(saveTrialWordCount(actor(), 10, null)).rejects.toThrow('4 的倍数')
    await saveTrialWordCount(actor(), 16, null)
    expect(await getTrialWordCount()).toBe(16)
  })

  it('reads fresh overrides, accepts transaction handles and audits saves and resets', async () => {
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 'local', tts_reference: 's3' } },
      null,
    )
    const first = await listStorageRouting(actor())
    expect(first).toMatchObject({ overrides: { content: 'local' } })
    expect(first.revision).toEqual(expect.any(Number))
    if (first.revision === null) throw new Error('Missing revision')
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { learner_avatar: 'local' } },
      first.revision,
    )
    expect(await getStorageRoutingOverrides()).toEqual({ learner_avatar: 'local' })
    const rollback = new Error('rollback parameter fixture')
    await expect(
      db.transaction(async (tx) => {
        await tx
          .update(systemParameterOverrides)
          .set({ value: { content: 's3' } })
          .where(eq(systemParameterOverrides.key, storageRoutingParameter.key))
        expect(await getStorageRoutingOverrides(tx)).toEqual({ content: 's3' })
        throw rollback
      }),
    ).rejects.toBe(rollback)
    const current = await listStorageRouting(actor())
    if (current.revision === null) throw new Error('Missing revision')
    await resetStorageRouting(actor(), current.revision)
    expect(await getStorageRoutingOverrides()).toEqual({})
    const events = await sql`
      select action, metadata from audit_logs
      where request_id = ${requestId} and target_id = ${storageRoutingParameter.key}
      order by created_at
    `
    expect(events).toEqual([
      expect.objectContaining({
        action: 'systemParameter.save',
        metadata: expect.objectContaining({
          value: { defaultBackend: 's3', overrides: { content: 'local' } },
        }),
      }),
      expect.objectContaining({
        action: 'systemParameter.save',
        metadata: expect.objectContaining({
          value: { defaultBackend: 's3', overrides: { learner_avatar: 'local' } },
        }),
      }),
      expect.objectContaining({
        action: 'systemParameter.delete',
        metadata: {
          previousValue: { defaultBackend: 's3', overrides: { learner_avatar: 'local' } },
        },
      }),
    ])
  })

  it('rejects stale creates, edits, resets and edits after deletion and recreation', async () => {
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 'local' } },
      null,
    )
    const first = await listStorageRouting(actor())
    if (first.revision === null) throw new Error('Missing revision')
    await expect(
      saveStorageRouting(actor(), { defaultBackend: environment.backend, overrides: {} }, null),
    ).rejects.toThrow('参数已被更新')
    const edits = await Promise.allSettled([
      saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: { learner_avatar: 'local' } },
        first.revision,
      ),
      saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: { tts_reference: 'local' } },
        first.revision,
      ),
    ])
    expect(edits.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(edits.filter(({ status }) => status === 'rejected')).toHaveLength(1)
    await expect(resetStorageRouting(actor(), first.revision)).rejects.toThrow('参数已被更新')
    const updated = await listStorageRouting(actor())
    if (updated.revision === null) throw new Error('Missing revision')
    await resetStorageRouting(actor(), updated.revision)
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 'local' } },
      null,
    )
    await expect(
      saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: {} },
        updated.revision,
      ),
    ).rejects.toThrow('参数已被更新')
    await expect(resetStorageRouting(actor(), updated.revision)).rejects.toThrow('参数已被更新')
  })

  it('never persists default S3 values or empty mappings and removes the last override', async () => {
    await saveStorageRouting(actor(), { defaultBackend: environment.backend, overrides: {} }, null)
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 's3', tts_reference: 's3' } },
      null,
    )
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
    expect(
      await db
        .select()
        .from(systemParameterOverrides)
        .where(eq(systemParameterOverrides.key, storageRoutingParameter.key)),
    ).toHaveLength(0)
    await saveStorageRouting(
      actor(),
      {
        defaultBackend: environment.backend,
        overrides: { content: 'local', learner_avatar: 's3' },
      },
      null,
    )
    const current = await listStorageRouting(actor())
    expect(current.overrides).toEqual({ content: 'local' })
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: {} },
      current.revision,
    )
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
    await expect(
      saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: {} },
        current.revision,
      ),
    ).rejects.toThrow('参数已被更新')
  })

  it('stores only S3 exceptions when the global backend is local', async () => {
    environment.value = 'local'
    environment.backend = 'local'
    await saveStorageRouting(
      actor(),
      {
        defaultBackend: environment.backend,
        overrides: {
          content: 'local',
          tts_reference: 's3',
          learner_avatar: 's3',
        },
      },
      null,
    )
    const current = await listStorageRouting(actor())
    expect(current.overrides).toEqual({ tts_reference: 's3', learner_avatar: 's3' })
    const [row] = await sql`
      select value from system_parameter_overrides where key=${storageRoutingParameter.key}
    `
    expect(row?.value).toEqual({
      defaultBackend: 'local',
      overrides: { tts_reference: 's3', learner_avatar: 's3' },
    })
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: {} },
      current.revision,
    )
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 'local' } },
      null,
    )
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
  })

  it.each(['editor', 'publisher'] as const)(
    'rejects %s for all management operations',
    async (role) => {
      const unauthorized = { ...actor(), role }
      await expect(listStorageRouting(unauthorized)).rejects.toThrow('无权')
      await expect(
        saveStorageRouting(
          unauthorized,
          { defaultBackend: environment.backend, overrides: {} },
          null,
        ),
      ).rejects.toThrow('无权')
      await expect(resetStorageRouting(unauthorized, 1)).rejects.toThrow('无权')
    },
  )

  it.each([
    { unknown: 's3' },
    { content: 'disk' },
    { content: null },
    { content: undefined },
    '{}',
    [],
    10,
    null,
  ])('rejects invalid mappings on save and read: %j', async (value) => {
    await expect(
      saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: value as StorageRoutingOverrides },
        null,
      ),
    ).rejects.toThrow('配置无效')
    // Undefined cannot be stored in JSON; use the other cases to test persisted corruption.
    if (value && typeof value === 'object' && 'content' in value && value.content === undefined)
      return
    await db.insert(systemParameterOverrides).values({
      key: storageRoutingParameter.key,
      value: value === null ? query`'null'::jsonb` : value,
    })
    await expect(getStorageRoutingOverrides()).rejects.toThrow('配置无效')
    await expect(listStorageRouting(actor())).rejects.toThrow('配置无效')
  })

  it.each(['staging', 'production'] as const)('accepts local overrides in %s', async (deployed) => {
    environment.value = deployed
    for (const purpose of ['content', 'tts_reference', 'learner_avatar'] as const) {
      await saveStorageRouting(
        actor(),
        { defaultBackend: environment.backend, overrides: { [purpose]: 'local' } },
        null,
      )
      const current = await listStorageRouting(actor())
      if (current.revision === null) throw new Error('Missing revision')
      await resetStorageRouting(actor(), current.revision)
    }
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 's3' } },
      null,
    )
    expect(await listStorageRouting(actor())).toEqual({
      defaultBackend: environment.backend,
      overrides: {},
      revision: null,
    })
    await db
      .insert(systemParameterOverrides)
      .values({ key: storageRoutingParameter.key, value: { tts_reference: 'local' } })
    expect(await getStorageRoutingOverrides()).toEqual({ tts_reference: 'local' })
  })

  it('rolls back configuration changes when audit insertion fails', async () => {
    await expect(
      saveStorageRouting(
        { ...actor(), adminUserId: randomUUID() },
        { defaultBackend: environment.backend, overrides: { content: 'local' } },
        null,
      ),
    ).rejects.toThrow()
    expect(await getStorageRoutingOverrides()).toEqual({})
    await saveStorageRouting(
      actor(),
      { defaultBackend: environment.backend, overrides: { content: 'local' } },
      null,
    )
    const current = await listStorageRouting(actor())
    if (current.revision === null) throw new Error('Missing revision')
    await expect(
      resetStorageRouting({ ...actor(), adminUserId: randomUUID() }, current.revision),
    ).rejects.toThrow()
    expect(await listStorageRouting(actor())).toEqual(current)
  })

  it('propagates database read failures without returning default routing', async () => {
    const rollback = new Error('rollback failed transaction')
    await expect(
      db.transaction(async (tx) => {
        await expect(tx.execute(query`select 1 / 0`)).rejects.toThrow()
        await expect(getStorageRoutingOverrides(tx)).rejects.toThrow()
        throw rollback
      }),
    ).rejects.toBe(rollback)
  })
})
