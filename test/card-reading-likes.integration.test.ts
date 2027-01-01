import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'card-reading-like-integration-secret-at-least-32-characters'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })

type Handlers = typeof import('@/modules/client-api/card-reading-like-handlers')
type Likes = typeof import('@/modules/card-reading-likes')
type Builder = typeof import('@/modules/content/release/snapshot-builder')
let handlers: Handlers
let likes: Likes
let builder: Builder

const anchor = {
  title: 'Digital Tools',
  titleZh: '数字工具',
  paragraphs: ['Tools help people work.', 'People adapt quickly.'],
  translationZh: '工具帮助人们工作。\n\n人们很快适应。',
  targetOccurrences: [{ paragraph: 1, text: 'Tools' }],
}

type ReaderResult = Awaited<
  ReturnType<
    import('@/modules/content/release/client-reader').ClientReleaseReader['getReleaseItem']
  >
>

const fixture = { adminId: '', wordId: '', revisionId: '', accounts: [] as string[] }
const items = new Map<string, ReaderResult>()
const itemIds = {
  current: randomUUID(),
  nextRelease: randomUUID(),
  edited: randomUUID(),
  revoked: randomUUID(),
  changed: randomUUID(),
  missing: randomUUID(),
}

function available(reading: object): ReaderResult {
  return {
    status: 'available',
    item: { wordId: fixture.wordId, snapshot: { card: { reading } } },
  } as never
}

function runtime(accountId: string) {
  return {
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account: { id: accountId } } as never
      },
    },
    releaseReader: {
      async getReleaseItem(releaseItemId: string) {
        return items.get(releaseItemId) ?? ({ status: 'unavailable' } as const)
      },
    },
    cardReadingLikes: likes.createCardReadingLikeService({
      repository: likes.createDrizzleCardReadingLikeRepository(),
      learnerIdentity: { requireCapability: async () => ({}) as never },
    }),
  }
}

async function call(
  method: 'GET' | 'PUT' | 'DELETE',
  accountId: string,
  releaseItemId: string,
  options: { key?: string | null; bearer?: boolean } = {},
) {
  const key = options.key === undefined ? randomUUID() : options.key
  const request = new Request(
    `http://127.0.0.1:3100/api/v1/release-items/${releaseItemId}/card-reading/like`,
    {
      method,
      headers: {
        ...(options.bearer === false ? {} : { authorization: 'Bearer integration-test' }),
        ...(method !== 'GET' && key ? { 'idempotency-key': key } : {}),
      },
    },
  )
  const handle =
    method === 'GET'
      ? handlers.handleGetCardReadingLike
      : method === 'PUT'
        ? handlers.handleLikeCardReading
        : handlers.handleUnlikeCardReading
  const response = await handle(request, { releaseItemId }, runtime(accountId))
  return { status: response.status, body: await response.json() }
}

async function createAccount() {
  const [account] = await sql<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Failed to create learner account')
  return account.id
}

beforeAll(async () => {
  ;[handlers, likes, builder] = await Promise.all([
    import('@/modules/client-api/card-reading-like-handlers'),
    import('@/modules/card-reading-likes'),
    import('@/modules/content/release/snapshot-builder'),
  ])
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Card reading like tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID()
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Likes ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id}) returning id
  `
  if (!source) throw new Error('Failed to create source')
  const { themeId, scopeId } = await createTestContentTheme(sql, admin.id)
  const purpose = await ensureTestLearningPurpose(sql)
  const [word] = await sql<Array<{ id: string }>>`
    insert into words (lemma, normalized_lemma, created_by_admin_user_id)
    values (${`like-${suffix}`}, ${`like-${suffix}`}, ${admin.id}) returning id
  `
  if (!word) throw new Error('Failed to create word')
  fixture.wordId = word.id
  const [revision] = await sql<Array<{ id: string }>>`
    insert into word_revisions (
      word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
      status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at
    ) values (
      ${word.id}, ${purpose.id}, ${themeId}, ${scopeId}, 'manual', 1, 'approved', ${'b'.repeat(64)},
      ${admin.id}, ${admin.id}, now()
    ) returning id
  `
  if (!revision) throw new Error('Failed to create revision')
  fixture.revisionId = revision.id
  await sql`
    insert into word_revision_contexts (
      word_revision_id, context_key, kind, position, title, title_zh, paragraphs, translation_zh,
      word_count, target_occurrences, originality_statement
    ) values (
      ${revision.id}, 'anchor', 'anchor_reading', 1, ${anchor.title}, ${anchor.titleZh},
      ${sql.json(anchor.paragraphs)}, ${anchor.translationZh}, 7,
      ${sql.json(anchor.targetOccurrences)}, '原创'
    )
  `
  const reading = builder.cardReadingFromAnchor(anchor)
  if (!reading) throw new Error('Fixture anchor reading is incomplete')
  const edited = builder.cardReadingFromAnchor({
    ...anchor,
    paragraphs: ['Tools help people.', 'People adapt quickly.'],
  })
  if (!edited) throw new Error('Edited anchor reading is incomplete')
  items.set(itemIds.current, available(reading))
  // The next Release re-freezes the same reading with new audio: same like target.
  items.set(itemIds.nextRelease, available({ ...reading, audioAssetId: 'audio-new' }))
  items.set(itemIds.edited, available(edited))
  items.set(itemIds.revoked, { status: 'revoked' })
  items.set(itemIds.changed, { status: 'releaseChanged', currentReleaseId: 'release-2' })
  for (let index = 0; index < 3; index += 1) fixture.accounts.push(await createAccount())
})

afterAll(async () => {
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('card reading likes (ADR 0097)', () => {
  it('likes once per account, unlikes, and counts distinct accounts', async () => {
    const [first, second] = fixture.accounts as [string, string]
    expect((await call('GET', first, itemIds.current)).body.like).toEqual({
      count: 0,
      likedByMe: false,
    })
    expect(await call('PUT', first, itemIds.current)).toMatchObject({
      status: 200,
      body: { like: { count: 1, likedByMe: true } },
    })
    expect((await call('PUT', first, itemIds.current)).body.like).toEqual({
      count: 1,
      likedByMe: true,
    })
    expect((await call('PUT', second, itemIds.current)).body.like).toEqual({
      count: 2,
      likedByMe: true,
    })
    expect((await call('DELETE', second, itemIds.current)).body.like).toEqual({
      count: 1,
      likedByMe: false,
    })
    expect((await call('DELETE', second, itemIds.current)).body.like).toEqual({
      count: 1,
      likedByMe: false,
    })
    expect((await call('GET', second, itemIds.current)).body.like).toEqual({
      count: 1,
      likedByMe: false,
    })
  })

  it('keeps the count across Releases and audio, and starts again for edited text', async () => {
    const [first] = fixture.accounts as [string]
    expect((await call('GET', first, itemIds.nextRelease)).body.like).toEqual({
      count: 1,
      likedByMe: true,
    })
    expect((await call('GET', first, itemIds.edited)).body.like).toEqual({
      count: 0,
      likedByMe: false,
    })
  })

  it('replays an idempotency key and rejects it for the opposite action', async () => {
    const third = fixture.accounts[2] as string
    const key = randomUUID()
    expect((await call('PUT', third, itemIds.current, { key })).body.like).toEqual({
      count: 2,
      likedByMe: true,
    })
    expect((await call('PUT', third, itemIds.current, { key })).body.like).toEqual({
      count: 2,
      likedByMe: true,
    })
    expect(await call('DELETE', third, itemIds.current, { key })).toMatchObject({
      status: 409,
      body: { code: 'IDEMPOTENCY_CONFLICT' },
    })
    expect(await call('PUT', third, itemIds.current, { key: null })).toMatchObject({
      status: 400,
    })
  })

  it('follows the release item states of the content endpoint', async () => {
    const [first] = fixture.accounts as [string]
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      expect(await call(method, first, itemIds.revoked)).toMatchObject({
        status: 410,
        body: { code: 'RELEASE_REVOKED' },
      })
      expect(await call(method, first, 'malformed')).toMatchObject({ status: 422 })
      expect(await call(method, first, itemIds.missing)).toMatchObject({
        status: 404,
        body: { code: 'RELEASE_ITEM_NOT_FOUND' },
      })
      expect(await call(method, first, itemIds.changed)).toMatchObject({
        status: 409,
        body: { code: 'RELEASE_CHANGED', details: { currentReleaseId: 'release-2' } },
      })
      expect(await call(method, first, itemIds.current, { bearer: false })).toMatchObject({
        status: 401,
      })
    }
  })

  it('shows operators the count of the viewed Revision reading', async () => {
    const actor = { adminUserId: fixture.adminId, role: 'editor' as const }
    expect(await likes.countRevisionCardReadingLikes(fixture.revisionId, actor)).toBe(2)
    expect(await likes.countRevisionCardReadingLikes(randomUUID(), actor)).toBeNull()
  })

  it('deletes the account likes on irreversible closure, repeatably', async () => {
    const [first, second] = fixture.accounts as [string, string]
    const participant = likes.createCardReadingLikeClosureParticipant(
      likes.createDrizzleCardReadingLikeRepository(),
    )
    expect(participant.key).toBe('card-reading-likes')
    await participant.finalize({ accountId: first } as never)
    await participant.finalize({ accountId: first } as never)
    expect((await call('GET', second, itemIds.current)).body.like).toEqual({
      count: 1,
      likedByMe: false,
    })
  })
})
