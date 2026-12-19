import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import postgres from 'postgres'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for badge catalog integration tests`)
  return value
}
const host = required('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Badge catalog integration tests require local PostgreSQL')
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
const migrationUrl = connectionUrl(
  required('CONTEXTA_MIGRATOR_ROLE'),
  required('CONTEXTA_MIGRATOR_PASSWORD'),
)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'badge-catalog-integration-secret-at-least-32-characters'
const app = postgres(appUrl, { max: 3, prepare: false })
const migrator = postgres(migrationUrl, { max: 1, prepare: false })
let root = ''
let service: typeof import('@/modules/learning-rewards/admin-badge-service')
let imageHttp: typeof import('@/modules/badge-assets/http')
let store: ReturnType<typeof import('@/modules/badge-assets/local-store').createBadgeLocalStore>
let defaults: typeof import('@/modules/learning-rewards/badge-definition').defaultBadgeDefinitions
let adminId = ''
const requestId = `badge-catalog-${randomUUID()}`
const createdIds: string[] = []
const accountIds: string[] = []
let originalInitial: Record<string, unknown> | undefined
let originalVersions: Array<{ badge_id: string; version: string; created_at: Date }> = []
const initialId = 'accountWelcome'
const newBuiltinIds = [
  'thirtyWordsCompletion',
  'perfectWordGroup',
  'firstBuddyRedemption',
  'maxAccountLevel',
  'yearlyMembershipActivated',
]
let originalBuiltinOverrides: Record<string, unknown>[] = []
let originalBuiltinVersions: Array<{ badge_id: string; version: string; created_at: Date }> = []

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'contexta-badge-catalog-'))
  process.env.BADGE_ASSETS_LOCAL_ROOT = root
  service = await import('@/modules/learning-rewards/admin-badge-service')
  imageHttp = await import('@/modules/badge-assets/http')
  defaults = (await import('@/modules/learning-rewards/badge-definition')).defaultBadgeDefinitions
  store = service.badgeLocalStore()
  expect(store.directory).toBe(root)
  const [admin] = await app<
    Array<{ id: string }>
  >`select id from admin_users where role='admin' order by created_at limit 1`
  if (!admin) throw new Error('Badge catalog tests need an administrator')
  adminId = admin.id
  ;[originalInitial] =
    await migrator`select * from learning_badge_definitions where id=${initialId}`
  originalBuiltinOverrides =
    await migrator`select * from learning_badge_definitions where id in ${migrator(newBuiltinIds)}`
  originalBuiltinVersions = await migrator<
    typeof originalBuiltinVersions
  >`select badge_id,version,created_at from learning_badge_asset_versions where badge_id in ${migrator(newBuiltinIds)}`
  originalVersions = await migrator<
    typeof originalVersions
  >`select badge_id,version,created_at from learning_badge_asset_versions where badge_id=${initialId}`
})

afterAll(async () => {
  try {
    const facts = await import('@/modules/learning-facts')
    for (const id of accountIds) {
      await facts.createDrizzleLearningFactsRepository().anonymizeAccount(id)
      await migrator`delete from learner_identity_events where account_id=${id}`
      await migrator`delete from learner_accounts where id=${id}`
    }
    for (const id of [...createdIds, initialId, ...newBuiltinIds]) {
      await migrator`delete from learning_badge_asset_versions where badge_id=${id}`
      await migrator`delete from learning_badge_definitions where id=${id}`
    }
    for (const row of originalBuiltinOverrides)
      await migrator`insert into learning_badge_definitions ${migrator(row)}`
    for (const row of originalBuiltinVersions)
      await migrator`insert into learning_badge_asset_versions ${migrator(row)}`
    if (originalInitial)
      await migrator`insert into learning_badge_definitions ${migrator(originalInitial)}`
    for (const version of originalVersions)
      await migrator`insert into learning_badge_asset_versions ${migrator(version)}`
  } finally {
    await Promise.allSettled([app.end(), migrator.end()])
    if (root) await rm(root, { recursive: true, force: true })
    const client = await import('@/db/client')
    await client.sql.end()
  }
})

const actor = () => ({ adminUserId: adminId, role: 'admin' as const, requestId })
const input = {
  name: '累计词章',
  description: '累计学完两个不同单词',
  material: 'gold' as const,
  action: 'wordCompletion' as const,
  threshold: 2,
}
function image(r: number, g: number, b: number) {
  return sharp({
    create: { width: 512, height: 512, channels: 4, background: { r, g, b, alpha: 0.5 } },
  })
    .png()
    .toBuffer()
}
async function published(id: string, version: string, variant = 'color.png') {
  return imageHttp.readPublishedBadgeImage([id, version, variant], store)
}

async function newBadge(action: 'accountCreated' | 'wordCompletion' = 'accountCreated') {
  const name = `管理测试${randomUUID().slice(0, 8)}`
  await service.saveBadgeDefinition(
    actor(),
    { ...input, name, action, threshold: 1 },
    await image(130, 160, 220),
  )
  const created = (await service.listBadgeCatalog(actor())).find((entry) => entry.name === name)
  if (!created) throw new Error('Missing created badge')
  createdIds.push(created.id)
  return created
}
async function identityService() {
  const module = await import('@/modules/learner-identity')
  return module.createLearnerIdentityService({
    repository: module.createDrizzleLearnerAccountRepository(),
    subjectDigestKey: Buffer.alloc(32, 7).toString('base64'),
  })
}
async function createAccount(identity: Awaited<ReturnType<typeof identityService>>) {
  const { account } = await identity.resolveProviderAccount({
    provider: 'wechat',
    providerAppId: 'badge-catalog-lifecycle',
    providerSubject: randomUUID(),
  })
  accountIds.push(account.id)
  return account
}

describe('badge definition management with PostgreSQL and a persistent local directory', () => {
  it('authorizes before file work and validates immutable defaults and configurable boundaries', async () => {
    for (const role of ['editor', 'publisher'] as const) {
      await expect(service.listBadgeCatalog({ ...actor(), role })).rejects.toMatchObject({
        code: 'INSUFFICIENT_PERMISSION',
      })
      await expect(
        service.saveBadgeDefinition({ ...actor(), role }, input, await image(200, 80, 40)),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    }
    expect(await readdir(root)).toEqual([])
    const initial = defaults.find((entry) => entry.id === initialId)
    if (!initial) throw new Error('Missing welcome default')
    const current = {
      badgeId: initial.id,
      name: initial.name,
      description: initial.description,
      material: initial.material,
      action: initial.action,
      threshold: initial.threshold,
    }
    for (const changes of [{ material: 'gold' }, { action: 'dailyGoal' }, { threshold: 2 }]) {
      await expect(
        service.saveBadgeDefinition(actor(), { ...current, ...changes }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    for (const changes of [
      { name: ' ' },
      { name: '名'.repeat(21) },
      { description: '说'.repeat(101) },
      { threshold: 0 },
      { threshold: 100000 },
      { threshold: 1.5 },
      { action: 'accountCreated', threshold: 2 },
      { action: 'invitation' },
      { material: 'platinum' },
      { badgeId: '../illegal' },
    ]) {
      await expect(
        service.saveBadgeDefinition(actor(), { ...input, ...changes }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(service.saveBadgeDefinition(actor(), input)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      fieldErrors: { image: expect.any(Array) },
    })
    await expect(
      service.saveBadgeDefinition(actor(), input, Buffer.from('not a PNG')),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', fieldErrors: { image: expect.any(Array) } })
  })

  it('manages all twelve builtin medals and never interprets compatibility actions as registration awards', async () => {
    const initial = await service.listBadgeCatalog(actor())
    expect(initial.filter((entry) => entry.builtin)).toHaveLength(12)
    expect(initial.filter((entry) => entry.builtin && entry.material === 'silver')).toHaveLength(8)
    expect(initial.filter((entry) => entry.builtin && entry.material === 'gold')).toHaveLength(4)
    for (const id of newBuiltinIds) {
      const builtin = defaults.find((entry) => entry.id === id)
      if (!builtin) throw new Error(`Missing builtin ${id}`)
      const input = { ...builtin, badgeId: id }
      await service.saveBadgeDefinition(actor(), {
        badgeId: id,
        name: '运营自定义',
        description: '运营调整后的说明',
        material: builtin.material,
        action: builtin.action,
        threshold: builtin.threshold,
      })
      await service.setBadgeEnabled(actor(), id, false)
      expect(
        (await service.listBadgeCatalog(actor())).find((entry) => entry.id === id),
      ).toMatchObject({
        name: '运营自定义',
        enabled: false,
        action: builtin.action,
        threshold: builtin.threshold,
        canDelete: false,
      })
      await service.saveBadgeDefinition(actor(), {
        badgeId: input.badgeId,
        name: input.name,
        description: input.description,
        material: input.material,
        action: input.action,
        threshold: input.threshold,
        resetText: true,
        resetImage: true,
      })
      await service.setBadgeEnabled(actor(), id, true)
      expect(
        (await service.listBadgeCatalog(actor())).find((entry) => entry.id === id),
      ).toMatchObject(builtin)
      await expect(service.deleteBadgeDefinition(actor(), id)).rejects.toThrow('初始勋章不能删除')
    }
    const identity = await identityService()
    const account = await createAccount(identity)
    expect(
      await app`select badge_id from learning_reward_badges where account_id=${account.id} and badge_id in ${app(newBuiltinIds)}`,
    ).toEqual([])
    await expect(
      service.saveBadgeDefinition(
        actor(),
        { ...input, action: 'buddyRedemption', threshold: 1 },
        await image(100, 120, 140),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('creates and edits stable definitions, retains old published images, and never grants on reads or saves', async () => {
    const before = await service.listBadgeCatalog(actor())
    const badgeCount = await app`select count(*)::int as total from learning_reward_badges`
    const firstImage = await image(220, 110, 20)
    await service.saveBadgeDefinition(actor(), { ...input, name: ` ${input.name} ` }, firstImage)
    const catalog = await service.listBadgeCatalog(actor())
    const created = catalog.find((entry) => !before.some((item) => item.id === entry.id))
    if (!created) throw new Error('Missing created badge definition')
    createdIds.push(created.id)
    expect(created).toMatchObject({ ...input, builtin: false })
    expect(created.id).toMatch(/^badge_[A-Za-z0-9-]+$/u)
    expect(catalog.slice(0, 12).map((entry) => entry.id)).toEqual(defaults.map((entry) => entry.id))
    expect(catalog.at(-1)?.id).toBe(created.id)
    const first = await published(created.id, created.assetVersion)
    expect(first.status).toBe(200)
    expect(first.headers.get('Content-Type')).toBe('image/png')
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(first.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const firstBytes = Buffer.from(await first.arrayBuffer())
    const firstMetadata = await sharp(firstBytes).metadata()
    expect(firstMetadata).toMatchObject({
      width: 512,
      height: 512,
      channels: 4,
      hasAlpha: true,
      format: 'png',
    })
    expect((await published(created.id, created.assetVersion, 'grayscale.png')).status).toBe(200)
    const update = {
      ...input,
      badgeId: created.id,
      name: '复习进阶',
      material: 'silver' as const,
      action: 'reviewCompleted' as const,
      threshold: 3,
    }
    await service.saveBadgeDefinition(actor(), update, await image(100, 80, 200))
    const edited = (await service.listBadgeCatalog(actor())).find(
      (entry) => entry.id === created.id,
    )
    if (!edited) throw new Error('Missing edited badge')
    expect(edited).toMatchObject({
      id: created.id,
      name: update.name,
      material: update.material,
      action: update.action,
      threshold: 3,
    })
    expect(edited.assetVersion).not.toBe(created.assetVersion)
    expect(
      Buffer.from(await (await published(created.id, created.assetVersion)).arrayBuffer()),
    ).toEqual(firstBytes)
    expect((await published(edited.id, edited.assetVersion)).status).toBe(200)
    await expect(
      service.saveBadgeDefinition(actor(), { ...update, resetImage: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await store.initializeDefaults()
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === created.id)
        ?.assetVersion,
    ).toBe(edited.assetVersion)
    const audit =
      await app`select action,target_id,metadata from audit_logs where request_id=${requestId} and target_id=${created.id} order by created_at`
    expect(audit.map((row) => row.action)).toEqual([
      'badgeDefinition.create',
      'badgeDefinition.update',
    ])
    expect(audit[1]?.metadata).toMatchObject({
      before: { assetVersion: created.assetVersion },
      after: { assetVersion: edited.assetVersion },
    })
    expect(await app`select count(*)::int as total from learning_reward_badges`).toEqual(badgeCount)
    expect((await published(created.id, '0000000000000000')).status).toBe(404)
    expect(
      (await imageHttp.readPublishedBadgeImage(['..', edited.assetVersion, 'color.png'], store))
        .status,
    ).toBe(404)
    expect((await published(created.id, edited.assetVersion, 'source.png')).status).toBe(404)
  })

  it('rolls back definition, public versions and audit when saving fails after the files are written', async () => {
    const id = createdIds[0]
    const existing = (await service.listBadgeCatalog(actor())).find((entry) => entry.id === id)
    if (!existing) throw new Error('Missing existing badge')
    const versions =
      await app`select version from learning_badge_asset_versions where badge_id=${existing.id} order by version`
    const audits = await app`select id from audit_logs where request_id=${requestId}`
    const priorDirectories = await readdir(path.join(root, existing.id))
    await expect(
      service.saveBadgeDefinition(
        { ...actor(), adminUserId: `missing-admin-${randomUUID()}` },
        {
          badgeId: existing.id,
          name: '事务失败版本',
          description: existing.description,
          material: existing.material,
          action: existing.action,
          threshold: existing.threshold,
        },
        await image(10, 210, 100),
      ),
    ).rejects.toThrow()
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === existing.id),
    ).toEqual(existing)
    expect(
      await app`select version from learning_badge_asset_versions where badge_id=${existing.id} order by version`,
    ).toEqual(versions)
    expect(await app`select id from audit_logs where request_id=${requestId}`).toEqual(audits)
    const orphaned = (await readdir(path.join(root, existing.id))).filter(
      (version) => !priorDirectories.includes(version),
    )
    expect(orphaned).toHaveLength(1)
    expect((await published(existing.id, orphaned[0] ?? '')).status).toBe(404)
    expect((await published(existing.id, existing.assetVersion)).status).toBe(200)
    await expect(
      service.saveBadgeDefinition(
        actor(),
        {
          badgeId: existing.id,
          name: '无效图片',
          description: existing.description,
          material: existing.material,
          action: existing.action,
          threshold: existing.threshold,
        },
        Buffer.from('bad'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === existing.id),
    ).toEqual(existing)
  })

  it('serializes concurrent replacements and restores initial text and image without changing learned facts', async () => {
    const id = createdIds[0]
    const existing = (await service.listBadgeCatalog(actor())).find((entry) => entry.id === id)
    if (!existing) throw new Error('Missing badge')
    const replacements = [await image(240, 150, 70), await image(30, 180, 220)]
    await Promise.all(
      replacements.map((bytes, index) =>
        service.saveBadgeDefinition(
          actor(),
          {
            badgeId: existing.id,
            name: `并发保存${index}`,
            description: existing.description,
            material: existing.material,
            action: existing.action,
            threshold: 99999,
          },
          bytes,
        ),
      ),
    )
    const current = (await service.listBadgeCatalog(actor())).find(
      (entry) => entry.id === existing.id,
    )
    expect(current?.threshold).toBe(99999)
    expect(['并发保存0', '并发保存1']).toContain(current?.name)
    const versions = await app<
      Array<{ version: string }>
    >`select version from learning_badge_asset_versions where badge_id=${existing.id}`
    expect(versions).toHaveLength(4)
    for (const version of versions) {
      expect((await published(existing.id, version.version)).status).toBe(200)
      expect((await published(existing.id, version.version, 'grayscale.png')).status).toBe(200)
    }
    const initial = defaults.find((entry) => entry.id === initialId)
    if (!initial) throw new Error('Missing default')
    const initialInput = {
      badgeId: initial.id,
      name: '运营名称',
      description: '运营说明',
      material: initial.material,
      action: initial.action,
      threshold: initial.threshold,
    }
    const badgeCount = await app`select count(*)::int as total from learning_reward_badges`
    await service.saveBadgeDefinition(actor(), initialInput, await image(120, 180, 10))
    const customized = (await service.listBadgeCatalog(actor())).find(
      (entry) => entry.id === initial.id,
    )
    expect(customized?.name).toBe('运营名称')
    expect(customized?.assetVersion).not.toBe(initial.assetVersion)
    await service.saveBadgeDefinition(actor(), {
      ...initialInput,
      resetText: true,
      resetImage: true,
    })
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === initial.id),
    ).toMatchObject(initial)
    expect(
      await app`select name,description,asset_version from learning_badge_definitions where id=${initial.id}`,
    ).toEqual([{ name: null, description: null, asset_version: null }])
    await rm(path.join(root, initial.id, initial.assetVersion, 'grayscale.png'))
    await store.initializeDefaults()
    expect((await published(initial.id, initial.assetVersion, 'grayscale.png')).status).toBe(200)
    expect((await published(initial.id, initial.assetVersion)).status).toBe(200)
    expect((await published(initial.id, customized?.assetVersion ?? '')).status).toBe(200)
    expect(await app`select count(*)::int as total from learning_reward_badges`).toEqual(badgeCount)
  })
  it('deletes only unawarded custom definitions, protects the boundary and rolls deletion back with its audit', async () => {
    const created = await newBadge('wordCompletion')
    expect(created.canDelete).toBe(true)
    for (const role of ['editor', 'publisher'] as const) {
      await expect(
        service.deleteBadgeDefinition({ ...actor(), role }, created.id),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
      await expect(
        service.setBadgeEnabled({ ...actor(), role }, created.id, false),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    }
    await expect(service.deleteBadgeDefinition(actor(), initialId)).rejects.toThrow(
      '初始勋章不能删除',
    )
    await expect(service.deleteBadgeDefinition(actor(), '../illegal')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(service.setBadgeEnabled(actor(), created.id, 'false')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(service.setBadgeEnabled(actor(), 'missing-badge', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const audits = await app`select id from audit_logs where request_id=${requestId}`
    await expect(
      service.deleteBadgeDefinition({ ...actor(), adminUserId: 'missing-admin' }, created.id),
    ).rejects.toThrow()
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === created.id),
    ).toEqual(created)
    expect((await published(created.id, created.assetVersion)).status).toBe(200)
    expect(await app`select id from audit_logs where request_id=${requestId}`).toEqual(audits)
    await service.deleteBadgeDefinition(actor(), created.id)
    expect((await service.listBadgeCatalog(actor())).some((entry) => entry.id === created.id)).toBe(
      false,
    )
    expect(
      await app`select 1 from learning_badge_asset_versions where badge_id=${created.id}`,
    ).toHaveLength(0)
    expect((await published(created.id, created.assetVersion)).status).toBe(404)
    expect(
      await app`select action from audit_logs where request_id=${requestId} and target_id=${created.id} and action='badgeDefinition.delete'`,
    ).toHaveLength(1)
    await expect(service.deleteBadgeDefinition(actor(), created.id)).rejects.toThrow('勋章不存在')
  })

  it('stops registration and welcome backfill, keeps owned display and preserves history after all owners close', async () => {
    const created = await newBadge()
    await service.setBadgeEnabled(actor(), initialId, true)
    const identity = await identityService()
    const owner = await createAccount(identity)
    const original =
      await app`select granted_at from learning_reward_badges where account_id=${owner.id} and badge_id=${created.id}`
    expect(original).toHaveLength(1)
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === created.id)?.canDelete,
    ).toBe(false)
    await expect(service.deleteBadgeDefinition(actor(), created.id)).rejects.toThrow('已被获得')
    await expect(
      service.setBadgeEnabled({ ...actor(), adminUserId: 'missing-admin' }, created.id, false),
    ).rejects.toThrow()
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === created.id)?.enabled,
    ).toBe(true)
    await service.setBadgeEnabled(actor(), created.id, false)
    await service.setBadgeEnabled(actor(), initialId, false)
    // Editing and restoring defaults must not re-enable either definition.
    await service.saveBadgeDefinition(actor(), {
      ...input,
      badgeId: created.id,
      name: '停用中仍可编辑',
      action: 'accountCreated',
      threshold: 1,
    })
    const initial = defaults.find((entry) => entry.id === initialId)
    if (!initial) throw new Error('Missing initial definition')
    await service.saveBadgeDefinition(actor(), {
      badgeId: initialId,
      name: initial.name,
      description: initial.description,
      material: initial.material,
      action: initial.action,
      threshold: initial.threshold,
      resetText: true,
      resetImage: true,
    })
    const unowned = await createAccount(identity)
    expect(
      await app`select 1 from learning_reward_badges where account_id=${unowned.id} and badge_id in (${created.id},${initialId})`,
    ).toHaveLength(0)
    const { backfillAccountWelcome } = await import('@/modules/learning-rewards/welcome-backfill')
    for (const apply of [false, true])
      expect(await backfillAccountWelcome({ accountIds: [unowned.id], apply })).toMatchObject({
        eligible: 0,
        granted: 0,
        failed: 0,
      })
    const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
    const rewards = createLearningRewardsService({ learnerIdentity: identity })
    const ownedOverview = await rewards.getRewards(owner.id)
    expect(ownedOverview.badgeDefinitions.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([created.id, initialId]),
    )
    expect(ownedOverview.badges.find((entry) => entry.badgeId === created.id)?.grantedAt).toEqual(
      original[0]?.granted_at,
    )
    expect(
      (await rewards.getRewards(unowned.id)).badgeDefinitions.map((entry) => entry.id),
    ).not.toContain(created.id)
    expect(
      (await rewards.getRewards(unowned.id)).badgeDefinitions.map((entry) => entry.id),
    ).not.toContain(initialId)
    expect((await published(created.id, created.assetVersion)).status).toBe(200)
    await service.setBadgeEnabled(actor(), created.id, true)
    await service.setBadgeEnabled(actor(), initialId, true)
    expect(
      await app`select 1 from learning_reward_badges where account_id=${unowned.id} and badge_id=${created.id}`,
    ).toHaveLength(0)
    const later = await createAccount(identity)
    expect(
      await app`select 1 from learning_reward_badges where account_id=${later.id} and badge_id=${created.id}`,
    ).toHaveLength(1)
    expect(
      await app`select granted_at from learning_reward_badges where account_id=${owner.id} and badge_id=${created.id}`,
    ).toEqual(original)
    const { createDrizzleLearningFactsRepository } = await import('@/modules/learning-facts')
    for (const id of [owner.id, later.id])
      await createDrizzleLearningFactsRepository().anonymizeAccount(id)
    expect(
      await app`select 1 from learning_reward_badges where badge_id=${created.id}`,
    ).toHaveLength(0)
    await expect(service.deleteBadgeDefinition(actor(), created.id)).rejects.toThrow('已被获得')
    expect(
      (await service.listBadgeCatalog(actor())).find((entry) => entry.id === created.id)?.canDelete,
    ).toBe(false)
    expect(
      await app`select action from audit_logs where request_id=${requestId} and target_id=${created.id} and action in ('badgeDefinition.disable','badgeDefinition.enable')`,
    ).toHaveLength(2)
  })

  it('serializes deletion against actual account creation without orphaned ownership', async () => {
    const created = await newBadge()
    const identity = await identityService()
    const [deletion, registration] = await Promise.allSettled([
      service.deleteBadgeDefinition(actor(), created.id),
      createAccount(identity),
    ])
    expect(registration.status).toBe('fulfilled')
    if (registration.status !== 'fulfilled') throw registration.reason
    const grants =
      await app`select 1 from learning_reward_badges where account_id=${registration.value.id} and badge_id=${created.id}`
    const remains = (await service.listBadgeCatalog(actor())).find(
      (entry) => entry.id === created.id,
    )
    if (deletion.status === 'fulfilled') {
      expect(grants).toHaveLength(0)
      expect(remains).toBeUndefined()
      expect((await published(created.id, created.assetVersion)).status).toBe(404)
    } else {
      expect(deletion.reason.message).toContain('已被获得')
      expect(grants).toHaveLength(1)
      expect(remains).toMatchObject({ canDelete: false, enabled: true })
    }
  })
})
