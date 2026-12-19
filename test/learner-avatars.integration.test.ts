import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIsolatedLearnerRepository } from './fixtures/isolated-learner-repository'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for learner avatar integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Learner avatar integration tests require local PostgreSQL')
}

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = requireEnvironment('CONTEXTA_DATABASE_PORT')
  url.pathname = requireEnvironment('CONTEXTA_DATABASE_NAME')
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const appUrl = connectionUrl(
  requireEnvironment('CONTEXTA_APP_ROLE'),
  requireEnvironment('CONTEXTA_APP_PASSWORD'),
)
const migratorUrl = connectionUrl(
  requireEnvironment('CONTEXTA_MIGRATOR_ROLE'),
  requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD'),
)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ?? 'learner-integration-secret-at-least-32-characters'

const subjectDigestKey = Buffer.alloc(32, 11).toString('base64')
const appSql = postgres(appUrl, { max: 2, prepare: false })
const migratorSql = postgres(migratorUrl, { max: 1, prepare: false })
const accountIds: string[] = []

type LearnerIdentityModule = typeof import('@/modules/learner-identity')
type ObjectStorageModule = typeof import('@/modules/object-storage')
let learner: LearnerIdentityModule
let objectStorage: ObjectStorageModule
let adminUserId = ''

beforeAll(async () => {
  learner = await import('@/modules/learner-identity')
  objectStorage = await import('@/modules/object-storage')
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Learner avatar integration tests require an administrator')
  adminUserId = admin.id
})

afterAll(async () => {
  if (accountIds.length > 0) {
    await migratorSql`update learner_profiles set custom_avatar_id = null where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_custom_avatars where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_identity_events where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_anonymous_closure_facts where tombstone_account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_closure_requests where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learning_reward_badges where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_accounts where id in ${migratorSql(accountIds)}`
  }
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

async function photo(color: string, options: { exif?: boolean } = {}): Promise<Uint8Array> {
  const image = sharp({
    create: { width: 640, height: 480, channels: 3, background: color },
  }).jpeg()
  const output = options.exif
    ? await image.withMetadata({ exif: { IFD0: { Copyright: 'learner-camera' } } }).toBuffer()
    : await image.toBuffer()
  return new Uint8Array(output)
}

function adminActor() {
  return { adminUserId, role: 'admin' as const, requestId: `avatar-integration-${randomUUID()}` }
}

async function setup(
  options: { dailyUploadLimit?: number; getDailyUploadLimit?: () => Promise<number> } = {},
) {
  let currentTime = new Date('2026-10-18T08:00:00.000Z')
  const storage = new objectStorage.FakeObjectStorageProvider()
  const avatarRepository = learner.createDrizzleLearnerAvatarRepository()
  const providerSubject = `avatar-${randomUUID()}`
  const identity = learner.createLearnerIdentityService({
    repository: createIsolatedLearnerRepository(appSql),
    subjectDigestKey,
    now: () => currentTime,
    wechatAdapter: {
      async resolveIdentity() {
        return { provider: 'wechat' as const, providerAppId: 'avatar-app', providerSubject }
      },
    },
    closureParticipants: [
      { key: 'learning-facts', async finalize() {} },
      learner.createLearnerAvatarClosureParticipant({
        repository: avatarRepository,
        storage,
        now: () => currentTime,
      }),
    ],
  })
  const avatars = learner.createLearnerAvatarService({
    identity,
    repository: avatarRepository,
    storage,
    credentialKey: subjectDigestKey,
    processImage: learner.processLearnerAvatarImage,
    uploadsEnabled: true,
    dailyUploadLimit: options.dailyUploadLimit,
    getDailyUploadLimit: options.getDailyUploadLimit,
    now: () => currentTime,
  })
  const login = await identity.loginWithWechat('avatar-login-code')
  if (login.purpose !== 'login') throw new Error('Expected WeChat login')
  accountIds.push(login.account.id)
  const principal = await identity.authenticateAccessToken(login.accessToken)
  return {
    identity,
    avatars,
    avatarRepository,
    storage,
    principal,
    accountId: login.account.id,
    advance(milliseconds: number) {
      currentTime = new Date(currentTime.getTime() + milliseconds)
    },
  }
}

async function avatarRows(accountId: string) {
  return appSql<
    Array<{ id: string; objectKey: string; superseded: boolean; objectDeleted: boolean }>
  >`
    select id, object_key as "objectKey", superseded_at is not null as superseded,
      object_deleted_at is not null as "objectDeleted"
    from learner_custom_avatars where account_id = ${accountId} order by created_at
  `
}

describe('learner custom avatars', () => {
  it('applies administrator upload limits to later uploads and restores defaults', async () => {
    const parameters = await import('@/modules/system-parameters/service')
    const actor = adminActor()
    const existing = await parameters.listSystemParameters(actor)
    if (existing.revision !== null)
      throw new Error('Test database has an existing avatar limit override')
    try {
      await expect(
        parameters.saveAvatarUploadLimit({ ...actor, role: 'editor' }, 1, null),
      ).rejects.toThrow()
      await expect(parameters.saveAvatarUploadLimit(actor, 0, null)).rejects.toThrow()
      await parameters.saveAvatarUploadLimit(actor, 1, null)
      const first = await parameters.listSystemParameters(actor)
      const { avatars, principal } = await setup({
        getDailyUploadLimit: parameters.getAvatarUploadLimit,
      })
      const bytes = await photo('#3366ff')
      await avatars.uploadAvatar({ principal, bytes, idempotencyKey: `avatar-${randomUUID()}` })
      await expect(
        avatars.uploadAvatar({ principal, bytes, idempotencyKey: `avatar-${randomUUID()}` }),
      ).rejects.toMatchObject({ code: 'AVATAR_RATE_LIMITED' })
      if (first.revision === null) throw new Error('Missing override')
      await parameters.saveAvatarUploadLimit(actor, 2, first.revision)
      await expect(parameters.saveAvatarUploadLimit(actor, 3, first.revision)).rejects.toThrow(
        '参数已被更新',
      )
      await avatars.uploadAvatar({ principal, bytes, idempotencyKey: `avatar-${randomUUID()}` })
      const updated = await parameters.listSystemParameters(actor)
      if (updated.revision === null) throw new Error('Missing override')
      await parameters.resetAvatarUploadLimit(actor, updated.revision)
      expect(await parameters.getAvatarUploadLimit()).toBe(10)
      await parameters.saveAvatarUploadLimit(actor, 3, null)
      await expect(parameters.saveAvatarUploadLimit(actor, 4, updated.revision)).rejects.toThrow(
        '参数已被更新',
      )
    } finally {
      await migratorSql`delete from system_parameter_overrides where key = 'learner.avatar_upload_limit'`
    }
  })
  it('stores a re-encoded avatar, serves it, and replays the same upload', async () => {
    const { avatars, principal, accountId } = await setup()
    const bytes = await photo('#3366ff', { exif: true })
    const idempotencyKey = `avatar-${randomUUID()}`

    const profile = await avatars.uploadAvatar({ principal, bytes, idempotencyKey })
    expect(profile.customAvatarId).toEqual(expect.any(String))
    const customAvatarId = profile.customAvatarId ?? ''

    const served = await avatars.readAvatar(customAvatarId)
    expect(served.mimeType).toBe('image/webp')
    const metadata = await sharp(Buffer.from(served.bytes)).metadata()
    expect(metadata).toMatchObject({ format: 'webp', width: 256, height: 256 })
    expect(metadata.exif).toBeUndefined()

    await expect(avatars.uploadAvatar({ principal, bytes, idempotencyKey })).resolves.toEqual(
      profile,
    )
    await expect(
      avatars.uploadAvatar({ principal, bytes: await photo('#ff3366'), idempotencyKey }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    expect(await avatarRows(accountId)).toHaveLength(1)
    const [event] = await appSql`
      select action from learner_identity_events
      where account_id = ${accountId} and action = 'learner.profile.avatar_uploaded'
    `
    expect(event).toEqual({ action: 'learner.profile.avatar_uploaded' })
  })

  it('replaces the current avatar and deletes the old object on cleanup', async () => {
    const { avatars, avatarRepository, storage, principal, accountId, advance } = await setup()
    const first = await avatars.uploadAvatar({
      principal,
      bytes: await photo('#22aa55'),
      idempotencyKey: `avatar-${randomUUID()}`,
    })
    advance(1_000)
    const second = await avatars.uploadAvatar({
      principal,
      bytes: await photo('#aa2255'),
      idempotencyKey: `avatar-${randomUUID()}`,
    })
    expect(second.customAvatarId).not.toBe(first.customAvatarId)
    await expect(avatars.readAvatar(first.customAvatarId ?? '')).rejects.toMatchObject({
      code: 'AVATAR_NOT_FOUND',
    })
    await expect(avatars.readAvatar(second.customAvatarId ?? '')).resolves.toBeTruthy()

    const [old] = await avatarRows(accountId)
    if (!old) throw new Error('Expected the replaced avatar row')
    expect(old).toMatchObject({ superseded: true, objectDeleted: false })
    await learner.purgeSupersededLearnerAvatars({ repository: avatarRepository, storage })
    expect((await avatarRows(accountId))[0]).toMatchObject({ objectDeleted: true })
    await expect(
      storage.getObject({ bucketRole: 'media', objectKey: old.objectKey }),
    ).rejects.toMatchObject({ category: 'not_found' })
  })

  it('lets an administrator restore the registration preset with an audit record', async () => {
    const { identity, avatars, principal, accountId } = await setup()
    const uploaded = await avatars.uploadAvatar({
      principal,
      bytes: await photo('#888800'),
      idempotencyKey: `avatar-${randomUUID()}`,
    })
    const before = await identity.getProfile(principal)

    await avatars.resetAvatar(accountId, '头像不适合展示', adminActor())
    const after = await identity.getProfile(principal)
    expect(after).toMatchObject({ customAvatarId: null, avatarPresetId: before.avatarPresetId })
    await expect(avatars.readAvatar(uploaded.customAvatarId ?? '')).rejects.toMatchObject({
      code: 'AVATAR_NOT_FOUND',
    })
    await expect(avatars.resetAvatar(accountId, '重复操作', adminActor())).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })
    await expect(
      avatars.resetAvatar(accountId, '无权限', { ...adminActor(), role: 'editor' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    const [event] = await appSql`
      select actor, internal_reason as "internalReason" from learner_identity_events
      where account_id = ${accountId} and action = 'learner.profile.avatar_reset'
    `
    expect(event).toEqual({ actor: 'admin', internalReason: '头像不适合展示' })
  })

  it('limits successful uploads within 24 hours', async () => {
    const { avatars, principal, advance } = await setup({ dailyUploadLimit: 2 })
    for (const color of ['#101010', '#202020']) {
      await avatars.uploadAvatar({
        principal,
        bytes: await photo(color),
        idempotencyKey: `avatar-${randomUUID()}`,
      })
    }
    const third = { principal, bytes: await photo('#303030') }
    await expect(
      avatars.uploadAvatar({ ...third, idempotencyKey: `avatar-${randomUUID()}` }),
    ).rejects.toMatchObject({ code: 'AVATAR_RATE_LIMITED' })
    advance(24 * 60 * 60_000 + 1)
    await expect(
      avatars.uploadAvatar({ ...third, idempotencyKey: `avatar-${randomUUID()}` }),
    ).resolves.toMatchObject({ customAvatarId: expect.any(String) })
  })

  it('deletes every avatar object on closure and retries when storage fails', async () => {
    const { identity, avatars, storage, principal, accountId, advance } = await setup()
    for (const color of ['#445566', '#665544']) {
      await avatars.uploadAvatar({
        principal,
        bytes: await photo(color),
        idempotencyKey: `avatar-${randomUUID()}`,
      })
    }
    const objectKeys = (await avatarRows(accountId)).map((row) => row.objectKey)
    const reauth = await identity.loginWithWechat('avatar-closure-code', 'accountClosure')
    if (reauth.purpose !== 'accountClosure') throw new Error('Expected closure proof')
    await identity.initiateClosure({
      closureReauthToken: reauth.closureReauthToken,
      confirmed: true,
      idempotencyKey: `avatar-close-${randomUUID()}`,
    })
    advance(7 * 24 * 60 * 60_000 + 1)

    const deleteIfMatch = storage.deleteIfMatch.bind(storage)
    storage.deleteIfMatch = async () => {
      throw new objectStorage.ObjectStorageError({
        message: 'Storage offline',
        category: 'unavailable',
      })
    }
    await expect(identity.finalizeDueClosures()).resolves.toEqual({ completed: 0, deferred: 1 })
    const [pending] = await appSql`select status from learner_accounts where id = ${accountId}`
    expect(pending).toEqual({ status: 'closure_pending' })

    storage.deleteIfMatch = deleteIfMatch
    advance(2 * 60_000)
    await expect(identity.finalizeDueClosures()).resolves.toEqual({ completed: 1, deferred: 0 })
    expect(await avatarRows(accountId)).toEqual([])
    for (const objectKey of objectKeys) {
      await expect(storage.getObject({ bucketRole: 'media', objectKey })).rejects.toMatchObject({
        category: 'not_found',
      })
    }
  })
})
