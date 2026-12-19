import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContentActor } from '@/modules/content/service'
import { wordbookCoverPresetKeys } from '@/modules/content/wordbook-cover-presets'
import { createTestContentTheme } from './fixtures/content-theme'

const runtimeUrl = process.env.DATABASE_URL
const migrationUrl = process.env.MIGRATION_DATABASE_URL
if (!runtimeUrl || !migrationUrl)
  throw new Error('Local application and migration URLs are required')
for (const url of [runtimeUrl, migrationUrl]) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Wordbook cover integration tests require local PostgreSQL')
  }
}
const sql = postgres(runtimeUrl, { max: 1 })
let service: typeof import('@/modules/content/generation/wordbook-service')
let themeId: string
let actor: ContentActor
const fixtureIds: string[] = []

beforeAll(async () => {
  service = await import('@/modules/content/generation/wordbook-service')
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Integration tests require an existing administrator')
  actor = { adminUserId: admin.id, role: 'editor', requestId: 'test-wordbook-covers' }
  const [source] =
    await sql`insert into content_sources(name,kind,license_note,created_by_admin_user_id) values (${randomUUID()},'manual','Test fixture',${admin.id}) returning id`
  if (!source) throw new Error('Missing cover fixture source')
  ;({ themeId } = await createTestContentTheme(sql, admin.id))
})

afterAll(async () => {
  if (fixtureIds.length) await sql`delete from wordbooks where id in ${sql(fixtureIds)}`
  await sql.end()
  const database = await import('@/db/client')
  await database.sql.end()
})

async function createFixture() {
  const result = await service.createWordbook(
    {
      name: `封面${randomUUID().slice(0, 8)}`,
      titleEn: `Cover test ${randomUUID().slice(0, 8)}`,
      newPurposeName: '托福',
      themeId,
    },
    actor,
  )
  fixtureIds.push(result.wordbookId)
  const book = await service.getWordbookDetail(result.wordbookId, {}, actor)
  if (!book) throw new Error('Created wordbook is missing')
  return book
}

describe('wordbook cover persistence', () => {
  it('assigns a registered cover once, exposes it in list/detail and preserves it across metadata and archive changes', async () => {
    const book = await createFixture()
    expect(wordbookCoverPresetKeys).toContain(book.cover.key)
    const listed = await service.listWordbooks({ query: book.name }, actor)
    expect(listed.items[0]?.cover).toEqual(book.cover)
    await service.updateWordbook(
      book.id,
      {
        name: `${book.name}改`,
        titleEn: book.titleEn,
        description: book.description ?? '',
      },
      actor,
    )
    await service.setWordbookArchived(book.id, true, actor)
    await service.setWordbookArchived(book.id, false, actor)
    // Renaming reprints the title, so only the assigned preset must survive.
    expect((await service.getWordbookDetail(book.id, {}, actor))?.cover.key).toBe(book.cover.key)
    const [audit] =
      await sql`select metadata from audit_logs where target_id = ${book.id} and action = 'wordbook.created'`
    expect(audit?.metadata.coverPresetKey).toBe(book.cover.key)
  })

  it('updates display metadata and writes the old and new keys atomically', async () => {
    const book = await createFixture()
    const next = wordbookCoverPresetKeys.find((key) => key !== book.cover.key)
    await service.updateWordbook(
      book.id,
      {
        name: book.name,
        titleEn: book.titleEn,
        description: book.description ?? '',
        coverPresetKey: next,
        expectedCoverPresetKey: book.cover.key,
      },
      actor,
    )
    const updated = await service.getWordbookDetail(book.id, {}, actor)
    expect(updated?.cover.key).toBe(next)
    expect(updated?.code).toBe(book.code)
    expect(updated?.createdAt).toEqual(book.createdAt)
    expect(updated?.members).toEqual(book.members)
    const audits =
      await sql`select metadata from audit_logs where target_id = ${book.id} and action = 'wordbook.cover_changed'`
    expect(audits.map((row) => row.metadata)).toEqual([
      {
        previousCoverPresetKey: book.cover.key,
        coverPresetKey: next,
      },
    ])
    await expect(
      service.updateWordbook(
        book.id,
        {
          name: 'Stale edit',
          titleEn: book.titleEn,
          description: book.description ?? '',
          coverPresetKey: book.cover.key,
          expectedCoverPresetKey: book.cover.key,
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await service.getWordbookDetail(book.id, {}, actor))?.name).toBe(book.name)
  })

  it('rejects invalid keys, missing concurrency input and unauthorized actors before writing', async () => {
    const book = await createFixture()
    for (const key of ['https://example.com/image.png', '../secret', 'unknown']) {
      await expect(
        service.updateWordbook(
          book.id,
          {
            name: 'Invalid',
            titleEn: book.titleEn,
            description: book.description ?? '',
            coverPresetKey: key,
            expectedCoverPresetKey: book.cover.key,
          },
          actor,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    }
    await expect(
      service.updateWordbook(
        book.id,
        {
          name: book.name,
          titleEn: book.titleEn,
          description: book.description ?? '',
          coverPresetKey: book.cover.key,
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    // Exercise a malformed authentication boundary at runtime; no supported role is read-only for content.
    await expect(
      Reflect.apply(service.updateWordbook, undefined, [
        book.id,
        { name: 'Unauthorized' },
        { ...actor, role: 'reader' },
      ]),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    expect((await service.getWordbookDetail(book.id, {}, actor))?.cover).toEqual(book.cover)
  })

  it('rolls back the cover and metadata when the audit actor cannot be persisted', async () => {
    const book = await createFixture()
    const next = wordbookCoverPresetKeys.find((key) => key !== book.cover.key)
    await expect(
      service.updateWordbook(
        book.id,
        {
          name: 'Must roll back',
          titleEn: book.titleEn,
          description: book.description ?? '',
          coverPresetKey: next,
          expectedCoverPresetKey: book.cover.key,
        },
        { ...actor, adminUserId: `missing-${randomUUID()}` },
      ),
    ).rejects.toThrow()
    const after = await service.getWordbookDetail(book.id, {}, actor)
    expect(after?.cover).toEqual(book.cover)
    expect(after?.name).toBe(book.name)
    expect(after?.updatedAt).toEqual(book.updatedAt)
  })

  it('serializes simultaneous changes so only one editor can replace the observed cover', async () => {
    const book = await createFixture()
    const alternatives = wordbookCoverPresetKeys.filter((key) => key !== book.cover.key).slice(0, 2)
    const results = await Promise.allSettled(
      alternatives.map((key) =>
        service.updateWordbook(
          book.id,
          {
            name: book.name,
            titleEn: book.titleEn,
            description: book.description ?? '',
            coverPresetKey: key,
            expectedCoverPresetKey: book.cover.key,
          },
          actor,
        ),
      ),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' },
    })
  })
})
