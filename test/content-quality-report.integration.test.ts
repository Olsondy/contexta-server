import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { QUALITY_RULESET_VERSION } from '@/modules/content/quality/contracts'
import type { ContentActor } from '@/modules/content/service-contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'quality-report-integration-secret-at-least-32-characters'
const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, prepare: false })
const readerUrl = new URL(process.env.DATABASE_URL ?? '')
readerUrl.username = process.env.CONTEXTA_MCP_READER_ROLE ?? ''
readerUrl.password = process.env.CONTEXTA_MCP_READER_PASSWORD ?? ''
readerUrl.searchParams.set('options', '-c default_transaction_read_only=on')
const readerSql = postgres(readerUrl.toString(), { max: 1, prepare: false })
const reader = drizzle(readerSql, { schema })
let loadReport: typeof import('@/modules/content/quality/report-service').loadRevisionQualityReport
let loadQuality: typeof import('@/modules/content/quality/report-service').loadRevisionQuality
let backfill: typeof import('@/modules/content/quality/report-service').backfillContentQuality
let actor: ContentActor
let wordId: string
let purposeId: string
let themeId: string
let themeScopeId: string
let revisionNumber = 0
const hash = 'a'.repeat(64)

beforeAll(async () => {
  loadReport = (await import('@/modules/content/quality/report-service')).loadRevisionQualityReport
  loadQuality = (await import('@/modules/content/quality/report-service')).loadRevisionQuality
  backfill = (await import('@/modules/content/quality/report-service')).backfillContentQuality
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Integration administrator missing')
  actor = { adminUserId: admin.id, role: 'admin' }
  const name = `quality-report-${randomUUID()}`
  const [source] = await sql<{ id: string }[]>`
    insert into content_sources(name,kind,license_note,created_by_admin_user_id)
    values (${name},'manual','Original integration fixture',${admin.id}) returning id
  `
  if (!source) throw new Error('Integration source missing')
  const theme = await createTestContentTheme(sql, admin.id)
  themeId = theme.themeId
  themeScopeId = theme.scopeId
  purposeId = (await ensureTestLearningPurpose(sql)).id
  const [word] = await sql<{ id: string }[]>`
    insert into words(lemma,normalized_lemma,created_by_admin_user_id)
    values (${name},${name},${admin.id}) returning id
  `
  if (!word) throw new Error('Integration word missing')
  wordId = word.id
})

afterAll(async () => {
  await readerSql.end()
  await sql.end()
})

async function revision(
  options: { status?: 'draft' | 'in_review' | 'approved'; hash?: string } = {},
) {
  const revisionHash = options.hash ?? hash
  const [row] = await sql<{ id: string }[]>`
    insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,
      creation_method,revision_number,status,content_hash,created_by_admin_user_id)
    values (${wordId},${purposeId},${themeId},${themeScopeId},
      'manual',${++revisionNumber},${options.status ?? 'draft'},${revisionHash},${actor.adminUserId}) returning id
  `
  if (!row) throw new Error('Integration revision missing')
  return row.id
}

async function report(
  revisionId: string,
  options: { contentHash?: string; ruleset?: string; createdAt?: string } = {},
) {
  const id = randomUUID()
  await sql`
    insert into content_quality_reports(id,word_revision_id,content_hash,ruleset_version,
      grade,score,action,blocker_count,major_count,minor_count,hint_count,findings,created_at)
    values (${id},${revisionId},${options.contentHash ?? hash},
      ${options.ruleset ?? QUALITY_RULESET_VERSION},'A',100,'sample_review',
      0,0,0,0,'[]',${options.createdAt ?? '2026-11-18T00:00:00Z'})
  `
  return id
}

describe('stored quality report PostgreSQL reads', () => {
  it('prefers the exact current snapshot over a newer historical report using a read-only role', async () => {
    const id = await revision()
    const currentId = await report(id)
    await report(id, { ruleset: 'quality-ruleset.v3', createdAt: '2026-11-18T01:00:00Z' })
    await report(id, { contentHash: 'b'.repeat(64), createdAt: '2026-11-18T02:00:00Z' })
    const [readOnly] = await readerSql`show transaction_read_only`
    expect(readOnly?.transaction_read_only).toBe('on')
    const view = await loadReport(wordId, id, actor, reader)
    expect(view.status).toBe('ready')
    expect(view.report?.id).toBe(currentId)
    expect(view.scope).toMatchObject({ wordId, purposeId, themeId, revisionId: id })
    expect(JSON.stringify(view)).not.toMatch(/"score"|"penalty"|"statistics"/u)
    const [count] =
      await sql`select count(*)::int as count from content_quality_reports where word_revision_id=${id}`
    expect(count?.count).toBe(3)
  })

  it.each(['content', 'rules'] as const)('marks a historical %s snapshot stale', async (kind) => {
    const id = await revision()
    const reportId = await report(id, {
      contentHash: kind === 'content' ? 'b'.repeat(64) : hash,
      ruleset: kind === 'rules' ? 'quality-ruleset.v3' : QUALITY_RULESET_VERSION,
    })
    const view = await loadReport(wordId, id, actor, reader)
    expect(view.status).toBe('stale')
    expect(view.report?.id).toBe(reportId)
    expect(view.contentChanged).toBe(kind === 'content')
    expect(view.rulesChanged).toBe(kind === 'rules')
  })

  it('leaves a missing report unrated without creating one', async () => {
    const id = await revision()
    expect((await loadReport(wordId, id, actor, reader)).status).toBe('unrated')
    const [count] =
      await sql`select count(*)::int as count from content_quality_reports where word_revision_id=${id}`
    expect(count?.count).toBe(0)
  })

  it('rejects a Revision from another word instead of returning its report', async () => {
    const id = await revision()
    await report(id)
    await expect(loadReport(randomUUID(), id, actor, reader)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('backfills every visible Revision, including approved and historical versions', async () => {
    const candidates = [
      await revision({ status: 'approved', hash: 'b'.repeat(64) }),
      await revision({ status: 'in_review', hash: 'c'.repeat(64) }),
      await revision({ status: 'draft', hash: 'd'.repeat(64) }),
    ]
    const before = await sql<
      { id: string; status: string; submitted_at: string | null; approved_at: string | null }[]
    >`
      select id, status, submitted_at, approved_at
      from word_revisions
      where id in ${sql(candidates)}
      order by revision_number
    `

    for (let attempt = 0; attempt < 3; attempt += 1) await backfill(Date.now() + attempt)

    const reports = await sql<
      { revision_id: string; content_hash: string; ruleset_version: string }[]
    >`
      select word_revision_id as revision_id, content_hash, ruleset_version
      from content_quality_reports
      where word_revision_id in ${sql(candidates)}
      order by word_revision_id
    `
    expect(reports).toHaveLength(candidates.length)
    expect(new Set(reports.map((row) => row.ruleset_version))).toEqual(
      new Set([QUALITY_RULESET_VERSION]),
    )
    expect(new Set(reports.map((row) => row.revision_id))).toEqual(new Set(candidates))

    const after = await sql<
      { id: string; status: string; submitted_at: string | null; approved_at: string | null }[]
    >`
      select id, status, submitted_at, approved_at
      from word_revisions
      where id in ${sql(candidates)}
      order by revision_number
    `
    expect(after).toEqual(before)
    expect(loadQuality).toBeTypeOf('function')
    expect(await loadQuality(candidates, (await import('@/db/client')).db)).toHaveProperty(
      'size',
      candidates.length,
    )
  })
})
