import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'wordbook-bulk-actions-integration-secret-at-least-32-chars'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })

let wordbookService: typeof import('@/modules/content/generation/wordbook-service')
let entitlements: typeof import('@/modules/wordbook-entitlements/service')
const fixture = { adminId: '', purposeId: '', themeId: '' }
const createdIds: string[] = []

const admin = () => ({ adminUserId: fixture.adminId, role: 'admin' as const })
const editor = () => ({ adminUserId: fixture.adminId, role: 'editor' as const })

async function createWordbook(
  input: { accessTier?: 'free' | 'paid'; archived?: boolean; release?: 'activated' | 'draft' } = {},
): Promise<string> {
  const suffix = randomUUID()
  const [wordbook] = await sql<Array<{ id: string }>>`
    insert into wordbooks (
      code, name, title_en, purpose_id, theme_id, cover_preset_key, access_tier, archived_at,
      created_by_admin_user_id
    ) values (
      ${`bulk-${suffix}`}, ${`批量${suffix.slice(0, 8)}`}, 'Bulk', ${fixture.purposeId},
      ${fixture.themeId}, 'arch-book', ${input.accessTier ?? 'free'},
      ${input.archived ? new Date() : null}, ${fixture.adminId}
    ) returning id
  `
  if (!wordbook) throw new Error('Failed to create wordbook')
  createdIds.push(wordbook.id)
  if (input.release === 'activated') {
    await sql`
      insert into wordbook_releases (
        wordbook_id, environment, version, status, release_notes, activated_at,
        created_by_admin_user_id, activated_by_admin_user_id
      ) values (${wordbook.id}, 'local', 1, 'active', 'Bulk', now(), ${fixture.adminId}, ${fixture.adminId})
    `
  }
  if (input.release === 'draft') {
    await sql`
      insert into wordbook_releases (
        wordbook_id, environment, version, status, release_notes, created_by_admin_user_id
      ) values (${wordbook.id}, 'local', 1, 'draft', 'Bulk', ${fixture.adminId})
    `
  }
  return wordbook.id
}

async function state(ids: string[]) {
  const rows = await sql<Array<{ id: string; access_tier: string; archived: boolean }>>`
    select id, access_tier, archived_at is not null as archived from wordbooks where id in ${sql(ids)}
  `
  return new Map(rows.map((row) => [row.id, { tier: row.access_tier, archived: row.archived }]))
}

async function audits(ids: string[], action: string) {
  const rows = await sql<Array<{ target_id: string; metadata: unknown }>>`
    select target_id, metadata from audit_logs where action = ${action} and target_id in ${sql(ids)}
  `
  return rows
}

beforeAll(async () => {
  wordbookService = await import('@/modules/content/generation/wordbook-service')
  entitlements = await import('@/modules/wordbook-entitlements/service')
  const [adminRow] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!adminRow) throw new Error('Bulk wordbook tests require an administrator')
  fixture.adminId = adminRow.id
  fixture.themeId = (await createTestContentTheme(sql, adminRow.id)).themeId
  fixture.purposeId = (await ensureTestLearningPurpose(sql)).id
})

afterAll(async () => {
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('bulk wordbook access tier', () => {
  it('changes only wordbooks on the other tier and audits each of them', async () => {
    const free = await createWordbook()
    const paid = await createWordbook({ accessTier: 'paid' })
    const result = await entitlements
      .createWordbookEntitlementService()
      .setWordbooksAccessTier(admin(), [free, paid], 'paid')

    expect(result).toEqual({ changedCount: 1, skippedCount: 1 })
    const after = await state([free, paid])
    expect(after.get(free)?.tier).toBe('paid')
    expect(after.get(paid)?.tier).toBe('paid')
    const rows = await audits([free, paid], 'wordbook.accessTier')
    expect(rows).toEqual([{ target_id: free, metadata: { from: 'free', to: 'paid' } }])
  })

  it('rejects the whole call when one wordbook is missing or the role cannot manage access', async () => {
    const free = await createWordbook()
    const service = entitlements.createWordbookEntitlementService()
    await expect(
      service.setWordbooksAccessTier(admin(), [free, randomUUID()], 'paid'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(service.setWordbooksAccessTier(editor(), [free], 'paid')).rejects.toBeDefined()
    await expect(
      service.setWordbooksAccessTier(admin(), [free, free], 'paid'),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await state([free])).get(free)?.tier).toBe('free')
    expect(await audits([free], 'wordbook.accessTier')).toEqual([])
  })
})

describe('bulk wordbook archive and restore', () => {
  it('archives the eligible selection and skips books already archived', async () => {
    const active = await createWordbook()
    const archived = await createWordbook({ archived: true })
    const result = await wordbookService.setWordbooksArchived([active, archived], true, editor())

    expect(result).toEqual({ changedCount: 1, skippedCount: 1 })
    const after = await state([active, archived])
    expect(after.get(active)?.archived).toBe(true)
    expect(
      (await audits([active, archived], 'wordbook.archived')).map((row) => row.target_id),
    ).toEqual([active])
  })

  it('writes nothing when any selected wordbook was published or has an open release draft', async () => {
    const eligible = await createWordbook()
    const published = await createWordbook({ release: 'activated' })
    const drafted = await createWordbook({ release: 'draft' })

    await expect(
      wordbookService.setWordbooksArchived([eligible, published], true, editor()),
    ).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: expect.stringContaining('已经发布过'),
    })
    await expect(
      wordbookService.setWordbooksArchived([eligible, drafted], true, editor()),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: expect.stringContaining('发布草稿') })
    expect((await state([eligible])).get(eligible)?.archived).toBe(false)
    expect(await audits([eligible], 'wordbook.archived')).toEqual([])

    const listed = await wordbookService.listWordbooks(
      { query: 'bulk-', archived: 'all', all: true },
      editor(),
    )
    const blocks = new Map(listed.items.map((item) => [item.id, item.archiveBlock]))
    expect(blocks.get(eligible)).toBeNull()
    expect(blocks.get(published)).toBe('published')
    expect(blocks.get(drafted)).toBe('release_draft')
  })

  it('restores archived wordbooks, including ones published before', async () => {
    const archived = await createWordbook({ archived: true, release: 'activated' })
    const active = await createWordbook()
    const result = await wordbookService.setWordbooksArchived([archived, active], false, editor())

    expect(result).toEqual({ changedCount: 1, skippedCount: 1 })
    expect((await state([archived])).get(archived)?.archived).toBe(false)
    expect(
      (await audits([archived, active], 'wordbook.restored')).map((row) => row.target_id),
    ).toEqual([archived])
  })

  it('keeps the single-book archive messages', async () => {
    const published = await createWordbook({ release: 'activated' })
    await expect(
      wordbookService.setWordbookArchived(published, true, editor()),
    ).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '已经发布过的词本不能归档',
    })
  })
})
