import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableQuestionPublicId } from '@/modules/content/generation/stable-content-ids'
import { QUALITY_RULESET_VERSION } from '@/modules/content/quality/contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'question-report-integration-secret-at-least-32-characters'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })

type Handlers = typeof import('@/modules/client-api/question-report-handlers')
type Reports = typeof import('@/modules/question-reports')
let handlers: Handlers
let reports: Reports

const fixture = {
  adminId: '',
  wordId: '',
  purposeId: '',
  themeId: '',
  scopeId: '',
  revisionId: '',
  releaseId: '',
  owner: { accountId: '', sessionId: '' },
  other: { accountId: '', sessionId: '' },
  questionIds: [] as string[],
}
let clock = new Date('2026-11-14T02:00:00Z')

function runtime(accountId: string) {
  return {
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account: { id: accountId } } as never
      },
    },
    questionReports: reports.createQuestionReportService({
      repository: reports.createDrizzleQuestionReportRepository(),
      learnerIdentity: { requireCapability: async () => ({}) as never },
      now: () => clock,
    }),
  }
}

async function report(
  accountId: string,
  sessionId: string,
  questionId: string,
  body: Record<string, unknown>,
  key: string | null = randomUUID(),
) {
  const response = await handlers.handleReportQuestionProblem(
    new Request(
      `http://127.0.0.1:3100/api/v1/training-sessions/${sessionId}/questions/${questionId}/reports`,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer integration-test',
          'content-type': 'application/json',
          ...(key ? { 'idempotency-key': key } : {}),
        },
        body: JSON.stringify(body),
      },
    ),
    { sessionId, questionId },
    runtime(accountId),
  )
  return { status: response.status, body: await response.json() }
}

async function createAccount() {
  const [account] = await sql<Array<{ id: string }>>`
    insert into learner_accounts default values returning id
  `
  if (!account) throw new Error('Failed to create learner account')
  return account.id
}

async function createSession(
  accountId: string,
  wordbookId: string,
  wordId: string,
  itemId: string,
) {
  const [session] = await sql<Array<{ id: string }>>`
    insert into learning_training_sessions (
      account_id, environment, wordbook_id, word_id, release_id, release_item_id, word_revision_id,
      snapshot_schema_version, snapshot_hash, content_snapshot, question_count
    ) values (
      ${accountId}, 'local', ${wordbookId}, ${wordId}, ${fixture.releaseId}, ${itemId},
      ${fixture.revisionId}, 'release-content-snapshot.v1', ${'c'.repeat(64)}, '{}'::jsonb, 2
    ) returning id
  `
  if (!session) throw new Error('Failed to create session')
  for (const [index, questionId] of fixture.questionIds.entries()) {
    await sql`insert into learning_session_questions (session_id, question_id, position)
      values (${session.id}, ${questionId}, ${index + 1})`
  }
  return session.id
}

beforeAll(async () => {
  ;[handlers, reports] = await Promise.all([
    import('@/modules/client-api/question-report-handlers'),
    import('@/modules/question-reports'),
  ])
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Question report tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID()
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Reports ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id}) returning id
  `
  if (!source) throw new Error('Failed to create source')
  const { themeId, scopeId } = await createTestContentTheme(sql, admin.id)
  const purpose = await ensureTestLearningPurpose(sql)
  Object.assign(fixture, { purposeId: purpose.id, themeId, scopeId })
  const [wordbook] = await sql<Array<{ id: string }>>`
    insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
    values (${`reports-${suffix}`}, 'Reports', 'Reports', ${purpose.id}, ${themeId}, 'arch-book', ${admin.id})
    returning id
  `
  const [word] = await sql<Array<{ id: string }>>`
    insert into words (lemma, normalized_lemma, created_by_admin_user_id)
    values (${`report-${suffix}`}, ${`report-${suffix}`}, ${admin.id}) returning id
  `
  if (!wordbook || !word) throw new Error('Failed to create wordbook or word')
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
  fixture.wordId = word.id
  for (const [index, key] of ['q1', 'q2'].entries()) {
    await sql`
      insert into question_revisions (
        word_revision_id, revision_number, question_key, position, type, prompt, explanation,
        answer_boolean, explanation_answer_boolean, created_by_admin_user_id
      ) values (
        ${revision.id}, ${index + 1}, ${key}, ${index + 1}, 'true_false', 'Is it right?',
        '解析', true, true, ${admin.id}
      )
    `
    fixture.questionIds.push(stableQuestionPublicId(revision.id, key))
  }
  const [release] = await sql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes, activated_at,
      created_by_admin_user_id, activated_by_admin_user_id
    ) values (${wordbook.id}, 'local', 1, 'active', 'Reports', now(), ${admin.id}, ${admin.id})
    returning id
  `
  if (!release) throw new Error('Failed to create release')
  fixture.releaseId = release.id
  const [item] = await sql<Array<{ id: string }>>`
    insert into wordbook_release_items (
      release_id, word_id, word_revision_id, position, snapshot_schema_version, snapshot_hash,
      content_snapshot, frozen_at
    ) values (
      ${release.id}, ${word.id}, ${revision.id}, 1, 'release-content-snapshot.v1',
      ${'c'.repeat(64)}, '{}'::jsonb, now()
    ) returning id
  `
  if (!item) throw new Error('Failed to create release item')
  fixture.owner.accountId = await createAccount()
  fixture.other.accountId = await createAccount()
  fixture.owner.sessionId = await createSession(
    fixture.owner.accountId,
    wordbook.id,
    word.id,
    item.id,
  )
  fixture.other.sessionId = await createSession(
    fixture.other.accountId,
    wordbook.id,
    word.id,
    item.id,
  )
})

afterAll(async () => {
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('learner question reports (ADR 0094)', () => {
  it('binds a new report to the frozen release, revision and question key', async () => {
    const { owner } = fixture
    const questionId = fixture.questionIds[0] ?? ''
    const result = await report(owner.accountId, owner.sessionId, questionId, {
      category: 'answer_wrong',
      note: '  B 也对  ',
    })
    expect(result.status).toBe(201)
    expect(result.body.report).toMatchObject({ category: 'answer_wrong' })
    const [row] = await sql`
      select release_id, word_revision_id, question_key, note, status, business_date::text
      from content_question_reports where id = ${result.body.report.reportId}
    `
    expect(row).toEqual({
      release_id: fixture.releaseId,
      word_revision_id: fixture.revisionId,
      question_key: 'q1',
      note: 'B 也对',
      status: 'open',
      business_date: '2026-11-14',
    })
    const [state] = await sql`
      select state, handled_at from learning_session_questions
      where session_id = ${owner.sessionId} and question_id = ${questionId}
    `
    expect(state).toEqual({ state: 'pending', handled_at: null })
    const [events] = await sql`
      select count(*)::int as total from learning_events where session_id = ${owner.sessionId}
    `
    expect(events?.total).toBe(0)
  })

  it('returns the open report instead of creating a duplicate', async () => {
    const { owner } = fixture
    const questionId = fixture.questionIds[0] ?? ''
    const first = await report(owner.accountId, owner.sessionId, questionId, { category: 'other' })
    expect(first.status).toBe(200)
    expect(first.body.report.category).toBe('answer_wrong')
    const [rows] = await sql`
      select count(*)::int as total from content_question_reports
      where account_id = ${owner.accountId} and question_key = 'q1'
    `
    expect(rows?.total).toBe(1)
  })

  it('replays the same idempotency key and rejects it for a different body', async () => {
    const { owner } = fixture
    const questionId = fixture.questionIds[1] ?? ''
    const key = randomUUID()
    const first = await report(
      owner.accountId,
      owner.sessionId,
      questionId,
      { category: 'other' },
      key,
    )
    const replay = await report(
      owner.accountId,
      owner.sessionId,
      questionId,
      { category: 'other' },
      key,
    )
    expect(first.status).toBe(201)
    expect(replay.status).toBe(201)
    expect(replay.body.report).toEqual(first.body.report)
    const conflict = await report(
      owner.accountId,
      owner.sessionId,
      questionId,
      { category: 'audio_problem' },
      key,
    )
    expect(conflict.status).toBe(409)
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT')
  })

  it('hides sessions and questions that are not the learner’s', async () => {
    const { owner, other } = fixture
    const questionId = fixture.questionIds[0] ?? ''
    for (const [sessionId, question] of [
      [other.sessionId, questionId],
      [owner.sessionId, randomUUID()],
      [randomUUID(), questionId],
    ] as const) {
      const result = await report(owner.accountId, sessionId, question, { category: 'other' })
      expect(result.status).toBe(404)
      expect(result.body.code).toBe('QUESTION_NOT_FOUND')
    }
  })

  it('rejects malformed requests', async () => {
    const { owner } = fixture
    const questionId = fixture.questionIds[0] ?? ''
    const missingKey = await report(
      owner.accountId,
      owner.sessionId,
      questionId,
      { category: 'other' },
      null,
    )
    expect(missingKey.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
    const unknown = await report(owner.accountId, owner.sessionId, questionId, { category: 'typo' })
    expect(unknown.status).toBe(422)
    const tooLong = await report(owner.accountId, owner.sessionId, questionId, {
      category: 'other',
      note: '长'.repeat(201),
    })
    expect(tooLong.status).toBe(422)
  })

  it('limits new reports per business day and resets the next day', async () => {
    const { other } = fixture
    for (let index = 0; index < 30; index += 1) {
      await sql`
        insert into content_question_reports (
          account_id, session_id, question_id, release_id, word_revision_id, question_key,
          category, business_date
        ) values (
          ${other.accountId}, ${other.sessionId}, ${randomUUID()}, ${fixture.releaseId},
          ${fixture.revisionId}, ${`seed-${index}`}, 'other', '2026-11-14'
        )
      `
    }
    const questionId = fixture.questionIds[0] ?? ''
    const limited = await report(other.accountId, other.sessionId, questionId, {
      category: 'other',
    })
    expect(limited.status).toBe(429)
    expect(limited.body.code).toBe('REPORT_LIMIT_REACHED')
    clock = new Date('2026-11-14T17:00:00Z')
    const nextDay = await report(other.accountId, other.sessionId, questionId, {
      category: 'other',
    })
    expect(nextDay.status).toBe(201)
  })

  it('clears notes and the account link on irreversible closure, keeping the binding', async () => {
    const { owner, other } = fixture
    await sql`
      update content_question_reports
      set status = 'confirmed', disposed_at = now(), disposition_note = '已修正'
      where account_id = ${owner.accountId} and question_key = 'q1'
    `
    const before = await sql`
      select id, session_id, release_id, word_revision_id, question_key, category, status,
        disposition_note
      from content_question_reports where account_id = ${owner.accountId} order by id
    `
    const otherNotes = await sql`
      select count(*)::int as total from content_question_reports where account_id = ${other.accountId}
    `
    const participant = reports.createQuestionReportClosureParticipant(
      reports.createDrizzleQuestionReportRepository(),
    )
    expect(participant.key).toBe('question-reports')
    const input = { closureRequestId: randomUUID(), accountId: owner.accountId }
    await participant.finalize(input)
    await participant.finalize(input)
    const after = await sql`
      select id, session_id, release_id, word_revision_id, question_key, category, status,
        disposition_note, account_id, note
      from content_question_reports where id in ${sql(before.map((row) => row.id))} order by id
    `
    expect(after).toEqual(before.map((row) => ({ ...row, account_id: null, note: null })))
    const [remaining] = await sql`
      select count(*)::int as total from content_question_reports where account_id = ${other.accountId}
    `
    expect(remaining?.total).toBe(otherNotes[0]?.total)
  })
})

describe('admin report service, content filters and overview counts', () => {
  const admin = () => ({ adminUserId: fixture.adminId, role: 'admin' as const })
  const editor = () => ({ adminUserId: fixture.adminId, role: 'editor' as const })
  let lineWords: { stale: string; low: string; unrated: string }

  async function word(lemma: string) {
    const [row] = await sql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${lemma}, ${lemma}, ${fixture.adminId}) returning id
    `
    if (!row) throw new Error('Failed to create word')
    return row.id
  }
  async function revision(wordId: string, number: number, hash: string, grade: string | null) {
    const [row] = await sql<Array<{ id: string }>>`
      insert into word_revisions (
        word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
        status, content_hash, created_by_admin_user_id
      ) values (
        ${wordId}, ${fixture.purposeId}, ${fixture.themeId}, ${fixture.scopeId}, 'manual',
        ${number}, 'draft', ${hash}, ${fixture.adminId}
      ) returning id
    `
    if (!row) throw new Error('Failed to create revision')
    if (grade) {
      await sql`
        insert into content_quality_reports (
          word_revision_id, content_hash, ruleset_version, grade, action, blocker_count,
          major_count, minor_count, hint_count, findings
        ) values (
          ${row.id}, ${hash}, ${QUALITY_RULESET_VERSION}, ${grade}, 'quick_review', 0, 0, 0, 0, '[]'
        )
      `
    }
    return row.id
  }

  beforeAll(async () => {
    const suffix = randomUUID().slice(0, 8)
    lineWords = {
      stale: await word(`stale-${suffix}`),
      low: await word(`low-${suffix}`),
      unrated: await word(`unrated-${suffix}`),
    }
    // An older D is superseded by a newer A in the same line.
    await revision(lineWords.stale, 1, 'd'.repeat(64), 'D')
    await revision(lineWords.stale, 2, 'e'.repeat(64), 'A')
    await revision(lineWords.low, 1, 'f'.repeat(64), 'F')
    await revision(lineWords.unrated, 1, '1'.repeat(64), null)
  })

  it('lists a line’s reports across revisions and disposes each once with an audit entry', async () => {
    const line = { wordId: fixture.wordId, purposeId: fixture.purposeId, themeId: fixture.themeId }
    const listed = await reports.listContentLineQuestionReports(line, editor())
    expect(listed.length).toBeGreaterThan(0)
    expect(listed.every((item) => item.revisionNumber === 1)).toBe(true)
    const open = listed.find((item) => item.status === 'open')
    if (!open) throw new Error('Expected an open report')
    await expect(
      reports.disposeQuestionReport({ reportId: open.reportId, result: 'dismissed' }, editor()),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(
      reports.disposeQuestionReport(
        { reportId: open.reportId, result: 'confirmed', note: ' 已修正 ' },
        { ...admin(), requestId: 'req-dispose' },
      ),
    ).resolves.toEqual({ reportId: open.reportId, status: 'confirmed' })
    await expect(
      reports.disposeQuestionReport({ reportId: open.reportId, result: 'dismissed' }, admin()),
    ).rejects.toMatchObject({ code: 'REPORT_ALREADY_DISPOSED' })
    await expect(
      reports.disposeQuestionReport({ reportId: randomUUID(), result: 'dismissed' }, admin()),
    ).rejects.toMatchObject({ code: 'REPORT_NOT_FOUND' })
    const [disposed] = await sql`
      select status, disposition_note, disposed_by_admin_user_id from content_question_reports
      where id = ${open.reportId}
    `
    expect(disposed).toEqual({
      status: 'confirmed',
      disposition_note: '已修正',
      disposed_by_admin_user_id: fixture.adminId,
    })
    const audits = await sql`
      select action, metadata from audit_logs where target_id = ${open.reportId}
    `
    expect(audits).toHaveLength(1)
    expect(audits[0]?.action).toBe('content_question_report.confirmed')
    expect(JSON.stringify(audits[0]?.metadata)).not.toContain('B 也对')
  })

  it('counts open reports per line and filters content management by reports and grade', async () => {
    const { listWordAudioPackageScope, listWords } = await import('@/modules/content/service')
    const { db } = await import('@/db/client')
    const openTotal = await sql`
      select count(*)::int as total from content_question_reports where status = 'open'
    `
    const withReports = await listWords({ openReports: true, pageSize: 100 }, admin())
    expect(withReports.items.map((item) => item.id)).toEqual([fixture.wordId])
    expect(withReports.items[0]?.purposes[0]?.openReports.openCount).toBe(openTotal[0]?.total)
    expect(withReports.items[0]?.purposes[0]?.openReports.latest?.wordRevisionId).toBe(
      fixture.revisionId,
    )
    const ids = async (qualityGrade: 'low' | 'A' | 'unrated') =>
      (await listWords({ qualityGrade, pageSize: 100 }, admin())).items.map((item) => item.id)
    expect(await ids('low')).toEqual([lineWords.low])
    expect(await ids('A')).toEqual([lineWords.stale])
    // The report fixture's Revision has no quality report either.
    expect((await ids('unrated')).sort()).toEqual([lineWords.unrated, fixture.wordId].sort())

    for (const filters of [
      { openReports: true },
      { qualityGrade: 'low' as const },
      { qualityGrade: 'A' as const },
      { qualityGrade: 'unrated' as const },
      { openReports: true, qualityGrade: 'unrated' as const },
    ]) {
      const list = await listWords(filters, admin())
      const exportScope = await listWordAudioPackageScope(filters, db)
      expect(exportScope.words).toBe(list.total)
      expect(new Set(exportScope.revisions.map(({ id }) => id))).toEqual(
        new Set(
          list.items.flatMap(({ purposes }) =>
            purposes.filter(({ hasContent }) => hasContent).map(({ revisionId }) => revisionId),
          ),
        ),
      )
    }
    await sql`update words set archived_at = now() where id = ${lineWords.low}`
    expect(await ids('low')).toEqual([])
    await sql`update words set archived_at = null where id = ${lineWords.low}`
  })

  it('summarizes the latest graded content and recent feedback for the overview', async () => {
    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const repository = createOverviewRepository(sql)
    await expect(repository.quality(QUALITY_RULESET_VERSION)).resolves.toEqual({
      grades: { A: 1, B: 0, C: 0, D: 0, F: 1 },
      unrated: 2,
      low: 1,
      total: 4,
    })
    await sql`update words set archived_at = now() where id = ${lineWords.low}`
    await expect(repository.quality(QUALITY_RULESET_VERSION)).resolves.toMatchObject({
      low: 0,
      total: 3,
    })
    await sql`update words set archived_at = null where id = ${lineWords.low}`
    const [counts] = await sql`
      select count(*) filter (where status = 'open')::int as open,
        count(*) filter (where business_date >= '2026-11-14')::int as recent
      from content_question_reports
    `
    await expect(repository.feedback('2026-11-14')).resolves.toEqual(counts)
    await expect(repository.feedback('2026-11-16')).resolves.toMatchObject({ recent: 0 })
  })
})
