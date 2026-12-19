import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ReleaseContentSnapshotV1 } from '@/modules/content/release/contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for today summary integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Today summary integration tests require local PostgreSQL')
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
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'today-summary-integration-secret-at-least-32-characters'
const appSql = postgres(appUrl, { max: 2, prepare: false })
const migratorSql = postgres(
  connectionUrl(
    requireEnvironment('CONTEXTA_MIGRATOR_ROLE'),
    requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD'),
  ),
  { max: 1, prepare: false },
)

type Book = { wordbookId: string; releaseId: string; items: Map<string, string> }
type RuleRow = {
  eventCode: string
  amount: number
  thresholdPercent: number | null
  enabled: boolean
}
const ruleCodes = [
  'questionHandledFirst',
  'questionHandledRepeat',
  'repeatPracticeDailyLimit',
  'correctAnswerBonus',
  'firstWordCompletion',
  'activeCorrectnessBonus',
]
const fixture = {
  accountId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  words: new Map<string, { wordId: string; revisionId: string }>(),
  books: new Map<string, Book>(),
  previousRules: [] as RuleRow[],
}
// Asia/Shanghai is UTC+8: these instants straddle midnight between 2026-03-09 and 2026-03-10.
let clock = new Date('2026-03-09T15:50:00.000Z')
const today = '2026-03-10'

let service: ReturnType<typeof import('@/modules/learning-facts').createLearningFactsService>
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>

function contentSnapshot(
  wordId: string,
  revisionId: string,
  lemma: string,
): ReleaseContentSnapshotV1 {
  const question = (position: number, answer: boolean) => ({
    questionId: randomUUID(),
    position,
    focus: 'vocabulary_in_context' as const,
    context: { text: { en: `${lemma} context ${position}`, zh: '测试语境' }, targetText: lemma },
    prompt: { en: `Is ${lemma} used correctly?`, zh: '该词使用正确吗？' },
    explanationZh: '集成测试解析',
    evidence: { quote: lemma, explanationZh: '集成测试证据' },
    senseId: null,
    type: 'true_false' as const,
    answer,
  })
  return {
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId, lemma },
    revision: { revisionId, contentHash: 'b'.repeat(64) },
    learningPriority: 'high',
    card: {
      pronunciation: { general: '/test/', british: null, american: null },
      senses: [
        {
          senseId: randomUUID(),
          position: 1,
          partOfSpeech: 'noun',
          definitionZh: `${lemma} 的测试义项`,
          definitionEn: `Definition of ${lemma}`,
          usageNoteZh: '仅用于集成测试',
          examples: [
            {
              position: 1,
              sentence: `${lemma} example.`,
              translationZh: '测试例句。',
              targetText: lemma,
            },
          ],
        },
      ],
      reading: {
        title: { en: `${lemma} reading`, zh: `${lemma} 阅读` },
        paragraphs: [{ position: 1, textEn: `${lemma} in context.`, translationZh: '测试语境。' }],
        targetOccurrences: [{ paragraph: 1, text: lemma }],
      },
    },
    questions: [question(1, true), question(2, false)],
  }
}

/** Handles the next pending question of a word; the first question is true, the second false. */
async function practise(
  book: string,
  word: string,
  steps: ReadonlyArray<{ type: 'answer'; value: boolean } | { type: 'reveal' } | { type: 'skip' }>,
) {
  const target = fixture.books.get(book)
  const releaseItemId = target?.items.get(word)
  if (!target || !releaseItemId) throw new Error(`Missing fixture for ${book}/${word}`)
  const created = await service.createOrResumeTrainingSession({
    accountId: fixture.accountId,
    wordbookId: target.wordbookId,
    releaseId: target.releaseId,
    releaseItemId,
    idempotencyKey: `session-${randomUUID()}`,
  })
  let session = created.session
  const results = []
  for (const step of steps) {
    const question = session.questions.find((item) => item.state === 'pending')
    if (!question) throw new Error('No pending question left')
    const result = await service.appendTrainingEvent({
      accountId: fixture.accountId,
      sessionId: session.id,
      questionId: question.questionId,
      type: step.type,
      ...(step.type === 'answer' ? { answer: { kind: 'trueFalse', value: step.value } } : {}),
      expectedSessionVersion: session.version,
      idempotencyKey: `event-${randomUUID()}`,
      clientEventId: randomUUID(),
    })
    session = result.session
    results.push(result)
  }
  return results
}

function bookId(name: string) {
  const book = fixture.books.get(name)
  if (!book) throw new Error(`Missing Wordbook ${name}`)
  return book.wordbookId
}

beforeAll(async () => {
  const [learningFacts, learnerIdentity, releaseReader] = await Promise.all([
    import('@/modules/learning-facts'),
    import('@/modules/learner-identity'),
    import('@/modules/content/release/learning-reader'),
  ])
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Today summary integration tests require an administrator')
  const identityService = learnerIdentity.createLearnerIdentityService({
    repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
    subjectDigestKey: Buffer.alloc(32, 17).toString('base64'),
  })
  const resolved = await identityService.resolveProviderAccount({
    provider: 'wechat',
    providerAppId: 'today-summary-integration',
    providerSubject: `today-summary-${randomUUID()}`,
  })
  fixture.accountId = resolved.account.id

  const suffix = randomUUID()
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Today Summary ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create content source')
  fixture.sourceId = source.id
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id))
  const purpose = await ensureTestLearningPurpose(appSql)
  const snapshots = new Map<string, ReleaseContentSnapshotV1>()
  for (const lemma of ['shared', 'solo', 'deferred']) {
    const [word] = await appSql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${`${lemma}-${suffix}`}, ${`${lemma}-${suffix}`}, ${admin.id})
      returning id
    `
    if (!word) throw new Error('Failed to create word')
    const [revision] = await appSql<Array<{ id: string }>>`
      insert into word_revisions (
        word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number, status, content_hash, created_by_admin_user_id,
        approved_by_admin_user_id, approved_at
      ) values (
        ${word.id}, ${purpose.id}, ${fixture.themeId}, ${fixture.scopeId}, 'manual', 1, 'approved', ${'b'.repeat(64)}, ${admin.id}, ${admin.id}, now()
      )
      returning id
    `
    if (!revision) throw new Error('Failed to create word revision')
    fixture.words.set(lemma, { wordId: word.id, revisionId: revision.id })
    snapshots.set(lemma, contentSnapshot(word.id, revision.id, lemma))
  }
  // "shared" is a member of both the first and the second Wordbook with identical questions.
  for (const [name, lemmas] of [
    ['first', ['shared', 'solo']],
    ['second', ['shared']],
    ['deferredOnly', ['deferred']],
  ] as const) {
    const [wordbook] = await appSql<Array<{ id: string }>>`
      insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
      values (${`today-${name}-${suffix}`}, ${`Today ${name}`}, ${`Today ${name}`}, ${purpose.id}, ${fixture.themeId}, 'arch-book', ${admin.id})
      returning id
    `
    if (!wordbook) throw new Error('Failed to create wordbook')
    const [release] = await appSql<Array<{ id: string }>>`
      insert into wordbook_releases (
        wordbook_id, environment, version, status, release_notes,
        activated_at, created_by_admin_user_id, activated_by_admin_user_id
      ) values (${wordbook.id}, 'local', 1, 'active', 'Today summary integration', now(), ${admin.id}, ${admin.id})
      returning id
    `
    if (!release) throw new Error('Failed to create release')
    const items = new Map<string, string>()
    for (const [index, lemma] of lemmas.entries()) {
      const word = fixture.words.get(lemma)
      const snapshot = snapshots.get(lemma)
      if (!word || !snapshot) throw new Error('Missing word fixture')
      await appSql`
        insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
        values (${wordbook.id}, ${word.wordId}, ${index + 1}, ${admin.id})
      `
      const [item] = await appSql<Array<{ id: string }>>`
        insert into wordbook_release_items (
          release_id, word_id, word_revision_id, position, snapshot_schema_version,
          snapshot_hash, content_snapshot, frozen_at
        ) values (
          ${release.id}, ${word.wordId}, ${word.revisionId}, ${index + 1},
          'release-content-snapshot.v1', ${stableGenerationHash(snapshot)},
          ${appSql.json(snapshot)}, now()
        ) returning id
      `
      if (!item) throw new Error('Failed to create release item')
      items.set(lemma, item.id)
    }
    fixture.books.set(name, { wordbookId: wordbook.id, releaseId: release.id, items })
  }

  fixture.previousRules = await migratorSql<RuleRow[]>`
    select event_code as "eventCode", amount, threshold_percent as "thresholdPercent", enabled
    from learning_reward_rules where event_code in ${migratorSql(ruleCodes)}
  `
  for (const [eventCode, amount, threshold] of [
    ['questionHandledFirst', 1, null],
    ['questionHandledRepeat', 1, null],
    ['repeatPracticeDailyLimit', 30, null],
    ['correctAnswerBonus', 2, null],
    ['firstWordCompletion', 1, null],
    ['activeCorrectnessBonus', 1, 80],
  ] as const) {
    await migratorSql`insert into learning_reward_rules (event_code, amount, threshold_percent, enabled)
      values (${eventCode}, ${amount}, ${threshold}, true)
      on conflict (event_code) do update set amount = excluded.amount,
      threshold_percent = excluded.threshold_percent, enabled = true`
  }

  service = learningFacts.createLearningFactsService({
    repository: learningFacts.createDrizzleLearningFactsRepository(),
    releaseReader: releaseReader.createLearningReleaseReader('local'),
    learnerIdentity: identityService,
    now: () => clock,
  })
  const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
  rewards = createLearningRewardsService({ learnerIdentity: identityService, now: () => clock })
})

afterAll(async () => {
  await migratorSql`delete from learning_reward_rules where event_code in ${migratorSql(ruleCodes)}`
  for (const rule of fixture.previousRules) {
    await migratorSql`insert into learning_reward_rules (event_code, amount, threshold_percent, enabled)
      values (${rule.eventCode}, ${rule.amount}, ${rule.thresholdPercent}, ${rule.enabled})`
  }
  const account = fixture.accountId
  if (account) {
    for (const table of [
      'learning_idempotency_records',
      'learning_daily_goal_history',
      'learning_daily_goals',
      'learning_reward_transactions',
      'learning_daily_question_claims',
      'learning_reward_badges',
      'learning_badge_wordbook_completions',
      'learning_buddy_form_unlocks',
      'learning_needs_review',
      'learning_daily_word_completions',
      'learning_word_completions',
    ]) {
      await migratorSql`delete from ${migratorSql(table)} where account_id = ${account}`
    }
    await migratorSql`delete from learning_events where account_id = ${account}`
    await migratorSql`delete from learning_training_sessions where account_id = ${account}`
  }
  for (const book of fixture.books.values()) {
    await migratorSql`delete from wordbook_release_items where release_id = ${book.releaseId}`
    await migratorSql`delete from wordbook_releases where id = ${book.releaseId}`
    await migratorSql`delete from wordbook_words where wordbook_id = ${book.wordbookId}`
    await migratorSql`delete from wordbooks where id = ${book.wordbookId}`
  }
  for (const word of fixture.words.values()) {
    await migratorSql`delete from word_revisions where id = ${word.revisionId}`
    await migratorSql`delete from words where id = ${word.wordId}`
  }
  if (fixture.sourceId) {
    // Owned theme history is removed by the isolated schema teardown.
  }
  if (account) {
    await migratorSql`delete from learner_identity_events where account_id = ${account}`
    await migratorSql`delete from learner_accounts where id = ${account}`
  }
  await Promise.all([appSql.end(), migratorSql.end()])
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('today summary and Wordbook learning totals', () => {
  it('returns an empty day and no totals for an account that has never practised', async () => {
    expect(await rewards.getToday(fixture.accountId)).toEqual({
      date: '2026-03-09',
      goalPlan: expect.objectContaining({
        mode: 'legacy',
        onboarding: 'required',
        achievement: null,
        targets: null,
        progress: { seconds: 0, questions: 0, words: 0 },
      }),
      timezone: 'Asia/Shanghai',
      handledQuestionCount: 0,
      xpGranted: 0,
      pointsGranted: 0,
      wordbooks: [],
    })
    expect((await rewards.getRewards(fixture.accountId)).learnedWordCount).toBe(0)
    expect((await service.getWordbookLearningTotals({ accountId: fixture.accountId })).size).toBe(0)
  })

  it('splits one Shanghai day by Wordbook and keeps the split equal to the account totals', async () => {
    // 23:50 the evening before: one question of "solo" belongs to the previous day.
    const firstStartedAt = clock
    await practise('first', 'solo', [{ type: 'answer', value: true }])

    clock = new Date('2026-03-09T16:10:00.000Z')
    const granted = { xp: 0, points: 0 }
    const record = (results: Awaited<ReturnType<typeof practise>>) => {
      for (const result of results) {
        granted.xp += result.reward.eventXpGranted
        granted.points += result.reward.completionPointsGranted
      }
      return results
    }
    record(await practise('first', 'solo', [{ type: 'answer', value: false }]))

    clock = new Date('2026-03-10T01:00:00.000Z')
    // The second question is answered wrongly so it can be reviewed on a later day.
    record(
      await practise('first', 'shared', [
        { type: 'answer', value: true },
        { type: 'answer', value: true },
      ]),
    )
    const firstLastActivityAt = clock

    clock = new Date('2026-03-10T02:00:00.000Z')
    // Same word and questions in another Wordbook: already counted today, so no question or XP.
    const second = record(
      await practise('second', 'shared', [
        { type: 'answer', value: true },
        { type: 'answer', value: false },
      ]),
    )
    expect(second.map((result) => result.reward.eventXpGranted)).toEqual([0, 0])
    expect(second[1]?.reward.completionPointsGranted).toBeGreaterThan(0)
    const secondLastActivityAt = clock

    clock = new Date('2026-03-10T03:00:00.000Z')
    await practise('deferredOnly', 'deferred', [{ type: 'skip' }])
    const deferredAt = clock

    // A redemption spends points today without reducing what was granted today.
    await migratorSql`
      insert into learning_reward_transactions
        (account_id, unit, amount, reason, source_type, source_id, occurred_at)
      values (${fixture.accountId}, 'points', -1, 'buddyRedemption', 'pointRedemption',
        ${randomUUID()}, ${clock})
    `

    clock = new Date('2026-03-10T04:00:00.000Z')
    const summary = await rewards.getToday(fixture.accountId)
    const overview = await rewards.getRewards(fixture.accountId)
    expect(summary).toMatchObject({
      date: today,
      timezone: 'Asia/Shanghai',
      handledQuestionCount: 3,
      xpGranted: granted.xp,
      pointsGranted: granted.points,
    })
    expect(granted.xp).toBeGreaterThan(0)
    expect(granted.points).toBeGreaterThan(0)
    expect(overview.daily.handledQuestionCount).toBe(summary.handledQuestionCount)
    expect(overview.pointsBalance).toBe(granted.points - 1)
    // "shared" was completed in two Wordbooks but is one learned word.
    expect(overview.learnedWordCount).toBe(2)

    expect(summary.wordbooks).toEqual([
      {
        wordbookId: bookId('second'),
        name: 'Today second',
        handledQuestionCount: 0,
        completedWordCount: 1,
        xpGranted: 0,
        pointsGranted: second[1]?.reward.completionPointsGranted,
        lastActivityAt: secondLastActivityAt,
      },
      {
        wordbookId: bookId('first'),
        name: 'Today first',
        handledQuestionCount: 3,
        completedWordCount: 2,
        xpGranted: granted.xp,
        pointsGranted: granted.points - (second[1]?.reward.completionPointsGranted ?? 0),
        lastActivityAt: firstLastActivityAt,
      },
    ])
    for (const key of ['handledQuestionCount', 'xpGranted', 'pointsGranted'] as const) {
      expect(summary.wordbooks.reduce((total, wordbook) => total + wordbook[key], 0)).toBe(
        summary[key],
      )
    }

    const totals = await service.getWordbookLearningTotals({ accountId: fixture.accountId })
    expect(totals.get(bookId('first'))).toEqual({
      firstLearnedAt: firstStartedAt,
      totalHandledQuestionCount: 4,
    })
    expect(totals.get(bookId('second'))).toEqual({
      firstLearnedAt: secondLastActivityAt,
      totalHandledQuestionCount: 0,
    })
    // Deferring starts the Wordbook, like the existing last-learned time, but counts no question.
    expect(totals.get(bookId('deferredOnly'))).toEqual({
      firstLearnedAt: deferredAt,
      totalHandledQuestionCount: 0,
    })
  })

  it('keeps an archived Wordbook in the day it was practised', async () => {
    await migratorSql`update wordbooks set archived_at = now() where id = ${bookId('first')}`
    const summary = await rewards.getToday(fixture.accountId)
    expect(summary.wordbooks.map((wordbook) => wordbook.wordbookId)).toEqual([
      bookId('second'),
      bookId('first'),
    ])
    await migratorSql`update wordbooks set archived_at = null where id = ${bookId('first')}`
  })

  it('starts the next day empty while cumulative totals keep growing', async () => {
    clock = new Date('2026-03-10T16:30:00.000Z')
    expect(await rewards.getToday(fixture.accountId)).toMatchObject({
      date: '2026-03-11',
      handledQuestionCount: 0,
      xpGranted: 0,
      pointsGranted: 0,
      wordbooks: [],
    })

    const [review] = await practise('first', 'shared', [{ type: 'answer', value: false }])
    const summary = await rewards.getToday(fixture.accountId)
    expect(summary).toMatchObject({
      handledQuestionCount: 1,
      xpGranted: review?.reward.eventXpGranted,
      pointsGranted: 0,
    })
    expect(summary.wordbooks).toEqual([
      expect.objectContaining({
        wordbookId: bookId('first'),
        handledQuestionCount: 1,
        completedWordCount: 0,
      }),
    ])
    const totals = await service.getWordbookLearningTotals({ accountId: fixture.accountId })
    expect(totals.get(bookId('first'))?.totalHandledQuestionCount).toBe(5)
    expect((await rewards.getRewards(fixture.accountId)).learnedWordCount).toBe(2)
  })
  it('rebuilds calendar projections repeatably without changing rewards or accepted responses', async () => {
    const { migrateBusinessCalendar, inspectCalendarMigration } = await import(
      '@/modules/business-calendar/migration'
    )
    const { assertBusinessCalendar } = await import('@/modules/learning-facts/calendar-state')
    const { db } = await import('@/db/client')
    const facts = async () => {
      const [row] = await migratorSql`
        select
          (select md5(coalesce(string_agg(row_to_json(r)::text, '' order by id), '')) from learning_reward_transactions r) as rewards,
          (select md5(coalesce(string_agg(row_to_json(e)::text, '' order by id), '')) from learning_events e) as events,
          (select md5(coalesce(string_agg(row_to_json(i)::text, '' order by id), '')) from learning_idempotency_records i) as responses`
      return row
    }
    const before = await facts()
    const old = await inspectCalendarMigration(migratorSql, 'America/New_York')
    expect(old.missing).toEqual({ claims: 0, completions: 0, goalWords: 0 })
    try {
      const first = await migrateBusinessCalendar(migratorSql, {
        target: 'America/New_York',
        expectedSource: old.source,
        apply: true,
      })
      expect(first.applied).toBe(true)
      await expect(assertBusinessCalendar(db)).rejects.toThrow('业务时区尚未迁移')
      const counts =
        await migratorSql`select count(*)::int as total from learning_daily_question_claims
        where account_id = ${fixture.accountId}`
      const expected =
        await migratorSql`select count(distinct (question_id, date(occurred_at at time zone 'America/New_York')))::int as total
        from learning_events where account_id = ${fixture.accountId} and type in ('answer','reveal')`
      expect(counts[0]?.total).toBe(expected[0]?.total)
      const goalWords = await migratorSql`select count(*)::int as total from learning_goal_word_days
        where account_id = ${fixture.accountId}`
      const expectedWords =
        await migratorSql`select count(distinct (s.word_id, date(e.occurred_at at time zone 'America/New_York')))::int as total
        from learning_events e join learning_training_sessions s on s.id=e.session_id
        where e.account_id=${fixture.accountId} and e.type='complete'`
      expect(goalWords[0]?.total).toBe(expectedWords[0]?.total)
      await migrateBusinessCalendar(migratorSql, {
        target: 'America/New_York',
        expectedSource: 'America/New_York',
        apply: true,
      })
      expect(await facts()).toEqual(before)
    } finally {
      await migrateBusinessCalendar(migratorSql, {
        target: old.source,
        expectedSource: (await inspectCalendarMigration(migratorSql, old.source)).source,
        apply: true,
      })
    }
    await assertBusinessCalendar(db)
    expect(await facts()).toEqual(before)
  })
  it('overview counts daily and period people independently, excludes skip, and supports book search', async () => {
    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const { overviewRange } = await import('@/modules/operational-overview/range')
    const repository = createOverviewRepository(appSql)
    const range = overviewRange(
      { from: '2026-03-09', to: '2026-03-11' },
      new Date('2026-03-12T00:00Z'),
      'Asia/Shanghai',
    )
    const trend = await repository.learning('local', range)
    expect(trend.learners).toBe(1)
    expect(trend.points.reduce((n, row) => n + row.learners, 0)).toBe(3)
    expect(trend.points.map((row) => row.date)).toEqual(['2026-03-09', '2026-03-10', '2026-03-11'])
    expect((await repository.learning('production', range)).learners).toBe(0)
    const [book] = await appSql<
      { name: string }[]
    >`select name from wordbooks where id=${bookId('first')}`
    const usage = await repository.books('local', range, {
      query: book?.name ?? '',
      sort: 'people',
      page: 1,
    })
    expect(usage.items.find((row) => row.id === bookId('first'))?.learners).toBe(1)
    const unused = await repository.books('local', range, {
      query: 'no-such-book-unique',
      sort: 'name',
      page: 1,
    })
    expect(unused).toMatchObject({ total: 0, items: [] })
  })
  it.skipIf(process.env.OVERVIEW_BENCHMARK !== '1')(
    'benchmarks overview range queries with isolated temporary facts',
    async () => {
      const { benchmarkOverview } = await import('./fixtures/overview-benchmark')
      await benchmarkOverview(
        connectionUrl(
          requireEnvironment('CONTEXTA_MIGRATOR_ROLE'),
          requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD'),
        ),
        {
          read: () => rewards.getToday(fixture.accountId),
          write: () => rewards.setDailyGoal(fixture.accountId, null, randomUUID()),
        },
      )
    },
    300_000,
  )
})
