import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { businessDayBounds } from '@/lib/business-calendar'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for database integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
const port = requireEnvironment('CONTEXTA_DATABASE_PORT')
const database = requireEnvironment('CONTEXTA_DATABASE_NAME')
const appRole = requireEnvironment('CONTEXTA_APP_ROLE')
const appPassword = requireEnvironment('CONTEXTA_APP_PASSWORD')

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

// 领域服务通过 db/client 消费 DATABASE_URL；必须在动态导入服务前注入。
process.env.DATABASE_URL = connectionUrl(appRole, appPassword)
process.env.BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ?? 'integration-test-secret-at-least-32-characters'

const admin: postgres.Sql = postgres(connectionUrl(appRole, appPassword), { max: 1 })

type ContentService = typeof import('@/modules/content/service')
type WordbookService = typeof import('@/modules/content/generation/wordbook-service')
let content: ContentService
let wordbooks: WordbookService

let themeId = ''
let scopeId = ''
let adminUserId = ''
let adminRole: 'editor' | 'publisher' | 'admin' = 'admin'

const createdSourceIds: string[] = []
const createdWordIds: string[] = []
const createdWordbookIds: string[] = []

/** Inserts an empty pre-generation Draft under a purpose; generation normally creates these. */
async function insertDraftRevision(wordId: string, purposeId: string) {
  const [revision] = await admin<Array<{ id: string }>>`
    insert into word_revisions (word_id, purpose_id, theme_id, theme_scope_revision_id, revision_number, created_by_admin_user_id)
    values (${wordId}, ${purposeId}, ${themeId}, ${scopeId}, 1, ${adminUserId})
    returning id
  `
  if (!revision) throw new Error('Failed to insert a Draft revision fixture')
  return revision.id
}

function actor(role = adminRole) {
  return { adminUserId, role, requestId: 'req_integration_test' }
}

beforeAll(async () => {
  ;[content, wordbooks] = await Promise.all([
    import('@/modules/content/service'),
    import('@/modules/content/generation/wordbook-service'),
  ])
  const [row] = await admin<Array<{ id: string; role: string }>>`
    select id, role from admin_users order by created_at limit 1
  `
  if (!row) throw new Error('The integration database requires a bootstrap administrator')
  adminUserId = row.id
  adminRole = row.role === 'editor' || row.role === 'publisher' ? row.role : 'admin'
})

afterAll(async () => {
  if (createdWordbookIds.length > 0) {
    await admin`delete from wordbook_words where wordbook_id in ${admin(createdWordbookIds)}`
    await admin`delete from wordbooks where id in ${admin(createdWordbookIds)}`
  }
  // Revision 先删，避免词条外键引用；审计记录 append-only，按约定保留。
  if (createdWordIds.length > 0) {
    await admin`
      delete from word_revisions where word_id in ${admin(createdWordIds)}
    `
    await admin`
      delete from words where id in ${admin(createdWordIds)}
    `
  }
  if (createdSourceIds.length > 0) {
    // Sources with append-only theme history are removed by isolated schema teardown.
  }
  await admin.end()
})

describe('content sources and words service', () => {
  it('offers archived sources and sources beyond the creation picker limit for filtering', async () => {
    const prefix = `filter-source-${Date.now()}`
    const rows = await admin<Array<{ id: string; name: string }>>`
      insert into content_sources (name, kind, license_note, archived_at, created_by_admin_user_id)
      select ${prefix} || '-' || lpad(i::text, 3, '0'), 'manual', 'filter integration fixture',
        case when i = 101 then now() else null end, ${adminUserId}
      from generate_series(1, 101) as i
      returning id, name
    `
    createdSourceIds.push(...rows.map((row) => row.id))
    const options = await content.listContentSourceFilterOptions(actor())
    expect(options.filter((option) => option.name.startsWith(prefix))).toHaveLength(101)
    const archived = rows.find((row) => row.name.endsWith('-101'))
    expect(options.find((option) => option.id === archived?.id)).toMatchObject({ archived: true })
    const creationOptions = await content.listActiveContentSourceOptions(actor())
    expect(creationOptions.some((option) => option.id === archived?.id)).toBe(false)
    expect(creationOptions.filter((option) => option.name.startsWith(prefix))).toHaveLength(100)
  })

  it('creates a source and rejects duplicate names', async () => {
    const { sourceId } = await content.createContentSource(
      {
        name: 'integration-test-source',
        kind: 'manual',
        referenceUrl: '',
        licenseNote: 'integration test only',
      },
      actor(),
    )
    createdSourceIds.push(sourceId)
    expect(sourceId).toBeTypeOf('string')
    ;({ themeId, scopeId } = await createTestContentTheme(admin, adminUserId))

    await expect(
      content.createContentSource(
        {
          name: 'integration-test-source',
          kind: 'manual',
          referenceUrl: '',
          licenseNote: 'integration test only',
        },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('creates a word without a blank revision and rejects duplicate lemmas', async () => {
    const sourceId = createdSourceIds[0]
    if (!sourceId) throw new Error('missing source id')

    const { wordId } = await content.createWord({ lemma: '  Integration Testword ' }, actor())
    createdWordIds.push(wordId)

    const detail = await content.getWordDetail(wordId, actor())
    expect(detail?.lemma).toBe('Integration Testword')
    expect(detail?.revisions).toHaveLength(0)

    await expect(
      content.createWord({ lemma: 'integration testword' }, actor()),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('lists a newly registered word without a latest revision', async () => {
    const result = await content.listWords({ query: 'integration', archived: 'active' }, actor())
    const created = result.items.find((word) => word.lemma === 'Integration Testword')
    expect(created?.latestRevisionStatus).toBeNull()
  })

  it('keeps source-free word registration independent of archived content sources', async () => {
    const sourceId = createdSourceIds[0]
    if (!sourceId) throw new Error('missing source id')

    await content.setContentSourceArchived(sourceId, true, actor())
    const registered = await content.createWord({ lemma: 'archived-source-word' }, actor())
    createdWordIds.push(registered.wordId)
    expect(registered.wordId).toBeTruthy()
    await content.setContentSourceArchived(sourceId, false, actor())
  })
})

describe('word list status and creation-time filters', () => {
  const ids: Record<'mixed' | 'approved' | 'empty' | 'otherPurpose' | 'sameTime', string> = {
    mixed: '',
    approved: '',
    empty: '',
    otherPurpose: '',
    sameTime: '',
  }
  let firstPurposeId = ''

  async function insertRevision(
    wordId: string,
    purposeId: string,
    revisionNumber: number,
    status: 'draft' | 'in_review' | 'approved',
  ) {
    await admin`
      insert into word_revisions
        (word_id, purpose_id, theme_id, theme_scope_revision_id, revision_number, status, created_by_admin_user_id)
      values (${wordId}, ${purposeId}, ${themeId}, ${scopeId}, ${revisionNumber}, ${status}, ${adminUserId})
    `
  }

  async function lemmas(input: Omit<Parameters<ContentService['listWords']>[0], 'query'>) {
    const result = await content.listWords({ ...input, query: 'filterprobe' }, actor())
    return { lemmas: result.items.map((word) => word.lemma), total: result.total }
  }

  beforeAll(async () => {
    const sourceId = createdSourceIds[0]
    if (!sourceId) throw new Error('missing source id')
    for (const key of Object.keys(ids) as Array<keyof typeof ids>) {
      const result = await content.createWord({ lemma: `filterprobe ${key}` }, actor())
      ids[key] = result.wordId
      createdWordIds.push(result.wordId)
    }
    const [first, second] = await Promise.all([
      ensureTestLearningPurpose(admin),
      ensureTestLearningPurpose(admin, '列表筛选测试用途'),
    ])
    if (!first || !second) throw new Error('missing learning purposes')
    firstPurposeId = first.id
    // mixed: the first purpose was approved, then reopened as a draft; the second awaits review.
    await insertRevision(ids.mixed, first.id, 1, 'approved')
    await insertRevision(ids.mixed, second.id, 2, 'in_review')
    await insertRevision(ids.mixed, first.id, 3, 'draft')
    await insertRevision(ids.approved, first.id, 1, 'approved')
    await insertRevision(ids.otherPurpose, second.id, 1, 'draft')
    // Asia/Shanghai is UTC+8: 2026-03-02 runs from 03-01T16:00Z to 03-02T16:00Z.
    const createdAt = {
      mixed: '2026-03-01T15:59:59.999Z',
      approved: '2026-03-01T16:00:00.000Z',
      empty: '2026-03-02T15:59:59.999Z',
      otherPurpose: '2026-03-03T00:00:00.000Z',
      sameTime: '2026-03-03T00:00:00.000Z',
    }
    for (const key of Object.keys(ids) as Array<keyof typeof ids>) {
      await admin`update words set created_at = ${createdAt[key]} where id = ${ids[key]}`
    }
  })

  it('matches any purpose latest status when no purpose is chosen', async () => {
    expect((await lemmas({ contentStatus: 'draft' })).lemmas.sort()).toEqual([
      'filterprobe mixed',
      'filterprobe otherPurpose',
    ])
    expect((await lemmas({ contentStatus: 'in_review' })).lemmas).toEqual(['filterprobe mixed'])
    // The reopened purpose's older approval does not count.
    expect((await lemmas({ contentStatus: 'approved' })).lemmas).toEqual(['filterprobe approved'])
    expect((await lemmas({ contentStatus: 'none' })).lemmas.sort()).toEqual([
      'filterprobe empty',
      'filterprobe sameTime',
    ])
  })

  it('filters parent words by purpose and keeps content from that purpose only', async () => {
    const result = await content.listWords(
      { query: 'filterprobe', purposeId: firstPurposeId, pageSize: 1 },
      actor(),
    )
    expect(result.total).toBe(2)
    expect(result.items.map((word) => word.id)).toEqual([ids.approved])
    const all = await content.listWords(
      { query: 'filterprobe', purposeId: firstPurposeId },
      actor(),
    )
    expect(all.items.map((word) => word.id).sort()).toEqual([ids.approved, ids.mixed].sort())
    expect(
      all.items.every((word) => word.purposes.every((p) => p.purposeId === firstPurposeId)),
    ).toBe(true)
  })

  it('matches the chosen purpose latest status and excludes unrelated words from none', async () => {
    expect((await lemmas({ purposeId: firstPurposeId, contentStatus: 'draft' })).lemmas).toEqual([
      'filterprobe mixed',
    ])
    expect(
      (await lemmas({ purposeId: firstPurposeId, contentStatus: 'in_review' })).lemmas,
    ).toEqual([])
    expect(
      (await lemmas({ purposeId: firstPurposeId, contentStatus: 'none' })).lemmas.sort(),
    ).toEqual([])
  })

  it('includes pending members without content and excludes archived memberships and books', async () => {
    const book = await wordbooks.createWordbook(
      {
        name: '用途筛选待处理',
        titleEn: 'Purpose Filter Pending Members',
        purposeId: firstPurposeId,
        themeId,
      },
      actor(),
    )
    createdWordbookIds.push(book.wordbookId)
    await wordbooks.addWordbookMembers(book.wordbookId, { wordIds: [ids.empty] }, actor())
    expect(await lemmas({ purposeId: firstPurposeId, contentStatus: 'none' })).toEqual({
      lemmas: ['filterprobe empty'],
      total: 1,
    })
    const result = await content.listWords(
      { query: 'filterprobe', purposeId: firstPurposeId },
      actor(),
    )
    expect(result.total).toBe(3)
    expect(result.items.find((word) => word.id === ids.empty)?.purposes).toEqual([])
    await admin`update wordbook_words set archived_at=now() where wordbook_id=${book.wordbookId}`
    expect((await lemmas({ purposeId: firstPurposeId })).total).toBe(2)
    await admin`update wordbook_words set archived_at=null where wordbook_id=${book.wordbookId}`
    await admin`update wordbooks set archived_at=now() where id=${book.wordbookId}`
    expect((await lemmas({ purposeId: firstPurposeId })).total).toBe(2)
  })

  it('filters whole system-time-zone days, including the end day', async () => {
    const day = businessDayBounds('2026-03-02', 'Asia/Shanghai')
    const result = await lemmas({ createdFrom: day.start, createdBefore: day.end })
    expect(result.lemmas).toEqual(['filterprobe empty', 'filterprobe approved'])
    expect(result.total).toBe(2)
  })

  it('combines filters, counts the filtered total and orders by creation time', async () => {
    const from = businessDayBounds('2026-03-01', 'Asia/Shanghai').start
    const before = businessDayBounds('2026-03-03', 'Asia/Shanghai').end
    const drafts = await lemmas({
      contentStatus: 'draft',
      createdFrom: from,
      createdBefore: before,
    })
    expect(drafts).toEqual({
      lemmas: ['filterprobe otherPurpose', 'filterprobe mixed'],
      total: 2,
    })

    const all = await lemmas({})
    const sameMoment = [ids.otherPurpose, ids.sameTime].sort().reverse()
    expect(all.lemmas.slice(0, 2)).toEqual(
      sameMoment.map((id) =>
        id === ids.sameTime ? 'filterprobe sameTime' : 'filterprobe otherPurpose',
      ),
    )
    expect(all.lemmas.slice(2)).toEqual([
      'filterprobe empty',
      'filterprobe approved',
      'filterprobe mixed',
    ])
  })
})

describe('revision review flow', () => {
  let wordId = ''
  let revisionId = ''

  beforeAll(async () => {
    const sourceId = createdSourceIds[0]
    if (!sourceId) throw new Error('missing source id')
    const result = await content.createWord({ lemma: 'review flow word' }, actor())
    wordId = result.wordId
    createdWordIds.push(wordId)
    const purpose = await ensureTestLearningPurpose(admin)
    revisionId = await insertDraftRevision(wordId, purpose.id)
  })

  it('forbids creating the next revision while one is unfinished', async () => {
    await expect(content.createNextWordRevision(wordId, actor())).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })
  })

  it('forbids editors from approving or returning', async () => {
    if (adminRole !== 'editor') {
      await expect(content.approveWordRevision(revisionId, actor('editor'))).rejects.toMatchObject({
        code: 'INSUFFICIENT_PERMISSION',
      })
      await expect(
        content.returnWordRevision(revisionId, 'not allowed', actor('editor')),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    }
  })

  it('keeps an incomplete pre-generation Draft out of review', async () => {
    await expect(
      content.submitWordRevision(revisionId, 'first submission', actor()),
    ).rejects.toMatchObject({
      code: 'INVALID_STATE',
      fieldErrors: {
        [revisionId]: expect.arrayContaining(['frozen_contract_missing', 'content_missing']),
      },
    })

    const detail = await content.getWordDetail(wordId, actor())
    expect(detail?.revisions[0]?.status).toBe('draft')
  })

  it('does not approve or clone an incomplete Draft', async () => {
    await expect(content.approveWordRevision(revisionId, actor())).rejects.toMatchObject({
      code: 'INVALID_REVISION_TRANSITION',
    })
    await expect(content.createNextWordRevision(wordId, actor())).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })
  })

  it('does not audit rejected transitions and preserves existing audit rows', async () => {
    const rows = await admin<Array<{ action: string; count: string }>>`
      select action, count(*)::text as count
      from audit_logs
      where target_id = ${wordId} or metadata->>'wordId' = ${wordId}
      group by action
    `
    const counts = new Map(rows.map((row) => [row.action, Number(row.count)]))
    expect(counts.get('word.created')).toBeGreaterThanOrEqual(1)
    expect(counts.get('word_revision.submitted')).toBeUndefined()
    expect(counts.get('word_revision.approved')).toBeUndefined()

    await expect(
      admin`update audit_logs set action = 'mutated' where target_id = ${wordId}`,
    ).rejects.toMatchObject({ code: '55000' })
  })
})

describe('wordbook review preparation', () => {
  it('paginates members at 50 and rejects an ineligible batch without partial updates', async () => {
    const sourceId = createdSourceIds[0]
    if (!sourceId) throw new Error('missing source id')
    const prefix = `bulk-page-${Date.now()}`
    const wordIds: string[] = []
    for (let index = 0; index < 51; index += 1) {
      const created = await content.createWord(
        { lemma: `${prefix}-${String(index).padStart(2, '0')}` },
        actor(),
      )
      wordIds.push(created.wordId)
      createdWordIds.push(created.wordId)
    }
    const createdWordbook = await wordbooks.createWordbook(
      {
        name: `批量审核${prefix.slice(0, 8)}`,
        titleEn: `Bulk review pagination ${prefix}`,
        description: '',
        newPurposeName: '托福',
        themeId,
      },
      actor(),
    )
    createdWordbookIds.push(createdWordbook.wordbookId)
    const firstWordIds = wordIds.slice(0, 20)
    const laterWordIds = wordIds.slice(20)
    const memberOrder = async () => {
      const rows = await admin<Array<{ wordId: string; position: number }>>`
        select word_id as "wordId", position from wordbook_words
        where wordbook_id = ${createdWordbook.wordbookId} order by position
      `
      expect(rows.map((row) => row.position)).toEqual(rows.map((_, index) => index + 1))
      return rows.map((row) => row.wordId)
    }
    await wordbooks.addWordbookMembers(
      createdWordbook.wordbookId,
      { wordIds: firstWordIds },
      actor(),
    )
    const firstOrder = await memberOrder()
    expect(firstOrder).not.toEqual(firstWordIds)
    expect(new Set(firstOrder)).toEqual(new Set(firstWordIds))
    // Later words are shuffled among themselves and never move current members.
    await wordbooks.addWordbookMembers(
      createdWordbook.wordbookId,
      { wordIds: laterWordIds },
      actor(),
    )
    const fullOrder = await memberOrder()
    expect(fullOrder.slice(0, 20)).toEqual(firstOrder)
    expect(fullOrder.slice(20)).not.toEqual(laterWordIds)
    expect(new Set(fullOrder.slice(20))).toEqual(new Set(laterWordIds))

    const firstPage = await wordbooks.getWordbookDetail(
      createdWordbook.wordbookId,
      { memberPage: 1 },
      actor(),
    )
    const secondPage = await wordbooks.getWordbookDetail(
      createdWordbook.wordbookId,
      { memberPage: 2 },
      actor(),
    )
    expect(firstPage).toMatchObject({ memberTotal: 51, memberPage: 1, memberPageSize: 50 })
    expect(firstPage?.members).toHaveLength(50)
    expect(firstPage?.members.every((member) => member.reviewBlockReason === 'no_revision')).toBe(
      true,
    )
    expect(secondPage).toMatchObject({ memberTotal: 51, memberPage: 2, memberPageSize: 50 })
    expect(secondPage?.members).toHaveLength(1)

    const purpose = await ensureTestLearningPurpose(admin)
    const revisionIds = await Promise.all(
      wordIds.slice(0, 2).map((wordId) => insertDraftRevision(wordId, purpose.id)),
    )

    await expect(
      content.submitWordbookRevisions(
        { wordbookId: createdWordbook.wordbookId, revisionIds },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    const unchanged = await admin<Array<{ id: string; status: string }>>`
      select id, status from word_revisions where id in ${admin(revisionIds)}
    `
    expect(unchanged).toHaveLength(2)
    expect(unchanged.every((revision) => revision.status === 'draft')).toBe(true)
    const [audit] = await admin<Array<{ count: number }>>`
      select count(*)::int as count from audit_logs
      where action = 'word_revisions.bulk_submitted'
        and target_id = ${createdWordbook.wordbookId}
    `
    expect(audit?.count).toBe(0)
  })
})

describe('bulk return to draft', () => {
  async function revisionsWithStatuses(prefix: string, statuses: string[], purposeId: string) {
    const fixtures: Array<{ wordId: string; revisionId: string; status: string }> = []
    for (const [index, status] of statuses.entries()) {
      const { wordId } = await content.createWord({ lemma: `${prefix}-${index}` }, actor())
      createdWordIds.push(wordId)
      const [revision] = await admin<Array<{ id: string }>>`
        insert into word_revisions (word_id, purpose_id, theme_id, theme_scope_revision_id, revision_number, status, created_by_admin_user_id)
        values (${wordId}, ${purposeId}, ${themeId}, ${scopeId}, 1, ${status}, ${adminUserId})
        returning id
      `
      if (!revision) throw new Error('Failed to insert a revision fixture')
      fixtures.push({ wordId, revisionId: revision.id, status })
    }
    return fixtures
  }

  async function statuses(revisionIds: string[]) {
    const rows = await admin<Array<{ id: string; status: string; note: string | null }>>`
      select id, status, note from word_revisions where id in ${admin(revisionIds)}
    `
    return new Map(rows.map((row) => [row.id, row]))
  }

  async function returnedAudits(revisionIds: string[]) {
    const [row] = await admin<Array<{ count: number }>>`
      select count(*)::int as count from audit_logs
      where action = 'word_revision.returned' and target_id in ${admin(revisionIds)}
    `
    return row?.count ?? 0
  }

  it('returns only the in-review revisions with one reason, auditing each', async () => {
    const purpose = await ensureTestLearningPurpose(admin)
    const fixtures = await revisionsWithStatuses(
      `bulk-return-${Date.now()}`,
      ['in_review', 'in_review', 'draft', 'approved'],
      purpose.id,
    )
    const revisionIds = fixtures.map((fixture) => fixture.revisionId)

    const result = await content.returnWordRevisions(
      { revisionIds, note: '  不在首发子集  ' },
      actor(),
    )

    expect(result).toMatchObject({ returnedCount: 2, skippedCount: 2 })
    expect(new Set(result.wordIds)).toEqual(new Set(fixtures.slice(0, 2).map((f) => f.wordId)))
    const after = await statuses(revisionIds)
    for (const fixture of fixtures.slice(0, 2)) {
      expect(after.get(fixture.revisionId)).toMatchObject({ status: 'draft', note: '不在首发子集' })
    }
    expect(after.get(fixtures[2]?.revisionId ?? '')?.status).toBe('draft')
    expect(after.get(fixtures[3]?.revisionId ?? '')?.status).toBe('approved')
    expect(await returnedAudits(revisionIds)).toBe(2)
    const [batch] = await admin<Array<{ metadata: Record<string, unknown> }>>`
      select metadata from audit_logs
      where action = 'word_revisions.bulk_returned'
        and metadata->'revisionIds' ? ${fixtures[0]?.revisionId ?? ''}
    `
    expect(batch?.metadata).toMatchObject({ returnedCount: 2, skippedCount: 2 })
  })

  it('requires a reason and rejects a selection with nothing in review, writing nothing', async () => {
    const purpose = await ensureTestLearningPurpose(admin)
    const fixtures = await revisionsWithStatuses(
      `bulk-return-none-${Date.now()}`,
      ['in_review', 'draft'],
      purpose.id,
    )
    const revisionIds = fixtures.map((fixture) => fixture.revisionId)

    await expect(
      content.returnWordRevisions({ revisionIds, note: '   ' }, actor()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      content.returnWordRevisions(
        { revisionIds: [fixtures[1]?.revisionId ?? ''], note: '原因' },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })

    expect((await statuses(revisionIds)).get(fixtures[0]?.revisionId ?? '')?.status).toBe(
      'in_review',
    )
    expect(await returnedAudits(revisionIds)).toBe(0)
  })

  it('forbids a role without the return permission in the service', async () => {
    if (adminRole === 'editor') return
    const purpose = await ensureTestLearningPurpose(admin)
    const [fixture] = await revisionsWithStatuses(
      `bulk-return-editor-${Date.now()}`,
      ['in_review'],
      purpose.id,
    )
    if (!fixture) throw new Error('missing fixture')

    await expect(
      content.returnWordRevisions(
        { revisionIds: [fixture.revisionId], note: '越权' },
        actor('editor'),
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    expect((await statuses([fixture.revisionId])).get(fixture.revisionId)?.status).toBe('in_review')
  })

  it('checks a wordbook-scoped selection against that wordbook', async () => {
    const purpose = await ensureTestLearningPurpose(admin)
    const prefix = `bulk-return-book-${Date.now()}`
    const fixtures = await revisionsWithStatuses(prefix, ['in_review', 'approved'], purpose.id)
    const [outsider] = await revisionsWithStatuses(`${prefix}-out`, ['in_review'], purpose.id)
    if (!outsider) throw new Error('missing fixture')
    const book = await wordbooks.createWordbook(
      { name: `批量退回${prefix.slice(-6)}`, titleEn: prefix, purposeId: purpose.id, themeId },
      actor(),
    )
    createdWordbookIds.push(book.wordbookId)
    await wordbooks.addWordbookMembers(
      book.wordbookId,
      { wordIds: fixtures.map((fixture) => fixture.wordId) },
      actor(),
    )

    await expect(
      content.returnWordRevisions(
        {
          wordbookId: book.wordbookId,
          revisionIds: [fixtures[0]?.revisionId ?? '', outsider.revisionId],
          note: '不在词本',
        },
        actor(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect((await statuses([outsider.revisionId])).get(outsider.revisionId)?.status).toBe(
      'in_review',
    )

    const result = await content.returnWordRevisions(
      {
        wordbookId: book.wordbookId,
        revisionIds: fixtures.map((fixture) => fixture.revisionId),
        note: '撤出首发',
      },
      actor(),
    )
    expect(result).toMatchObject({ returnedCount: 1, skippedCount: 1 })
    const [batch] = await admin<Array<{ count: number }>>`
      select count(*)::int as count from audit_logs
      where action = 'word_revisions.bulk_returned' and target_id = ${book.wordbookId}
    `
    expect(batch?.count).toBe(1)
  })
})
