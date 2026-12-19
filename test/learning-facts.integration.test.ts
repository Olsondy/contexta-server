import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ReleaseContentSnapshotV1 } from '@/modules/content/release/contracts'
import { defineBuddyProgression } from '@/modules/learning-rewards/buddy-progression'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for learning facts integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
const port = requireEnvironment('CONTEXTA_DATABASE_PORT')
const database = requireEnvironment('CONTEXTA_DATABASE_NAME')
const appRole = requireEnvironment('CONTEXTA_APP_ROLE')
const appPassword = requireEnvironment('CONTEXTA_APP_PASSWORD')
const migratorRole = requireEnvironment('CONTEXTA_MIGRATOR_ROLE')
const migratorPassword = requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD')

if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Learning facts integration tests require local PostgreSQL')
}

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

const appUrl = connectionUrl(appRole, appPassword)
const migratorUrl = connectionUrl(migratorRole, migratorPassword)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET ??= 'learning-facts-integration-secret-at-least-32-characters'

const appSql = postgres(appUrl, { max: 6, prepare: false })
const migratorSql = postgres(migratorUrl, { max: 1, prepare: false })
const fixture = {
  adminId: '',
  accountId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  wordbookId: '',
  releaseId: '',
  appearanceIds: [] as string[],
  words: [] as Array<{ wordId: string; revisionId: string; releaseItemId: string }>,
}

type LearningFactsModule = typeof import('@/modules/learning-facts')
type LearnerIdentityModule = typeof import('@/modules/learner-identity')
type ReleaseReaderModule = typeof import('@/modules/content/release/learning-reader')
type ReleaseServiceModule = typeof import('@/modules/content/release/service')
let learningFacts: LearningFactsModule
let learnerIdentity: LearnerIdentityModule
let releaseReader: ReleaseReaderModule
let releaseService: ReleaseServiceModule
let service: ReturnType<LearningFactsModule['createLearningFactsService']>
let rewards: ReturnType<
  typeof import('@/modules/learning-rewards/service').createLearningRewardsService
>

function contentSnapshot(
  wordId: string,
  revisionId: string,
  lemma: string,
): ReleaseContentSnapshotV1 {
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
    questions: [
      {
        questionId: randomUUID(),
        position: 1,
        focus: 'vocabulary_in_context',
        context: { text: { en: `${lemma} context`, zh: '测试语境' }, targetText: lemma },
        prompt: { en: `Is ${lemma} used correctly?`, zh: '该词使用正确吗？' },
        explanationZh: '集成测试解析',
        evidence: { quote: lemma, explanationZh: '集成测试证据' },
        senseId: null,
        type: 'true_false',
        answer: true,
      },
      {
        questionId: randomUUID(),
        position: 2,
        focus: 'reading_comprehension',
        context: {
          text: { en: `Second ${lemma} context`, zh: '第二个测试语境' },
          targetText: lemma,
        },
        prompt: { en: 'Is the statement supported?', zh: '陈述得到支持吗？' },
        explanationZh: '第二条集成测试解析',
        evidence: { quote: lemma, explanationZh: '第二条集成测试证据' },
        senseId: null,
        type: 'true_false',
        answer: false,
      },
    ],
  }
}

beforeAll(async () => {
  ;[learningFacts, learnerIdentity, releaseReader, releaseService] = await Promise.all([
    import('@/modules/learning-facts'),
    import('@/modules/learner-identity'),
    import('@/modules/content/release/learning-reader'),
    import('@/modules/content/release/service'),
  ])
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Learning facts integration tests require an administrator')
  fixture.adminId = admin.id

  const repository = learnerIdentity.createDrizzleLearnerAccountRepository()
  const identityService = learnerIdentity.createLearnerIdentityService({
    repository,
    subjectDigestKey: Buffer.alloc(32, 13).toString('base64'),
  })
  const resolved = await identityService.resolveProviderAccount({
    provider: 'wechat',
    providerAppId: 'learning-facts-integration',
    providerSubject: `learning-facts-${randomUUID()}`,
  })
  fixture.accountId = resolved.account.id

  const suffix = randomUUID()
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Learning Facts ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create content source')
  fixture.sourceId = source.id
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id))
  const purpose = await ensureTestLearningPurpose(appSql)
  const [wordbook] = await appSql<Array<{ id: string }>>`
    insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
    values (${`learning-${suffix}`}, 'Learning Facts Integration', 'Learning Facts Integration', ${purpose.id}, ${fixture.themeId}, 'arch-book', ${admin.id})
    returning id
  `
  if (!wordbook) throw new Error('Failed to create wordbook')
  fixture.wordbookId = wordbook.id

  for (const [index, lemma] of ['factalpha', 'factbeta'].entries()) {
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
    await appSql`
      insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
      values (${wordbook.id}, ${word.id}, ${index + 1}, ${admin.id})
    `
    fixture.words.push({ wordId: word.id, revisionId: revision.id, releaseItemId: '' })
  }

  const [release] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes,
      activated_at, created_by_admin_user_id, activated_by_admin_user_id
    ) values (${wordbook.id}, 'local', 1, 'active', 'Learning facts integration', now(), ${admin.id}, ${admin.id})
    returning id
  `
  if (!release) throw new Error('Failed to create release')
  fixture.releaseId = release.id
  for (const [index, word] of fixture.words.entries()) {
    const snapshot = contentSnapshot(word.wordId, word.revisionId, `word-${index + 1}`)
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
    word.releaseItemId = item.id
  }

  service = learningFacts.createLearningFactsService({
    repository: learningFacts.createDrizzleLearningFactsRepository({
      buddyProgression: defineBuddyProgression({
        levels: [
          { level: 1, minimumXp: 0 },
          { level: 2, minimumXp: 2 },
          { level: 3, minimumXp: 20 },
        ],
        forms: [{ buddyId: 'timi', formId: 'test-event-unlock', requiredLevel: 2 }],
      }),
    }),
    releaseReader: releaseReader.createLearningReleaseReader('local'),
    learnerIdentity: identityService,
  })
  const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
  rewards = createLearningRewardsService({ learnerIdentity: identityService })
})

afterAll(async () => {
  if (fixture.accountId) {
    await migratorSql`delete from learning_idempotency_records where account_id = ${fixture.accountId}`
    const subjects = await migratorSql<Array<{ anonymousSubjectId: string }>>`
      select distinct anonymous_subject_id as "anonymousSubjectId"
      from learning_training_sessions
      where release_id = ${fixture.releaseId} and anonymous_subject_id is not null
    `
    for (const subject of subjects) {
      await migratorSql`delete from learning_reward_transactions where anonymous_subject_id = ${subject.anonymousSubjectId}`
      await migratorSql`delete from learning_point_redemptions where anonymous_subject_id = ${subject.anonymousSubjectId}`
    }
    await migratorSql`delete from learning_reward_transactions where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_point_redemptions where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_daily_question_claims where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_daily_goal_history where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_daily_goals where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_reward_badges where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_badge_wordbook_completions where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_buddy_selections where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_buddy_ownership where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_companions where account_id = ${fixture.accountId}`
    for (const appearanceId of fixture.appearanceIds) {
      await migratorSql`delete from learning_appearances where id = ${appearanceId}`
    }
    await migratorSql`delete from learning_current_wordbooks where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_bookmarks where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_needs_review where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_daily_word_completions where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_word_completions where account_id = ${fixture.accountId}`
    await migratorSql`delete from learning_events where session_id in (select id from learning_training_sessions where release_id = ${fixture.releaseId})`
    await migratorSql`delete from learning_training_sessions where release_id = ${fixture.releaseId}`
  }
  if (fixture.releaseId) {
    await migratorSql`delete from release_revocations where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_release_items where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_releases where id = ${fixture.releaseId}`
  }
  if (fixture.wordbookId) {
    await migratorSql`delete from wordbook_words where wordbook_id = ${fixture.wordbookId}`
    await migratorSql`delete from wordbooks where id = ${fixture.wordbookId}`
  }
  for (const word of fixture.words) {
    await migratorSql`delete from word_revisions where id = ${word.revisionId}`
    await migratorSql`delete from words where id = ${word.wordId}`
  }
  if (fixture.sourceId) {
    // Owned theme history is removed by the isolated schema teardown.
  }
  if (fixture.accountId) {
    await migratorSql`delete from learner_identity_events where account_id = ${fixture.accountId}`
    await migratorSql`delete from learner_accounts where id = ${fixture.accountId}`
  }
  await appSql.end()
  await migratorSql.end()
  releaseService.resetReleaseRevocationParticipant()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('builtin learning milestone medals in real settlement transactions', () => {
  type MilestoneWord = {
    wordId: string
    revisionId: string
    releaseItemId: string
    snapshot: ReleaseContentSnapshotV1
  }
  type MilestoneBook = { id: string; releaseId: string; words: MilestoneWord[] }
  type Levels = Array<{ level: number; minimumXp: number }>
  const milestoneIds = ['thirtyWordsCompletion', 'perfectWordGroup', 'maxAccountLevel']
  const accounts: string[] = []
  let book: MilestoneBook
  let duplicateBook: MilestoneBook
  let previousRules: postgres.RowList<postgres.Row[]>
  let previousLevels: postgres.RowList<postgres.Row[]>
  let previousForms: postgres.RowList<postgres.Row[]>
  let previousOverrides: postgres.RowList<postgres.Row[]>
  let previousBadges: postgres.RowList<postgres.Row[]>

  const actor = () => ({ adminUserId: fixture.adminId, role: 'admin' as const })

  async function levels(entries: Levels) {
    await appSql`delete from learning_account_levels`
    for (const entry of entries)
      await appSql`insert into learning_account_levels(level,minimum_xp) values(${entry.level},${entry.minimumXp})`
  }

  async function makeBook(existing?: readonly MilestoneWord[]): Promise<MilestoneBook> {
    const purpose = await ensureTestLearningPurpose(appSql)
    const suffix = randomUUID()
    const [storedBook] = await appSql<Array<{ id: string }>>`
      insert into wordbooks(code,name,title_en,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
      values(${`milestones-${suffix}`},'Milestone fixture','Milestone fixture',${purpose.id},${fixture.themeId},'arch-book',${fixture.adminId}) returning id
    `
    if (!storedBook) throw new Error('Missing milestone wordbook')
    const [release] = await appSql<Array<{ id: string }>>`
      insert into wordbook_releases(wordbook_id,environment,version,status,activated_at,created_by_admin_user_id,activated_by_admin_user_id)
      values(${storedBook.id},'local',1,'active',now(),${fixture.adminId},${fixture.adminId}) returning id
    `
    if (!release) throw new Error('Missing milestone release')
    const words: MilestoneWord[] = []
    for (let i = 0; i < (existing?.length ?? 31); i++) {
      let source = existing?.[i]
      if (!source) {
        const lemma = `milestone-${i}-${suffix}`
        const [word] = await appSql<Array<{ id: string }>>`
          insert into words(lemma,normalized_lemma,created_by_admin_user_id)
          values(${lemma},${lemma},${fixture.adminId}) returning id
        `
        if (!word) throw new Error('Missing milestone word')
        const [revision] = await appSql<Array<{ id: string }>>`
          insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,creation_method,revision_number,status,content_hash,created_by_admin_user_id,approved_by_admin_user_id,approved_at)
          values(${word.id},${purpose.id},${fixture.themeId},${fixture.scopeId},'manual',1,'approved',${'b'.repeat(64)},${fixture.adminId},${fixture.adminId},now()) returning id
        `
        if (!revision) throw new Error('Missing milestone revision')
        const snapshot = contentSnapshot(word.id, revision.id, lemma)
        const template = snapshot.questions[0]
        if (template?.type !== 'true_false') throw new Error('Missing test question')
        snapshot.questions = Array.from({ length: i === 28 ? 5 : i === 29 ? 10 : 2 }, (_, j) => ({
          ...template,
          questionId: randomUUID(),
          position: j + 1,
          answer: j % 2 === 0,
        }))
        source = { wordId: word.id, revisionId: revision.id, releaseItemId: '', snapshot }
      }
      await appSql`insert into wordbook_words(wordbook_id,word_id,position,created_by_admin_user_id)
        values(${storedBook.id},${source.wordId},${i + 1},${fixture.adminId})`
      const [item] = await appSql<Array<{ id: string }>>`
        insert into wordbook_release_items(release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at)
        values(${release.id},${source.wordId},${source.revisionId},${i + 1},'release-content-snapshot.v1',${stableGenerationHash(source.snapshot)},${appSql.json(source.snapshot)},now()) returning id
      `
      if (!item) throw new Error('Missing milestone release item')
      words.push({ ...source, releaseItemId: item.id })
    }
    return { id: storedBook.id, releaseId: release.id, words }
  }

  async function learner() {
    const identity = learnerIdentity.createLearnerIdentityService({
      repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 23).toString('base64'),
    })
    const { account } = await identity.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'learning-milestone-medals',
      providerSubject: randomUUID(),
    })
    accounts.push(account.id)
    let at = new Date('2034-01-01T03:00:00Z')
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    const timed = learningFacts.createLearningFactsService({
      repository,
      releaseReader: releaseReader.createLearningReleaseReader('local'),
      learnerIdentity: identity,
      now: () => at,
    })
    const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
    const overview = createLearningRewardsService({ learnerIdentity: identity, now: () => at })
    const create = async (
      index: number,
      purpose: 'practice' | 'review' = 'practice',
      target = book,
    ) => {
      const word = target.words[index]
      if (!word) throw new Error('Missing milestone word')
      return timed.createOrResumeTrainingSession({
        accountId: account.id,
        wordbookId: target.id,
        releaseId: target.releaseId,
        releaseItemId: word.releaseItemId,
        purpose,
        idempotencyKey: randomUUID(),
      })
    }
    type Created = Awaited<ReturnType<typeof create>>
    const request = (
      created: Created,
      index: number,
      type: 'answer' | 'reveal' | 'skip' = 'answer',
      correct = true,
    ) => {
      const question = created.session.questions[index]
      const frozen = created.frozenSession.contentSnapshot.questions.find(
        (q) => q.questionId === question?.questionId,
      )
      if (!question || frozen?.type !== 'true_false') throw new Error('Missing milestone question')
      at = new Date(+at + 1000)
      return {
        accountId: account.id,
        sessionId: created.session.id,
        questionId: question.questionId,
        expectedSessionVersion: created.session.version,
        clientEventId: randomUUID(),
        idempotencyKey: randomUUID(),
        type,
        ...(type === 'answer'
          ? { answer: { kind: 'trueFalse', value: correct ? frozen.answer : !frozen.answer } }
          : {}),
      }
    }
    const finish = async (created: Created) => {
      let state = created
      const events: Array<{
        input: ReturnType<typeof request>
        result: Awaited<ReturnType<typeof timed.appendTrainingEvent>>
      }> = []
      for (let i = 0; i < created.session.questions.length; i++) {
        if (state.session.questions[i]?.state !== 'pending') continue
        const input = request(state, i)
        const result = await timed.appendTrainingEvent(input)
        events.push({ input, result })
        state = { ...created, session: result.session }
      }
      return events
    }
    const owns = async (id: string) => appSql<Array<{ grantedAt: Date }>>`
      select granted_at as "grantedAt" from learning_reward_badges where account_id=${account.id} and badge_id=${id}
    `
    const seed = async (count: number) => {
      for (const word of book.words.slice(0, count))
        await appSql`insert into learning_word_completions(account_id,wordbook_id,word_id,latest_word_revision_id,first_completed_at,latest_completed_at)
          values(${account.id},${book.id},${word.wordId},${word.revisionId},${at},${at}) on conflict do nothing`
    }
    return { account, timed, overview, create, request, finish, owns, seed }
  }

  beforeAll(async () => {
    ;[previousRules, previousLevels, previousForms, previousOverrides, previousBadges] =
      await Promise.all([
        appSql`select * from learning_reward_rules`,
        appSql`select * from learning_account_levels`,
        appSql`select * from learning_buddy_form_levels`,
        appSql`select * from learning_xp_rule_overrides`,
        appSql`select * from learning_badge_definitions where id in ${appSql(milestoneIds)}`,
      ])
    await appSql`delete from learning_buddy_form_levels`
    await appSql`delete from learning_xp_rule_overrides`
    await levels([{ level: 1, minimumXp: 0 }])
    await appSql`delete from learning_reward_rules`
    for (const [code, amount] of [
      ['questionHandledFirst', 1],
      ['questionHandledRepeat', 1],
      ['repeatPracticeDailyLimit', 100],
    ] as const)
      await appSql`insert into learning_reward_rules(event_code,amount,enabled) values(${code},${amount},true)`
    book = await makeBook()
    const duplicate = book.words[28]
    if (!duplicate) throw new Error('Missing repeated word')
    duplicateBook = await makeBook([duplicate])
  })

  afterAll(async () => {
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    for (const id of accounts) await repository.anonymizeAccount(id)
    for (const table of [
      'learning_reward_rules',
      'learning_account_levels',
      'learning_buddy_form_levels',
      'learning_xp_rule_overrides',
    ] as const) {
      await appSql.unsafe(`delete from ${table}`)
    }
    for (const [table, previous] of [
      ['learning_reward_rules', previousRules],
      ['learning_account_levels', previousLevels],
      ['learning_buddy_form_levels', previousForms],
      ['learning_xp_rule_overrides', previousOverrides],
    ] as const)
      if (previous.length) await appSql`insert into ${appSql(table)} ${appSql(previous)}`
    await appSql`delete from learning_badge_definitions where id in ${appSql(milestoneIds)}`
    if (previousBadges.length)
      await appSql`insert into learning_badge_definitions ${appSql(previousBadges)}`
  })

  it('grants at thirty distinct words, not at 29, on repeats, on cross-book duplicates or on reads', async () => {
    const l = await learner()
    await l.seed(28)
    const twentyNinth = (await l.finish(await l.create(28))).at(-1)
    expect(twentyNinth?.result.reward.badgesGranted).not.toContain('thirtyWordsCompletion')
    expect(await l.owns('thirtyWordsCompletion')).toHaveLength(0)
    expect((await l.overview.getRewards(l.account.id)).learnedWordCount).toBe(29)
    expect(
      (await l.finish(await l.create(28))).every(
        ({ result }) => !result.reward.badgesGranted.includes('thirtyWordsCompletion'),
      ),
    ).toBe(true)
    const repeatedAcrossBooks = (await l.finish(await l.create(0, 'practice', duplicateBook))).at(
      -1,
    )
    expect(repeatedAcrossBooks?.result.reward.badgesGranted).not.toContain('thirtyWordsCompletion')
    expect((await l.overview.getRewards(l.account.id)).learnedWordCount).toBe(29)
    const thirtieth = (await l.finish(await l.create(29))).at(-1)
    if (!thirtieth) throw new Error('Missing thirtieth completion')
    expect(thirtieth.result.reward.badgesGranted).toContain('thirtyWordsCompletion')
    expect((await l.overview.getRewards(l.account.id)).learnedWordCount).toBe(30)
    const original = await l.owns('thirtyWordsCompletion')
    expect(original).toHaveLength(1)
    expect((await l.timed.appendTrainingEvent(thirtieth.input)).reward.badgesGranted).toEqual(
      thirtieth.result.reward.badgesGranted,
    )
    expect((await l.finish(await l.create(30))).at(-1)?.result.reward.badgesGranted).not.toContain(
      'thirtyWordsCompletion',
    )
    expect(await l.owns('thirtyWordsCompletion')).toEqual(original)
  })

  it.each([5, 10])(
    'requires every frozen question of a %i-question practice group and grants only once',
    async (count) => {
      const l = await learner()
      const created = await l.create(count === 5 ? 28 : 29)
      expect(created.session.questions).toHaveLength(count)
      const firstInput = l.request(created, 0)
      const first = await l.timed.appendTrainingEvent(firstInput)
      expect(first.completed).toBe(false)
      expect(first.reward.badgesGranted).not.toContain('perfectWordGroup')
      const final = (await l.finish({ ...created, session: first.session })).at(-1)
      if (!final) throw new Error('Missing group completion')
      expect(final.result.completed).toBe(true)
      expect(final.result.reward.badgesGranted).toContain('perfectWordGroup')
      const granted = await l.owns('perfectWordGroup')
      expect(granted).toHaveLength(1)
      const replays = await Promise.all([
        l.timed.appendTrainingEvent(final.input),
        l.timed.appendTrainingEvent({ ...final.input, idempotencyKey: randomUUID() }),
      ])
      expect(
        replays.every(
          (result) => result.idempotent && result.reward.badgesGranted.includes('perfectWordGroup'),
        ),
      ).toBe(true)
      expect(
        (await l.finish(await l.create(30))).at(-1)?.result.reward.badgesGranted,
      ).not.toContain('perfectWordGroup')
      expect(await l.owns('perfectWordGroup')).toEqual(granted)
    },
  )

  it.each(['wrong', 'reveal', 'skip'] as const)(
    'rejects a group containing %s and excludes later corrected review answers',
    async (kind) => {
      const l = await learner()
      const created = await l.create(28)
      const first = await l.timed.appendTrainingEvent(
        l.request(created, 0, kind === 'wrong' ? 'answer' : kind, kind !== 'wrong'),
      )
      const finished = await l.finish({ ...created, session: first.session })
      expect(finished.at(-1)?.result.completed).toBe(true)
      expect(
        finished.every(({ result }) => !result.reward.badgesGranted.includes('perfectWordGroup')),
      ).toBe(true)
      expect(await l.owns('perfectWordGroup')).toHaveLength(0)
      if (kind !== 'skip') {
        const review = await l.create(28, 'review')
        expect((await l.finish(review)).at(-1)?.result.reward.badgesGranted).not.toContain(
          'perfectWordGroup',
        )
        expect(await l.owns('perfectWordGroup')).toHaveLength(0)
      }
    },
  )

  it.each(['superseded', 'revoked'] as const)(
    'does not settle the last correct answer of a %s group',
    async (status) => {
      const l = await learner()
      const created = await l.create(0)
      const first = await l.timed.appendTrainingEvent(l.request(created, 0))
      await appSql`update learning_training_sessions set status=${status},superseded_at=${status === 'superseded' ? new Date() : null},revoked_at=${status === 'revoked' ? new Date() : null} where id=${created.session.id}`
      const input = l.request({ ...created, session: first.session }, 1)
      await expect(l.timed.appendTrainingEvent(input)).rejects.toMatchObject({
        code: status === 'revoked' ? 'RELEASE_REVOKED' : 'SESSION_TERMINAL',
      })
      expect(await l.owns('perfectWordGroup')).toHaveLength(0)
      expect(
        await appSql`select 1 from learning_events where client_event_id=${input.clientEventId}`,
      ).toHaveLength(0)
    },
  )

  it('uses configured post-settlement XP, excludes level one, and never grants from configuration changes or reads', async () => {
    const l = await learner()
    await levels([{ level: 1, minimumXp: 0 }])
    expect((await l.finish(await l.create(0))).at(-1)?.result.reward.badgesGranted).not.toContain(
      'maxAccountLevel',
    )
    expect(await l.owns('maxAccountLevel')).toHaveLength(0)
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 6 },
    ])
    const another = await l.create(1)
    const third = await l.timed.appendTrainingEvent(l.request(another, 0))
    expect(third.reward.level).toMatchObject({ level: 1, nextLevelXp: 6 })
    expect(third.reward.badgesGranted).not.toContain('maxAccountLevel')
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 3 },
    ])
    expect((await l.overview.getRewards(l.account.id)).level).toMatchObject({
      level: 2,
      nextLevelXp: null,
    })
    expect(await l.owns('maxAccountLevel')).toHaveLength(0)
    const input = l.request({ ...another, session: third.session }, 1)
    const attained = await l.timed.appendTrainingEvent(input)
    expect(attained.reward.level).toMatchObject({ level: 2, nextLevelXp: null })
    expect(attained.reward.badgesGranted).toContain('maxAccountLevel')
    const original = await l.owns('maxAccountLevel')
    expect((await l.timed.appendTrainingEvent(input)).reward.badgesGranted).toEqual(
      attained.reward.badgesGranted,
    )
    expect((await l.finish(await l.create(2))).at(-1)?.result.reward.badgesGranted).not.toContain(
      'maxAccountLevel',
    )
    expect(await l.owns('maxAccountLevel')).toEqual(original)
    await levels([{ level: 1, minimumXp: 0 }])
  })

  it('does not infer an unconfigured maximum and grants exactly when the default Lv 30 threshold is reached', async () => {
    const { initialLevelThresholds } = await import('../scripts/rewards/reward-parameter-plan')
    await levels([])
    const unconfigured = await learner()
    const noLevels = (await unconfigured.finish(await unconfigured.create(0))).at(-1)
    expect(noLevels?.result.reward.level).toMatchObject({ level: 1, nextLevelXp: null })
    expect(await unconfigured.owns('maxAccountLevel')).toHaveLength(0)

    await levels(
      initialLevelThresholds.map((minimumXp, index) => ({ level: index + 1, minimumXp })),
    )
    const l = await learner()
    await appSql`insert into learning_reward_transactions(account_id,unit,amount,reason,source_type,source_id,occurred_at)
      values(${l.account.id},'xp',20638,'questionHandled','learningEvent',${randomUUID()},now())`
    expect((await l.overview.getRewards(l.account.id)).level).toMatchObject({
      level: 29,
      nextLevelXp: 20640,
    })
    expect(await l.owns('maxAccountLevel')).toHaveLength(0)
    const created = await l.create(0)
    const first = await l.timed.appendTrainingEvent(l.request(created, 0))
    expect(first.reward.xpTotal).toBe(20639)
    expect(first.reward.badgesGranted).not.toContain('maxAccountLevel')
    const final = (await l.finish({ ...created, session: first.session })).at(-1)
    expect(final?.result.reward).toMatchObject({
      xpTotal: 20640,
      level: { level: 30, nextLevelXp: null },
    })
    expect(final?.result.reward.badgesGranted).toContain('maxAccountLevel')
    expect(await l.owns('maxAccountLevel')).toHaveLength(1)
    await levels([{ level: 1, minimumXp: 0 }])
  })

  it('rolls back awards, XP, completion and session progress when the accepted event cannot be committed', async () => {
    const l = await learner()
    await l.seed(29)
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 10 },
    ])
    const created = await l.create(29)
    let state = created
    for (let i = 0; i < 9; i++) {
      const result = await l.timed.appendTrainingEvent(l.request(state, i))
      state = { ...created, session: result.session }
    }
    const input = l.request(state, 9)
    await migratorSql.unsafe(`create function reject_milestone_event() returns trigger language plpgsql as $$
      begin if NEW.type='answer' and NEW.reward_outcome->'badgesGranted' ? 'perfectWordGroup' then
        raise exception 'Milestone commit failure probe'; end if; return NEW; end $$`)
    await migratorSql.unsafe(
      'create trigger reject_milestone_event before insert on learning_events for each row execute function reject_milestone_event()',
    )
    try {
      await expect(l.timed.appendTrainingEvent(input)).rejects.toMatchObject({
        cause: { message: 'Milestone commit failure probe' },
      })
      for (const id of milestoneIds) expect(await l.owns(id)).toHaveLength(0)
      expect(
        await appSql`select 1 from learning_events where client_event_id=${input.clientEventId}`,
      ).toHaveLength(0)
      expect(
        await appSql`select 1 from learning_word_completions where account_id=${l.account.id} and word_id=${created.session.wordId}`,
      ).toHaveLength(0)
      expect(
        await l.timed.getTrainingSession({
          accountId: l.account.id,
          sessionId: created.session.id,
        }),
      ).toMatchObject({ status: 'inProgress', version: state.session.version })
      expect((await l.overview.getRewards(l.account.id)).xpTotal).toBe(9)
    } finally {
      await migratorSql.unsafe('drop trigger reject_milestone_event on learning_events')
      await migratorSql.unsafe('drop function reject_milestone_event()')
    }
    const retried = await l.timed.appendTrainingEvent(input)
    expect(retried.idempotent).toBe(false)
    expect(retried.reward.badgesGranted).toEqual([
      'firstWordCompletion',
      'thirtyWordsCompletion',
      'perfectWordGroup',
      'maxAccountLevel',
    ])
    await levels([{ level: 1, minimumXp: 0 }])
  })

  it('serializes two completed groups so only one accepted event grants each account milestone', async () => {
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 11 },
    ])
    const l = await learner()
    await l.seed(29)
    const a = await l.create(29),
      b = await l.create(30)
    let state = a
    for (let i = 0; i < 9; i++) {
      const result = await l.timed.appendTrainingEvent(l.request(state, i))
      state = { ...a, session: result.session }
    }
    const firstB = await l.timed.appendTrainingEvent(l.request(b, 0))
    const inputs = [l.request(state, 9), l.request({ ...b, session: firstB.session }, 1)]
    const results = await Promise.all(inputs.map((input) => l.timed.appendTrainingEvent(input)))
    for (const id of milestoneIds) {
      expect(results.filter((result) => result.reward.badgesGranted.includes(id))).toHaveLength(1)
      expect(await l.owns(id)).toHaveLength(1)
    }
    for (const [i, input] of inputs.entries())
      expect((await l.timed.appendTrainingEvent(input)).reward.badgesGranted).toEqual(
        results[i]?.reward.badgesGranted,
      )
    await levels([{ level: 1, minimumXp: 0 }])
  })

  it('blocks all disabled milestones, does not backfill after restoring them, and freezes simultaneous awards in catalog order', async () => {
    const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
    for (const id of milestoneIds) await setBadgeEnabled(actor(), id, false)
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 2 },
    ])
    const disabled = await learner()
    await disabled.seed(29)
    const prior = (await disabled.finish(await disabled.create(29))).at(-1)
    for (const id of milestoneIds) expect(await disabled.owns(id)).toHaveLength(0)
    for (const id of milestoneIds) await setBadgeEnabled(actor(), id, true)
    await disabled.overview.getRewards(disabled.account.id)
    for (const id of milestoneIds) expect(await disabled.owns(id)).toHaveLength(0)
    // A repeat with no new Word Completion cannot backfill the thirty-word award.
    const repeated = await disabled.finish(await disabled.create(29))
    expect(repeated.at(-1)?.result.reward.badgesGranted).not.toContain('thirtyWordsCompletion')
    expect(repeated.every(({ result }) => result.reward.eventXpGranted === 0)).toBe(true)
    expect(repeated[0]?.result.reward.badgesGranted).toContain('maxAccountLevel')
    if (!prior) throw new Error('Missing disabled completion')
    expect((await disabled.timed.appendTrainingEvent(prior.input)).reward.badgesGranted).toEqual(
      prior.result.reward.badgesGranted,
    )
    expect(await disabled.owns('thirtyWordsCompletion')).toHaveLength(0)
    expect(
      (await disabled.finish(await disabled.create(30))).at(-1)?.result.reward.badgesGranted,
    ).toContain('thirtyWordsCompletion')

    const fresh = await learner()
    await fresh.seed(29)
    await levels([
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 10 },
    ])
    const result = (await fresh.finish(await fresh.create(29))).at(-1)
    if (!result) throw new Error('Missing simultaneous award event')
    expect(result.result.reward.badgesGranted).toEqual([
      'firstWordCompletion',
      'thirtyWordsCompletion',
      'perfectWordGroup',
      'maxAccountLevel',
    ])
    const [event] = await appSql<Array<{ reward: { badgesGranted: string[] } }>>`
      select reward_outcome as reward from learning_events where client_event_id=${result.input.clientEventId}
    `
    expect(event?.reward.badgesGranted).toEqual(result.result.reward.badgesGranted)
    const facts = await appSql<Array<{ badgeId: string; grantedAt: Date }>>`
      select badge_id as "badgeId",granted_at as "grantedAt" from learning_reward_badges
      where account_id=${fresh.account.id} and badge_id in ${appSql(milestoneIds)} order by badge_id
    `
    expect(facts).toHaveLength(3)
    for (const id of milestoneIds) await setBadgeEnabled(actor(), id, false)
    expect((await fresh.timed.appendTrainingEvent(result.input)).reward.badgesGranted).toEqual(
      result.result.reward.badgesGranted,
    )
    expect(
      await appSql`select badge_id as "badgeId",granted_at as "grantedAt" from learning_reward_badges where account_id=${fresh.account.id} and badge_id in ${appSql(milestoneIds)} order by badge_id`,
    ).toEqual(facts)
    for (const id of milestoneIds) await setBadgeEnabled(actor(), id, true)
    await levels([{ level: 1, minimumXp: 0 }])
  })
})

describe('server-owned practice clocks with real training events', () => {
  it('counts only confirmed server time, protects streams and replays, and preserves goals and history', async () => {
    const identity = learnerIdentity.createLearnerIdentityService({
      repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 17).toString('base64'),
    })
    const { account } = await identity.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'goal-integration',
      providerSubject: randomUUID(),
    })
    const [clientA, clientB] =
      await migratorSql`insert into learner_client_sessions(account_id,channel,security_version) values(${account.id},'wechat',1),(${account.id},'wechat',1) returning id`
    if (!clientA || !clientB) throw new Error('Missing client sessions')
    let clock = new Date('2032-04-01T03:00:00Z')
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    const timed = learningFacts.createLearningFactsService({
      repository,
      releaseReader: releaseReader.createLearningReleaseReader('local'),
      learnerIdentity: identity,
      now: () => clock,
    })
    const { createLearningRewardsService } = await import('@/modules/learning-rewards/service')
    const plans = createLearningRewardsService({ learnerIdentity: identity, now: () => clock })
    const create = (purpose: 'practice' | 'review', wordIndex = 0) =>
      timed.createOrResumeTrainingSession({
        accountId: account.id,
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: fixture.words[wordIndex]?.releaseItemId ?? '',
        purpose,
        idempotencyKey: randomUUID(),
      })
    const report = (body: unknown, client = clientA.id, key = randomUUID()) =>
      plans.reportPracticeHeartbeat(account.id, client, body, key)
    const start = async (sessionId: string, client = clientA.id) =>
      (await report({ sessionId, action: 'start' }, client)).clock
    const send = async (
      sessionId: string,
      c: Awaited<ReturnType<typeof start>>,
      action: 'heartbeat' | 'pause' = 'heartbeat',
      client = clientA.id,
      key = randomUUID(),
    ) => report({ sessionId, clockId: c.clockId, sequence: c.sequence + 1, action }, client, key)
    const advance = (ms: number) => {
      clock = new Date(+clock + ms)
    }
    const finish = async (session: Awaited<ReturnType<typeof create>>) => {
      let version = session.session.version
      let result: Awaited<ReturnType<typeof timed.appendTrainingEvent>> | undefined
      for (const question of session.session.questions) {
        advance(1000)
        result = await timed.appendTrainingEvent({
          accountId: account.id,
          sessionId: session.session.id,
          questionId: question.questionId,
          expectedSessionVersion: version,
          clientEventId: randomUUID(),
          idempotencyKey: randomUUID(),
          type: 'answer',
          answer: { kind: 'trueFalse', value: question.position !== 1 },
        })
        version = result.session.version
      }
      return result
    }
    try {
      await plans.submitGoalAnswers(account.id, { schedule: 'A', intensity: 'A' }, randomUUID())
      await plans.updateGoalPlan(
        account.id,
        { targets: { minutes: 1, questions: 1, words: 1 }, enabled: true },
        randomUUID(),
      )
      const session = await create('practice'),
        id = session.session.id
      advance(3600_000) // Opening a long-lived session must not count the time since creation.
      const startKey = randomUUID()
      let c = (await report({ sessionId: id, action: 'start' }, clientA.id, startKey)).clock
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(0)
      for (let i = 0; i < 4; i++) {
        advance(15000)
        c = (await send(id, c)).clock
      }
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(60)
      const replayStart = await report({ sessionId: id, action: 'start' }, clientA.id, startKey)
      expect(replayStart.replayed).toBe(true)
      expect(replayStart.clock.sequence).toBe(0) // original acknowledgement, no anchor renewal
      advance(15000)
      const beatKey = randomUUID()
      const duplicate = await Promise.all([
        send(id, c, 'heartbeat', clientA.id, beatKey),
        send(id, c, 'heartbeat', clientA.id, beatKey),
      ])
      expect(duplicate.map((r) => r.replayed).sort()).toEqual([false, true])
      const first = duplicate[0]
      if (!first) throw new Error('Missing heartbeat result')
      c = first.clock
      expect(duplicate.every((r) => r.goalPlan.progress.seconds === 75)).toBe(true)
      await expect(
        report({ sessionId: id, action: 'start' }, clientA.id, beatKey),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' })
      await expect(send(id, { ...c, sequence: c.sequence - 1 })).rejects.toMatchObject({
        code: 'PRACTICE_CLOCK_CONFLICT',
      })
      await expect(send(id, c, 'heartbeat', clientB.id)).rejects.toMatchObject({
        code: 'PRACTICE_CLOCK_CONFLICT',
      })
      await expect(
        plans.reportPracticeHeartbeat(
          fixture.accountId,
          clientA.id,
          { sessionId: id, action: 'start' },
          randomUUID(),
        ),
      ).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' })
      await expect(report({ sessionId: randomUUID(), action: 'start' })).rejects.toMatchObject({
        code: 'SESSION_NOT_FOUND',
      })
      // A second device overlaps. The account union counts elapsed time once.
      let b = await start(id, clientB.id)
      advance(15000)
      ;[c, b] = await Promise.all([
        send(id, c).then((r) => r.clock),
        send(id, b, 'heartbeat', clientB.id).then((r) => r.clock),
      ])
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(90)
      c = (await send(id, c, 'pause')).clock
      b = (await send(id, b, 'pause', clientB.id)).clock
      advance(60000)
      await expect(send(id, c)).rejects.toMatchObject({ code: 'PRACTICE_CLOCK_CONFLICT' })
      c = await start(id)
      advance(45000)
      c = (await send(id, c)).clock // inclusive 45s window
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(135)
      advance(45001)
      c = (await send(id, c)).clock // expired: re-anchor, no backfill
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(135)
      advance(15000)
      c = (await send(id, c)).clock
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(150)
      // Server clock rollback must retain its high-water mark, never count the same seconds twice.
      advance(-5000)
      c = (await send(id, c)).clock
      advance(10000)
      c = (await send(id, c)).clock
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(155)
      const stale = c
      c = await start(id)
      await expect(send(id, stale, 'pause')).rejects.toMatchObject({
        code: 'PRACTICE_CLOCK_CONFLICT',
      })
      // Completion and the last heartbeat share the same account lock; one achievement only.
      const event = await finish(session)
      expect(event?.reward.goalPlanAchievedByEvent).toBe(true)
      advance(1000)
      const final = await send(id, c)
      expect(final.clock.status).toBe('paused')
      expect(final.goalPlan.progress.seconds).toBe(157) // clip to completion, not response time
      expect(final.achievedByRequest).toBe(false)
      await expect(start(id)).rejects.toMatchObject({ code: 'SESSION_TERMINAL' })
      const earned = final.goalPlan.achievement
      await plans.updateGoalPlan(
        account.id,
        { targets: { minutes: 100, questions: 100, words: 100 }, enabled: false },
        randomUUID(),
      )
      expect((await plans.getGoalPlan(account.id)).goalPlan.achievement).toEqual(earned)
      // Cross-day server intervals, including historic accepted ranges, retain the same union rules.
      clock = new Date('2032-04-02T15:59:45Z')
      const review = await create('review'),
        rid = review.session.id
      c = await start(rid)
      advance(30000)
      c = (await send(rid, c)).clock
      let history = (await plans.getGoalPlan(account.id)).history
      expect(history.find((d) => d.date === '2032-04-02')?.progress.seconds).toBe(15)
      expect(history.find((d) => d.date === '2032-04-03')?.progress.seconds).toBe(15)
      await finish(review)
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.words).toBe(1)
      // A final heartbeat after a long disconnect never backfills a completed session.
      advance(60000)
      await send(rid, c)
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(15)
      await appSql`insert into learning_practice_intervals(account_id,session_id,started_at,ended_at) values(${account.id},${rid},'2032-04-03T00:00:00Z','2032-04-03T00:01:00Z')`
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(75)
      const enable = await plans.updateGoalPlan(
        account.id,
        { targets: { minutes: 1, questions: 1, words: 1 }, enabled: true },
        randomUUID(),
      )
      expect(enable.goalPlan.achievement?.reason).toBe('reenabled')
      expect(enable.achievedByRequest).toBe(false)
      // The final heartbeat can supply the last missing goal, concurrently with completion.
      clock = new Date('2032-04-04T03:00:00Z')
      const race = await create('practice')
      c = await start(race.session.id)
      advance(30000)
      c = (await send(race.session.id, c)).clock
      const firstQuestion = race.session.questions[0]
      const lastQuestion = race.session.questions[1]
      if (!firstQuestion || !lastQuestion) throw new Error('Expected two questions')
      const firstEvent = await timed.appendTrainingEvent({
        accountId: account.id,
        sessionId: race.session.id,
        questionId: firstQuestion.questionId,
        expectedSessionVersion: race.session.version,
        clientEventId: randomUUID(),
        idempotencyKey: randomUUID(),
        type: 'answer',
        answer: { kind: 'trueFalse', value: true },
      })
      advance(30000)
      const [lastEvent, lastBeat] = await Promise.all([
        timed.appendTrainingEvent({
          accountId: account.id,
          sessionId: race.session.id,
          questionId: lastQuestion.questionId,
          expectedSessionVersion: firstEvent.session.version,
          clientEventId: randomUUID(),
          idempotencyKey: randomUUID(),
          type: 'answer',
          answer: { kind: 'trueFalse', value: false },
        }),
        send(race.session.id, c),
      ])
      expect(
        Number(lastEvent.reward.goalPlanAchievedByEvent) + Number(lastBeat.achievedByRequest),
      ).toBe(1)
      expect((await plans.getGoalPlan(account.id)).goalPlan).toMatchObject({
        progress: { seconds: 60, words: 1 },
        achievement: { reason: 'practice' },
      })
      // Presence without any action stops accruing at the idle limit; an answer re-opens the window.
      clock = new Date('2032-04-05T03:00:00Z')
      const idle = await create('practice', 1)
      c = await start(idle.session.id)
      for (let i = 0; i < 14; i++) {
        advance(15000)
        c = (await send(idle.session.id, c)).clock
      }
      expect(c.status).toBe('active')
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(180)
      const idleQuestion = idle.session.questions[0]
      if (!idleQuestion) throw new Error('Expected a question')
      advance(15000)
      await timed.appendTrainingEvent({
        accountId: account.id,
        sessionId: idle.session.id,
        questionId: idleQuestion.questionId,
        expectedSessionVersion: idle.session.version,
        clientEventId: randomUUID(),
        idempotencyKey: randomUUID(),
        type: 'answer',
        answer: { kind: 'trueFalse', value: true },
      })
      advance(15000)
      c = (await send(idle.session.id, c)).clock
      expect((await plans.getGoalPlan(account.id)).goalPlan.progress.seconds).toBe(210)
      // Revoked login sessions cannot keep timers alive.
      const other = await create('practice', 1)
      await migratorSql`update learner_client_sessions set revoked_at=${clock} where id=${clientB.id}`
      await expect(start(other.session.id, clientB.id)).rejects.toMatchObject({
        code: 'ACCOUNT_UNAVAILABLE',
      })
      // Release revocation and superseding also stop time writes.
      await migratorSql`update learning_training_sessions set status='superseded',superseded_at=${clock} where id=${other.session.id}`
      await expect(start(other.session.id)).rejects.toMatchObject({ code: 'SESSION_TERMINAL' })
      await migratorSql`update learning_training_sessions set status='revoked',superseded_at=null,revoked_at=${clock} where id=${other.session.id}`
      await expect(start(other.session.id)).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })
      history = (await plans.getGoalPlan(account.id)).history
      expect(history.find((d) => d.date === '2032-04-01')?.achievement).toEqual(earned)
    } finally {
      await repository.anonymizeAccount(account.id)
      expect(
        await appSql`select 1 from learning_practice_clocks where account_id=${account.id}`,
      ).toHaveLength(0)
      expect(
        await appSql`select 1 from learning_practice_intervals where account_id=${account.id}`,
      ).toHaveLength(0)
      await migratorSql`delete from learner_identity_events where account_id=${account.id}`
      await migratorSql`delete from learner_accounts where id=${account.id}`
    }
  }, 30000)
})

describe('learning facts PostgreSQL session invariants', () => {
  it('settles configurable actions from real accepted events and retains distinct-book facts until closure', async () => {
    const { configurableBadgeActions } = await import('@/modules/learning-rewards/badge-definition')
    const prefix = `eventBadge${randomUUID().replaceAll('-', '')}`
    const ids = new Map<string, string>()
    const definitions = [
      ...configurableBadgeActions.map((action, index) => ({
        action,
        id: `${prefix}${index}`,
        threshold: [
          'wordCompletion',
          'reviewCompleted',
          'practiceDay',
          'wordbookCompletion',
        ].includes(action)
          ? 2
          : 1,
      })),
      { action: 'wordCompletion', id: `${prefix}thirdWord`, threshold: 3 },
      { action: 'wordCompletion', id: `${prefix}resumedWord`, threshold: 2 },
      { action: 'wordbookCompletion', id: `${prefix}firstBook`, threshold: 1 },
    ]
    for (const [index, definition] of definitions.entries()) {
      ids.set(definition.action, ids.get(definition.action) ?? definition.id)
      await appSql`insert into learning_badge_definitions
        (id, name, description, material, action, threshold, asset_version, created_at)
        values (${definition.id}, '测试勋章', '仅用于行为验证', 'silver', ${definition.action}, ${definition.threshold}, '0000000000000000', ${new Date(2000000000000 + index)})`
    }
    const identity = learnerIdentity.createLearnerIdentityService({
      repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 7).toString('base64'),
    })
    const { account } = await identity.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'configured-medal-events',
      providerSubject: randomUUID(),
    })
    let extraWordbookId = ''
    let at = new Date('2031-04-01T03:00:00Z')
    const timed = learningFacts.createLearningFactsService({
      repository: learningFacts.createDrizzleLearningFactsRepository(),
      releaseReader: releaseReader.createLearningReleaseReader('local'),
      learnerIdentity: identity,
      now: () => at,
    })
    const run = async (
      wordIndex: number,
      purpose: 'practice' | 'review',
      mode: 'wrong' | 'correct',
      scope = {
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: fixture.words[wordIndex]?.releaseItemId ?? '',
      },
    ) => {
      const created = await timed.createOrResumeTrainingSession({
        accountId: account.id,
        ...scope,
        purpose,
        idempotencyKey: randomUUID(),
      })
      let version = created.session.version
      const results = []
      for (const question of created.session.questions) {
        const request = {
          accountId: account.id,
          sessionId: created.session.id,
          questionId: question.questionId,
          expectedSessionVersion: version,
          clientEventId: randomUUID(),
          idempotencyKey: randomUUID(),
          type: 'answer' as const,
          answer: {
            kind: 'trueFalse' as const,
            value: mode === 'correct' ? question.position === 1 : question.position !== 1,
          },
        }
        const result = await timed.appendTrainingEvent(request)
        version = result.session.version
        results.push({ result, request })
      }
      return results
    }
    try {
      const createdGrants =
        await appSql`select badge_id, granted_at from learning_reward_badges where account_id=${account.id}`
      expect(createdGrants.map((row) => row.badge_id)).toEqual(
        expect.arrayContaining(['accountWelcome', ids.get('accountCreated')]),
      )
      expect(
        createdGrants.every(
          (row) => new Date(row.granted_at).getTime() === new Date(account.createdAt).getTime(),
        ),
      ).toBe(true)
      expect(
        await appSql`select 1 from learning_reward_badges where account_id=${fixture.accountId} and badge_id=${ids.get('accountCreated') ?? ''}`,
      ).toHaveLength(0)
      await migratorSql`delete from learning_reward_badges where account_id=${account.id}`
      const { backfillAccountWelcome } = await import('@/modules/learning-rewards/welcome-backfill')
      expect(await backfillAccountWelcome({ accountIds: [account.id], apply: true })).toMatchObject(
        { granted: 1, failed: 0 },
      )
      expect(
        (
          await appSql`select badge_id from learning_reward_badges where account_id=${account.id}`
        ).map((row) => row.badge_id),
      ).toEqual(['accountWelcome'])
      await rewards.setDailyGoal(account.id, 1, randomUUID())
      const first = await run(0, 'practice', 'wrong')
      expect(first[0]?.result.reward.badgesGranted).toEqual([
        'firstDailyGoal',
        ids.get('dailyGoal'),
      ])
      expect(first.at(-1)?.result.reward.badgesGranted).not.toContain(ids.get('wordCompletion'))
      const reviewOne = await run(0, 'review', 'correct')
      expect(reviewOne[0]?.result.reward.badgesGranted).toEqual([
        'firstCorrectedMistake',
        ids.get('correctedMistake'),
      ])
      expect(reviewOne.at(-1)?.result.reward.badgesGranted).not.toContain(
        ids.get('reviewCompleted'),
      )
      await run(0, 'practice', 'wrong')
      const reviewTwo = await run(0, 'review', 'correct')
      expect(reviewTwo.at(-1)?.result.reward.badgesGranted).toContain(ids.get('reviewCompleted'))
      at = new Date('2031-04-02T03:00:00Z')
      // Keep the old rule below eligibility until the concurrent config commit.
      await appSql`update learning_badge_definitions set threshold=3 where id=${ids.get('wordCompletion') ?? ''}`
      const { db } = await import('@/db/client')
      const { sql } = await import('drizzle-orm')
      const { lockBadgeConfiguration } = await import(
        '@/modules/learning-rewards/badge-catalog-repository'
      )
      let releaseConfiguration!: () => void
      let signalLocked!: () => void
      const configurationGate = new Promise<void>((resolve) => {
        releaseConfiguration = resolve
      })
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve
      })
      const configurationSave = db.transaction(async (tx) => {
        await lockBadgeConfiguration(tx, 'write')
        await tx.execute(
          sql`update learning_badge_definitions set threshold=2 where id=${ids.get('wordCompletion') ?? ''}`,
        )
        await tx.execute(
          sql`update learning_badge_definitions set enabled=false where id=${`${prefix}resumedWord`}`,
        )
        signalLocked()
        await configurationGate
      })
      await locked
      const pendingSecond = run(1, 'practice', 'correct')
      let settlementBlocked = false
      try {
        const deadline = Date.now() + 3000
        while (Date.now() < deadline && !settlementBlocked) {
          const [state] = await migratorSql<Array<{ blocked: boolean }>>`select exists (
            select 1 from pg_locks where locktype='advisory' and mode='ShareLock' and not granted
              and objid = ((hashtext('learning-badge-catalog')::bigint & 4294967295)::oid)
          ) as blocked`
          settlementBlocked = state?.blocked ?? false
        }
      } finally {
        releaseConfiguration()
      }
      await configurationSave
      const second = await pendingSecond
      expect(settlementBlocked).toBe(true)
      const secondFinal = second.at(-1)
      if (!secondFinal) throw new Error('Missing completed event')
      expect(secondFinal.result.reward.badgesGranted).toEqual([
        'perfectWordGroup',
        'firstWordbookCompletion',
        ids.get('wordCompletion'),
        ids.get('practiceDay'),
        `${prefix}firstBook`,
      ])
      expect(
        await appSql`select 1 from learning_badge_wordbook_completions where account_id=${account.id}`,
      ).toHaveLength(1)
      await run(1, 'practice', 'correct')
      expect(
        await appSql`select 1 from learning_badge_wordbook_completions where account_id=${account.id}`,
      ).toHaveLength(1)
      await appSql`update learning_badge_definitions set threshold=1 where id=${ids.get('wordbookCompletion') ?? ''}`
      const replay = await timed.appendTrainingEvent(secondFinal.request)
      expect(replay.idempotent).toBe(true)
      expect(replay.reward.badgesGranted).toEqual(secondFinal.result.reward.badgesGranted)
      const { setBadgeEnabled } = await import('@/modules/learning-rewards/admin-badge-service')
      await setBadgeEnabled(
        { adminUserId: fixture.adminId, role: 'admin' },
        `${prefix}resumedWord`,
        true,
      )
      expect(
        await appSql`select 1 from learning_reward_badges where account_id=${account.id} and badge_id=${`${prefix}resumedWord`}`,
      ).toHaveLength(0)
      expect((await timed.appendTrainingEvent(secondFinal.request)).reward.badgesGranted).toEqual(
        secondFinal.result.reward.badgesGranted,
      )
      expect(
        await appSql`select 1 from learning_reward_badges where account_id=${account.id} and badge_id=${ids.get('wordbookCompletion') ?? ''}`,
      ).toHaveLength(0)
      await appSql`update learning_badge_definitions set threshold=2 where id=${ids.get('wordbookCompletion') ?? ''}`
      const originalReviewGrant =
        await appSql`select granted_at from learning_reward_badges where account_id=${account.id} and badge_id=${ids.get('reviewCompleted') ?? ''}`
      await appSql`update learning_badge_definitions set action='wordCompletion',threshold=1 where id=${ids.get('reviewCompleted') ?? ''}`
      const [book] = await appSql<
        Array<{ id: string }>
      >`insert into wordbooks (code,name,title_en,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
        select ${`configured-${prefix}`}, '第二个测试词本', 'Configured second book', purpose_id, theme_id, cover_preset_key, created_by_admin_user_id from wordbooks where id=${fixture.wordbookId} returning id`
      if (!book) throw new Error('Missing second book')
      extraWordbookId = book.id
      await appSql`insert into wordbook_words (wordbook_id,word_id,position,created_by_admin_user_id)
        values (${book.id},${fixture.words[0]?.wordId ?? ''},1,${fixture.adminId})`
      const [release] = await appSql<Array<{ id: string }>>`insert into wordbook_releases
        (wordbook_id,environment,version,status,release_notes,activated_at,created_by_admin_user_id,activated_by_admin_user_id)
        values (${book.id},'local',1,'active','Configured test',now(),${fixture.adminId},${fixture.adminId}) returning id`
      if (!release) throw new Error('Missing second release')
      const [item] = await appSql<Array<{ id: string }>>`insert into wordbook_release_items
        (release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at)
        select ${release.id},word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at
        from wordbook_release_items where id=${fixture.words[0]?.releaseItemId ?? ''} returning id`
      if (!item) throw new Error('Missing second release item')
      const otherBook = await run(0, 'practice', 'correct', {
        wordbookId: book.id,
        releaseId: release.id,
        releaseItemId: item.id,
      })
      expect(otherBook.at(-1)?.result.reward.badgesGranted).toEqual([
        ids.get('wordbookCompletion'),
        `${prefix}resumedWord`,
      ])
      expect(
        await appSql`select granted_at from learning_reward_badges where account_id=${account.id} and badge_id=${ids.get('reviewCompleted') ?? ''}`,
      ).toEqual(originalReviewGrant)
      expect(
        await appSql`select 1 from learning_badge_wordbook_completions where account_id=${account.id}`,
      ).toHaveLength(2)
      expect(
        await appSql`select 1 from learning_reward_badges where account_id=${account.id} and badge_id=${`${prefix}thirdWord`}`,
      ).toHaveLength(0)
      await learningFacts.createDrizzleLearningFactsRepository().anonymizeAccount(account.id)
      expect(
        await appSql`select 1 from learning_badge_wordbook_completions where account_id=${account.id}`,
      ).toHaveLength(0)
      expect(
        await appSql`select 1 from learning_reward_badges where account_id=${account.id}`,
      ).toHaveLength(0)
    } finally {
      await learningFacts.createDrizzleLearningFactsRepository().anonymizeAccount(account.id)
      const subjects = await migratorSql<
        Array<{ id: string }>
      >`select distinct anonymous_subject_id as id from learning_training_sessions where wordbook_id=${fixture.wordbookId} and anonymous_subject_id is not null`
      for (const subject of subjects) {
        await migratorSql`delete from learning_reward_transactions where anonymous_subject_id=${subject.id}`
        await migratorSql`delete from learning_events where anonymous_subject_id=${subject.id}`
        await migratorSql`delete from learning_training_sessions where anonymous_subject_id=${subject.id}`
      }
      await migratorSql`delete from learner_identity_events where account_id=${account.id}`
      await migratorSql`delete from learner_accounts where id=${account.id}`
      if (extraWordbookId) {
        await migratorSql`delete from wordbook_release_items where release_id in (select id from wordbook_releases where wordbook_id=${extraWordbookId})`
        await migratorSql`delete from wordbook_releases where wordbook_id=${extraWordbookId}`
        await migratorSql`delete from wordbook_words where wordbook_id=${extraWordbookId}`
        await migratorSql`delete from wordbooks where id=${extraWordbookId}`
      }
      for (const definition of definitions)
        await migratorSql`delete from learning_badge_definitions where id=${definition.id}`
    }
  })

  it('requires active review correction and preserves mid-session zero-XP awards', async () => {
    const identity = learnerIdentity.createLearnerIdentityService({
      repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 7).toString('base64'),
    })
    const { account } = await identity.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'medal-negative-cases',
      providerSubject: randomUUID(),
    })
    const word = fixture.words[0]
    if (!word) throw new Error('Missing fixture word')
    try {
      await rewards.setDailyGoal(account.id, 1, `medal-goal-${randomUUID()}`)
      const run = async (purpose: 'practice' | 'review', mode: 'reveal' | 'wrong' | 'correct') => {
        const created = await service.createOrResumeTrainingSession({
          accountId: account.id,
          wordbookId: fixture.wordbookId,
          releaseId: fixture.releaseId,
          releaseItemId: word.releaseItemId,
          purpose,
          idempotencyKey: `medal-create-${randomUUID()}`,
        })
        let version = created.session.version
        const results = []
        for (const question of created.session.questions) {
          const request = {
            accountId: account.id,
            sessionId: created.session.id,
            questionId: question.questionId,
            expectedSessionVersion: version,
            clientEventId: randomUUID(),
            idempotencyKey: `medal-event-${randomUUID()}`,
          }
          const result = await service.appendTrainingEvent(
            mode === 'reveal'
              ? {
                  ...request,
                  type: 'reveal',
                }
              : {
                  ...request,
                  type: 'answer',
                  answer: {
                    kind: 'trueFalse',
                    value: mode === 'correct' ? question.position === 1 : question.position !== 1,
                  },
                },
          )
          version = result.session.version
          results.push(result)
        }
        return results
      }
      const revealed = await run('practice', 'reveal')
      expect(revealed[0]?.completed).toBe(false)
      expect(revealed[0]?.reward.badgesGranted).toEqual(['firstDailyGoal'])
      expect(revealed.at(-1)?.reward.badgesGranted).not.toContain('firstWordbookCompletion')
      const revealReview = await run('review', 'correct')
      expect(
        revealReview.every((r) => !r.reward.badgesGranted.includes('firstCorrectedMistake')),
      ).toBe(true)
      const wrongPractice = await run('practice', 'wrong')
      expect(
        wrongPractice.every((r) => !r.reward.badgesGranted.includes('firstCorrectedMistake')),
      ).toBe(true)
      const corrected = await run('review', 'correct')
      expect(corrected[0]?.completed).toBe(false)
      expect(corrected[0]?.reward.eventXpGranted).toBe(0)
      expect(corrected[0]?.reward.badgesGranted).toEqual(['firstCorrectedMistake'])
      expect(corrected.at(-1)?.reward.badgesGranted).toEqual([])
      const ordinaryPractice = await run('practice', 'correct')
      expect(ordinaryPractice[0]?.reward.badgesGranted).toEqual([])
      expect(ordinaryPractice.at(-1)?.reward.badgesGranted).toEqual(['perfectWordGroup'])
    } finally {
      for (const table of [
        'learning_idempotency_records',
        'learning_reward_transactions',
        'learning_daily_question_claims',
        'learning_daily_goal_history',
        'learning_daily_goals',
        'learning_reward_badges',
        'learning_buddy_form_unlocks',
        'learning_needs_review',
        'learning_daily_word_completions',
        'learning_word_completions',
        'learning_events',
        'learning_training_sessions',
        'learner_identity_events',
      ])
        await migratorSql`delete from ${migratorSql(table)} where account_id=${account.id}`
      await migratorSql`delete from learner_accounts where id=${account.id}`
    }
  })
  it('creates one session under concurrency and permits another word in parallel', async () => {
    const firstWord = fixture.words[0]
    const secondWord = fixture.words[1]
    if (!firstWord || !secondWord) throw new Error('Learning fixture words are missing')

    const concurrent = await Promise.all(
      Array.from({ length: 6 }, () =>
        service.createOrResumeTrainingSession({
          accountId: fixture.accountId,
          wordbookId: fixture.wordbookId,
          releaseId: fixture.releaseId,
          releaseItemId: firstWord.releaseItemId,
          idempotencyKey: `concurrent-first-word`,
        }),
      ),
    )
    expect(new Set(concurrent.map((result) => result.session.id)).size).toBe(1)
    expect(concurrent.filter((result) => result.created)).toHaveLength(1)

    const second = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: secondWord.releaseItemId,
      idempotencyKey: `create-second-word`,
    })
    expect(second.created).toBe(true)
    expect(second.session.id).not.toBe(concurrent[0]?.session.id)
    const [count] = await appSql<Array<{ total: number }>>`
      select count(*)::int as total
      from learning_training_sessions
      where account_id = ${fixture.accountId} and status = 'in_progress'
    `
    expect(count?.total).toBe(2)

    const learningState = await service.getLearningState({ accountId: fixture.accountId })
    expect(learningState).toMatchObject({
      currentWordbook: null,
      wordbooks: [
        expect.objectContaining({
          wordbookId: fixture.wordbookId,
          availability: 'available',
        }),
      ],
      lastLearnedAt: null,
    })
    expect(learningState.resumableSessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: concurrent[0]?.session.id, wordId: firstWord.wordId }),
        expect.objectContaining({ id: second.session.id, wordId: secondWord.wordId }),
      ]),
    )
    expect(learningState.resumableSessions).toHaveLength(2)
    expect(JSON.stringify(learningState.resumableSessions)).not.toContain('contentSnapshot')
  })

  it('freezes release identity, snapshot, and question order against business updates', async () => {
    const firstWord = fixture.words[0]
    if (!firstWord) throw new Error('Learning fixture word is missing')
    const result = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
      idempotencyKey: `resume-frozen-word`,
    })
    expect(result.session).toMatchObject({
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
      revisionId: firstWord.revisionId,
      questionCount: 2,
      questions: [
        { position: 1, state: 'pending' },
        { position: 2, state: 'pending' },
      ],
    })
    await expect(
      appSql`
        update learning_training_sessions
        set snapshot_hash = ${'c'.repeat(64)}
        where id = ${result.session.id}
      `,
    ).rejects.toMatchObject({ code: '55000' })
    const firstQuestion = result.session.questions[0]
    if (!firstQuestion) throw new Error('Training question is missing')
    await expect(
      appSql`
        update learning_session_questions
        set position = 3
        where session_id = ${result.session.id} and question_id = ${firstQuestion.questionId}
      `,
    ).rejects.toMatchObject({ code: '55000' })
  })

  it('atomically records skip, answers, review facts, completion, and seven-day activity', async () => {
    const firstWord = fixture.words[0]
    if (!firstWord) throw new Error('Learning fixture word is missing')
    const created = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
      idempotencyKey: `create-review-word`,
    })
    const [firstQuestion, secondQuestion] = created.session.questions
    if (!firstQuestion || !secondQuestion) throw new Error('Training questions are missing')
    const skipped = await service.appendTrainingEvent({
      accountId: fixture.accountId,
      sessionId: created.session.id,
      questionId: firstQuestion.questionId,
      type: 'skip',
      expectedSessionVersion: 1,
      idempotencyKey: `skip-${randomUUID()}`,
      clientEventId: randomUUID(),
    })
    expect(skipped).toMatchObject({ completed: false, session: { version: 2 } })
    expect(skipped.session.questions[0]).toMatchObject({ state: 'pending' })

    const repeatedSkip = await service.appendTrainingEvent({
      accountId: fixture.accountId,
      sessionId: created.session.id,
      questionId: firstQuestion.questionId,
      type: 'skip',
      expectedSessionVersion: 2,
      idempotencyKey: `skip-${randomUUID()}`,
      clientEventId: randomUUID(),
    })
    expect(repeatedSkip).toMatchObject({ idempotent: true, session: { version: 2 } })

    await expect(
      service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: created.session.id,
        questionId: secondQuestion.questionId,
        type: 'reveal',
        expectedSessionVersion: 1,
        idempotencyKey: `stale-${randomUUID()}`,
        clientEventId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'SESSION_VERSION_CONFLICT' })

    const incorrect = await service.appendTrainingEvent({
      accountId: fixture.accountId,
      sessionId: created.session.id,
      questionId: firstQuestion.questionId,
      type: 'answer',
      answer: { kind: 'trueFalse', value: false },
      expectedSessionVersion: 2,
      idempotencyKey: `answer-${randomUUID()}`,
      clientEventId: randomUUID(),
    })
    expect(incorrect.session.questions[0]).toMatchObject({
      state: 'answeredIncorrect',
      correct: false,
    })
    const completed = await service.appendTrainingEvent({
      accountId: fixture.accountId,
      sessionId: created.session.id,
      questionId: secondQuestion.questionId,
      type: 'reveal',
      expectedSessionVersion: 3,
      idempotencyKey: `reveal-${randomUUID()}`,
      clientEventId: randomUUID(),
    })
    expect(completed).toMatchObject({
      completed: true,
      session: { status: 'completed', version: 4 },
    })

    const review = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
      idempotencyKey: `create-review-session`,
    })
    expect(review.session).toMatchObject({ purpose: 'review', questionCount: 2 })
    let version = review.session.version
    for (const question of review.session.questions) {
      const source = contentSnapshot(
        firstWord.wordId,
        firstWord.revisionId,
        'word-1',
      ).questions.find((item) => item.position === question.position)
      if (source?.type !== 'true_false') throw new Error('Expected true/false question')
      const result = await service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: review.session.id,
        questionId: question.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: source.answer },
        expectedSessionVersion: version,
        idempotencyKey: `review-${randomUUID()}`,
        clientEventId: randomUUID(),
      })
      version = result.session.version
      if (question.questionId === firstQuestion.questionId) {
        expect(result.completed).toBe(false)
        expect(result.reward.badgesGranted).toEqual(['firstCorrectedMistake'])
      }
    }
    const state = await service.getWordLearningState({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
    })
    expect(state).toMatchObject({ completed: true, needsReviewCount: 0, nextPurpose: 'practice' })
    const activity = await service.getSevenDayNewWordStatistics({ accountId: fixture.accountId })
    expect(activity.days).toHaveLength(7)
    expect(activity.days.reduce((sum, day) => sum + day.newWordCount, 0)).toBe(1)
    expect(activity.totalNewWordCount).toBe(1)

    const bookmarkKey = `bookmark-${randomUUID()}`
    const bookmarkInput = {
      accountId: fixture.accountId,
      wordId: firstWord.wordId,
      contextWordbookId: fixture.wordbookId,
      idempotencyKey: bookmarkKey,
    }
    const bookmark = await service.setBookmark(bookmarkInput)
    expect(bookmark).toMatchObject({
      contextAvailable: true,
      contextWordbookId: fixture.wordbookId,
    })
    await expect(service.setBookmark(bookmarkInput)).resolves.toMatchObject({
      wordId: firstWord.wordId,
    })
    const secondWord = fixture.words[1]
    if (!secondWord) throw new Error('Second learning fixture word is missing')
    await expect(
      service.setBookmark({ ...bookmarkInput, wordId: secondWord.wordId }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' })
    const removeInput = {
      accountId: fixture.accountId,
      wordId: firstWord.wordId,
      idempotencyKey: `remove-${randomUUID()}`,
    }
    await expect(service.removeBookmark(removeInput)).resolves.toEqual({ removed: true })
    await expect(service.removeBookmark(removeInput)).resolves.toEqual({ removed: true })
    await learningFacts
      .createDrizzleLearningFactsRepository()
      .rebuildAccountProjections(fixture.accountId)
    const rebuilt = await service.getWordLearningState({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
    })
    expect(rebuilt).toMatchObject({ completed: true, needsReviewCount: 0 })
  })

  it('returns real Dates and valid Client API responses after learning events exist', async () => {
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    const progress = await service.getWordbookProgress({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
    })
    expect(progress.lastLearnedAt).toBeInstanceOf(Date)
    const summaries = await repository.readActivitySummaries([fixture.accountId])
    expect(summaries.get(fixture.accountId)?.lastLearnedAt).toBeInstanceOf(Date)

    const { createClientReleaseReader } = await import('@/modules/content/release/client-reader')
    const { handleListMyWordbooks } = await import('@/modules/client-api/content-handlers')
    const { handleGetLearningState } = await import('@/modules/client-api/learning-handlers')
    const runtime = {
      learningFacts: service,
      releaseReader: createClientReleaseReader('local'),
      learnerIdentity: {
        async authenticateAccessToken() {
          return { account: { id: fixture.accountId } } as never
        },
      },
      publicAssetOrigin: 'http://127.0.0.1:3100',
      questionXpPreviews: async () => new Map(),
      wordbookAccess: createWordbookEntitlementService({ trialWordCount: async () => 10 }),
    }
    const request = (path: string) =>
      new Request(`http://127.0.0.1:3100${path}`, {
        headers: { authorization: 'Bearer integration-test' },
      })
    const catalog = await handleListMyWordbooks(request('/api/v1/me/wordbooks'), runtime)
    expect(catalog.status).toBe(200)
    const body = await catalog.json()
    expect(
      body.items.find((item: { wordbookId: string }) => item.wordbookId === fixture.wordbookId)
        ?.learning.lastLearnedAt,
    ).toBe(progress.lastLearnedAt?.toISOString())

    const state = await handleGetLearningState(request('/api/v1/me/learning-state'), runtime)
    expect(state.status).toBe(200)
    const learningState = await state.json()
    expect(
      learningState.wordbooks.find(
        (item: { wordbookId: string }) => item.wordbookId === fixture.wordbookId,
      )?.progress.lastLearnedAt,
    ).toBe(progress.lastLearnedAt?.toISOString())
  })

  it('settles XP and first completion points once while rules change between events', async () => {
    const { readSessionXpPreviews } = await import('@/modules/learning-rewards/xp-preview')
    const secondWord = fixture.words[1]
    if (!secondWord) throw new Error('Learning fixture word is missing')
    const codes = [
      'repeatPracticeDailyLimit',
      'questionHandledFirst',
      'questionHandledRepeat',
      'correctAnswerBonus',
      'firstWordCompletion',
      'activeCorrectnessBonus',
    ]
    const previous = await migratorSql<
      Array<{
        eventCode: string
        amount: number
        thresholdPercent: number | null
        enabled: boolean
      }>
    >`select event_code as "eventCode", amount, threshold_percent as "thresholdPercent", enabled
      from learning_reward_rules where event_code in ${migratorSql(codes)}`
    const previousLevels = await migratorSql<
      Array<{ level: number; minimumXp: number }>
    >`select level, minimum_xp as "minimumXp" from learning_account_levels`
    try {
      await migratorSql`delete from learning_account_levels`
      await migratorSql`insert into learning_account_levels (level, minimum_xp) values (1, 0), (2, 2), (3, 20)`
      expect((await rewards.getRewards(fixture.accountId)).level).toEqual({
        level: 1,
        levelStartXp: 0,
        nextLevelXp: 2,
      })
      for (const [eventCode, amount, threshold] of [
        ['questionHandledFirst', 1, null],
        ['questionHandledRepeat', 2, null],
        ['repeatPracticeDailyLimit', 3, null],
        ['correctAnswerBonus', 1, null],
        ['firstWordCompletion', 1, null],
        ['activeCorrectnessBonus', 1, 80],
      ] as const) {
        await migratorSql`insert into learning_reward_rules (event_code, amount, threshold_percent, enabled)
          values (${eventCode}, ${amount}, ${threshold}, true)
          on conflict (event_code) do update set amount = excluded.amount,
          threshold_percent = excluded.threshold_percent, enabled = true`
      }
      await migratorSql`insert into learning_xp_rule_overrides (event_code, question_type, amount, enabled) values ('correctAnswerBonus', 'true-false.v1', 3, true)`
      await rewards.claimFreeBuddy(fixture.accountId, 'timi', randomUUID())
      const goal = await rewards.setDailyGoal(fixture.accountId, 4, `goal-${randomUUID()}`)
      expect(goal.daily.goalQuestionCount).toBe(4)
      const created = await service.createOrResumeTrainingSession({
        accountId: fixture.accountId,
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: secondWord.releaseItemId,
        idempotencyKey: `rewards-session-${randomUUID()}`,
      })
      const [firstQuestion, secondQuestion] = created.session.questions
      if (!firstQuestion || !secondQuestion) throw new Error('Training questions are missing')
      const ledgerBeforePreview = await rewards.listTransactions(fixture.accountId, 20, undefined)
      const firstPreview = (await readSessionXpPreviews(created.frozenSession)).get(
        firstQuestion.questionId,
      )
      expect(firstPreview).toEqual({ base: 1, correctBonus: 3, claimedToday: false })
      expect(await rewards.listTransactions(fixture.accountId, 20, undefined)).toEqual(
        ledgerBeforePreview,
      )
      const clientEventId = randomUUID()
      const first = await service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: created.session.id,
        questionId: firstQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: true },
        expectedSessionVersion: created.session.version,
        idempotencyKey: `reward-first-${randomUUID()}`,
        clientEventId,
      })
      expect(first.reward).toMatchObject({ eventXpGranted: 4, completionPointsGranted: 0 })
      expect(first.reward.eventXpGranted).toBe(
        (firstPreview?.base ?? 0) + (firstPreview?.correctBonus ?? 0),
      )
      expect(
        (await readSessionXpPreviews(first.frozenSession)).get(firstQuestion.questionId),
      ).toEqual({ base: 0, correctBonus: 0, claimedToday: true })
      expect(first.reward).toMatchObject({
        level: { level: 2, levelStartXp: 2, nextLevelXp: 20 },
        sessionLevelUp: { from: 1, to: 2 },
      })
      const unlocks =
        await appSql`select form_id, xp_total from learning_buddy_form_unlocks where account_id=${fixture.accountId}`
      expect(unlocks).toEqual([{ form_id: 'test-event-unlock', xp_total: 4 }])
      const replay = await service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: created.session.id,
        questionId: firstQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: true },
        expectedSessionVersion: created.session.version,
        idempotencyKey: `reward-replay-${randomUUID()}`,
        clientEventId,
      })
      expect(replay).toMatchObject({
        idempotent: true,
        reward: {
          eventXpGranted: 4,
          level: first.reward.level,
          sessionLevelUp: first.reward.sessionLevelUp,
        },
      })
      expect(
        await appSql`select form_id, xp_total from learning_buddy_form_unlocks where account_id=${fixture.accountId}`,
      ).toEqual(unlocks)
      await migratorSql`update learning_reward_rules set amount = 3 where event_code = 'questionHandledFirst'`
      expect(
        (await readSessionXpPreviews(first.frozenSession)).get(secondQuestion.questionId),
      ).toEqual({ base: 3, correctBonus: 3, claimedToday: false })
      const secondEventId = randomUUID()
      const second = await service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: created.session.id,
        questionId: secondQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: false },
        expectedSessionVersion: first.session.version,
        idempotencyKey: `reward-second-${secondEventId}`,
        clientEventId: secondEventId,
      })
      expect(second).toMatchObject({
        completed: true,
        reward: {
          eventXpGranted: 6,
          sessionXpGranted: 10,
          completionPointsGranted: 2,
          pointsBalance: 2,
          badgesGranted: ['firstDailyGoal', 'perfectWordGroup', 'firstWordbookCompletion'],
          daily: { goalReached: true },
        },
      })
      const summary = await rewards.getRewards(fixture.accountId)
      const medalReplay = await service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: created.session.id,
        questionId: secondQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: false },
        expectedSessionVersion: first.session.version,
        idempotencyKey: `reward-second-${secondEventId}`,
        clientEventId: secondEventId,
      })
      expect(medalReplay.idempotent).toBe(true)
      expect(medalReplay.reward.badgesGranted).toEqual(second.reward.badgesGranted)
      expect(medalReplay.reward.goalReachedByEvent).toBe(second.reward.goalReachedByEvent)
      expect(summary).toMatchObject({
        xpTotal: 10,
        level: { level: 2, levelStartXp: 2, nextLevelXp: 20 },
        pointsBalance: 2,
        practiceDays: { totalDays: 1 },
      })
      const ledger = await rewards.listTransactions(fixture.accountId, 20, undefined)
      expect(
        ledger.items.map((entry) => entry.amount).reduce((sum, amount) => sum + amount, 0),
      ).toBe(12)
      const granted = ledger.items[0]
      if (!granted) throw new Error('Reward ledger is empty')
      await expect(
        appSql`update learning_reward_transactions set amount = 99 where id = ${granted.transactionId}`,
      ).rejects.toMatchObject({ code: '55000' })
      let at = new Date('2030-01-02T04:00:00Z')
      const timedService = learningFacts.createLearningFactsService({
        repository: learningFacts.createDrizzleLearningFactsRepository(),
        releaseReader: releaseReader.createLearningReleaseReader('local'),
        learnerIdentity: learnerIdentity.createLearnerIdentityService({
          repository: learnerIdentity.createDrizzleLearnerAccountRepository(),
          subjectDigestKey: Buffer.alloc(32, 13).toString('base64'),
        }),
        now: () => at,
      })
      const repeat = await timedService.createOrResumeTrainingSession({
        accountId: fixture.accountId,
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: secondWord.releaseItemId,
        purpose: 'practice',
        idempotencyKey: randomUUID(),
      })
      const skipped = await timedService.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: repeat.session.id,
        questionId: firstQuestion.questionId,
        type: 'skip',
        expectedSessionVersion: repeat.session.version,
        idempotencyKey: randomUUID(),
        clientEventId: randomUUID(),
      })
      expect(skipped.reward.eventXpGranted).toBe(0)
      const repeatInput = {
        accountId: fixture.accountId,
        sessionId: repeat.session.id,
        questionId: firstQuestion.questionId,
        type: 'answer' as const,
        answer: { kind: 'trueFalse' as const, value: true },
        expectedSessionVersion: skipped.session.version,
        idempotencyKey: randomUUID(),
        clientEventId: randomUUID(),
      }
      expect(
        (await readSessionXpPreviews(skipped.frozenSession, at)).get(firstQuestion.questionId),
      ).toEqual({ base: 2, correctBonus: 0, claimedToday: false })
      const repeated = await timedService.appendTrainingEvent(repeatInput)
      expect(repeated.reward.eventXpGranted).toBe(2)
      expect(
        (await readSessionXpPreviews(repeated.frozenSession, at)).get(secondQuestion.questionId),
      ).toEqual({ base: 1, correctBonus: 0, claimedToday: false })
      const revealed = await timedService.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: repeat.session.id,
        questionId: secondQuestion.questionId,
        type: 'reveal',
        expectedSessionVersion: repeated.session.version,
        idempotencyKey: randomUUID(),
        clientEventId: randomUUID(),
      })
      expect(revealed.reward.eventXpGranted).toBe(1)
      expect(revealed.reward.daily.handledQuestionCount).toBe(2)
      expect(revealed.reward.sessionXpGranted).toBe(3)
      expect(revealed.reward.sessionLevelUp).toBeNull()
      const { db } = await import('@/db/client')
      const { readDailyRepeatXp } = await import('@/modules/learning-rewards/repeat-xp')
      expect(await readDailyRepeatXp(db, fixture.accountId, at)).toBe(3)
      const firstWord = fixture.words[0]
      if (!firstWord) throw new Error('First fixture word is missing')
      const cappedSession = await timedService.createOrResumeTrainingSession({
        accountId: fixture.accountId,
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: firstWord.releaseItemId,
        purpose: 'practice',
        idempotencyKey: randomUUID(),
      })
      const [cappedQuestion, nextDayQuestion] = cappedSession.session.questions
      if (!cappedQuestion || !nextDayQuestion) throw new Error('Repeat questions are missing')
      expect(
        (await readSessionXpPreviews(cappedSession.frozenSession, at)).get(
          cappedQuestion.questionId,
        ),
      ).toEqual({ base: 0, correctBonus: 0, claimedToday: false })
      const cappedResult = await timedService.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: cappedSession.session.id,
        questionId: cappedQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: true },
        expectedSessionVersion: cappedSession.session.version,
        idempotencyKey: randomUUID(),
        clientEventId: randomUUID(),
      })
      expect(cappedResult.reward).toMatchObject({
        eventXpGranted: 0,
        daily: { handledQuestionCount: 3 },
      })

      at = new Date('2030-01-03T04:00:00Z')
      const repeatedReplay = await timedService.appendTrainingEvent(repeatInput)
      expect(repeatedReplay).toMatchObject({ idempotent: true, reward: { eventXpGranted: 2 } })
      expect(await readDailyRepeatXp(db, fixture.accountId, at)).toBe(0)
      expect(
        (await readSessionXpPreviews(cappedResult.frozenSession, at)).get(
          nextDayQuestion.questionId,
        ),
      ).toEqual({ base: 2, correctBonus: 0, claimedToday: false })
      const nextDayResult = await timedService.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: cappedSession.session.id,
        questionId: nextDayQuestion.questionId,
        type: 'answer',
        answer: { kind: 'trueFalse', value: false },
        expectedSessionVersion: cappedResult.session.version,
        idempotencyKey: randomUUID(),
        clientEventId: randomUUID(),
      })
      expect(nextDayResult.reward.eventXpGranted).toBe(2)
    } finally {
      await migratorSql`delete from learning_account_levels`
      for (const row of previousLevels)
        await migratorSql`insert into learning_account_levels (level, minimum_xp) values (${row.level}, ${row.minimumXp})`
      await migratorSql`delete from learning_xp_rule_overrides where event_code = 'correctAnswerBonus' and question_type = 'true-false.v1'`
      await migratorSql`delete from learning_reward_rules where event_code in ${migratorSql(codes)}`
      for (const row of previous) {
        await migratorSql`insert into learning_reward_rules (event_code, amount, threshold_percent, enabled)
          values (${row.eventCode}, ${row.amount}, ${row.thresholdPercent}, ${row.enabled})`
      }
    }
  })

  it('supersedes a changed Revision without erasing completion', async () => {
    const firstWord = fixture.words[0]
    if (!firstWord) throw new Error('Learning fixture word is missing')
    const session = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
      idempotencyKey: `create-before-supersede`,
    })
    const databaseClient = await import('@/db/client')
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    await databaseClient.db.transaction((tx) =>
      repository.supersedeChangedRevisions(
        {
          wordbookId: fixture.wordbookId,
          revisionChanges: [
            { wordId: firstWord.wordId, from: firstWord.revisionId, to: randomUUID() },
          ],
          at: new Date(),
        },
        tx,
      ),
    )
    const [stored] = await appSql<Array<{ status: string }>>`
      select status::text from learning_training_sessions where id = ${session.session.id}
    `
    expect(stored?.status).toBe('superseded')
    const state = await service.getWordLearningState({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: firstWord.releaseItemId,
    })
    expect(state).toMatchObject({ completed: true, inProgressSession: null })
  })

  it('revokes training while retaining a safe read-only vocabulary projection', async () => {
    const secondWord = fixture.words[1]
    if (!secondWord) throw new Error('Learning fixture word is missing')
    await service.setCurrentWordbook({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      idempotencyKey: 'set-current-for-revocation',
    })
    const current = await service.createOrResumeTrainingSession({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
      releaseId: fixture.releaseId,
      releaseItemId: secondWord.releaseItemId,
      idempotencyKey: `resume-revocation-word`,
    })
    const firstQuestion = current.session.questions[0]
    if (!firstQuestion) throw new Error('Training question is missing')
    const acceptedBeforeRevocation = {
      accountId: fixture.accountId,
      sessionId: current.session.id,
      questionId: firstQuestion.questionId,
      type: 'skip',
      expectedSessionVersion: current.session.version,
      idempotencyKey: `history-${randomUUID()}`,
      clientEventId: randomUUID(),
    } as const
    await service.appendTrainingEvent(acceptedBeforeRevocation)
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    releaseService.registerReleaseRevocationParticipant(
      learningFacts.createLearningFactsReleaseRevocationParticipant(repository),
    )
    await releaseService.revokeActiveWordbookRelease(
      {
        releaseId: fixture.releaseId,
        reasonCategory: 'content_integrity',
        explanation: 'Integration test confirms revoked training content is no longer returned.',
        confirmedWordbookName: 'Learning Facts Integration',
      },
      { adminUserId: fixture.adminId, role: 'admin' },
    )
    await expect(
      service.appendTrainingEvent({
        accountId: fixture.accountId,
        sessionId: current.session.id,
        questionId: firstQuestion.questionId,
        type: 'reveal',
        expectedSessionVersion: current.session.version + 1,
        idempotencyKey: `revoked-${randomUUID()}`,
        clientEventId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })
    await expect(service.appendTrainingEvent(acceptedBeforeRevocation)).rejects.toMatchObject({
      code: 'RELEASE_REVOKED',
    })
    await expect(
      service.getTrainingSession({
        accountId: fixture.accountId,
        sessionId: current.session.id,
      }),
    ).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })
    const [completedSession] = await appSql<Array<{ id: string }>>`
      select id from learning_training_sessions
      where release_id = ${fixture.releaseId} and status = 'completed'
      limit 1
    `
    if (!completedSession) throw new Error('Completed training session is missing')
    await expect(
      service.getTrainingSession({
        accountId: fixture.accountId,
        sessionId: completedSession.id,
      }),
    ).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })
    const tombstone = await service.getRevokedWordbookTombstone({
      accountId: fixture.accountId,
      wordbookId: fixture.wordbookId,
    })
    expect(tombstone).toMatchObject({
      wordbookId: fixture.wordbookId,
      availability: 'revoked',
      progress: {
        totalWordCount: fixture.words.length,
      },
      words: fixture.words.map((word, index) => ({
        wordId: word.wordId,
        position: index + 1,
        lemma: `word-${index + 1}`,
        pronunciation: { general: '/test/', british: null, american: null },
        senses: [
          {
            senseId: expect.any(String),
            position: 1,
            partOfSpeech: 'noun',
            definitionZh: `word-${index + 1} 的测试义项`,
          },
        ],
      })),
      learnedWords: expect.arrayContaining([
        { wordId: secondWord.wordId, lemma: expect.any(String) },
      ]),
    })
    expect(JSON.stringify(tombstone)).not.toMatch(
      /question|solution|reading|option|context|prompt|answer|explanation|evidence|example/i,
    )
    const learningState = await service.getLearningState({ accountId: fixture.accountId })
    expect(learningState).toMatchObject({
      currentWordbook: {
        wordbookId: fixture.wordbookId,
        availability: 'revoked',
        hasLearningHistory: true,
      },
      resumableSessions: [],
      lastLearnedAt: expect.any(Date),
    })
    expect(learningState.wordbooks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          wordbookId: fixture.wordbookId,
          availability: 'revoked',
          words: expect.any(Array),
        }),
      ]),
    )
    await expect(
      service.createOrResumeTrainingSession({
        accountId: fixture.accountId,
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId: secondWord.releaseItemId,
        idempotencyKey: `create-after-revocation`,
      }),
    ).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })
  })

  it('keeps immutable events but removes personal projections during closure', async () => {
    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const { overviewRange } = await import('@/modules/operational-overview/range')
    const overview = createOverviewRepository(appSql)
    const range = overviewRange({ period: '30d' }, new Date(), 'Asia/Shanghai')
    const before = await overview.learning('local', range)
    expect(before.learners).toBeGreaterThan(0)
    const repository = learningFacts.createDrizzleLearningFactsRepository()
    await learningFacts.createLearningFactsClosureParticipant(repository).finalize({
      closureRequestId: randomUUID(),
      accountId: fixture.accountId,
    })
    await learningFacts.createLearningFactsClosureParticipant(repository).finalize({
      closureRequestId: randomUUID(),
      accountId: fixture.accountId,
    })
    const [events, sessions, projections, personalRewards] = await Promise.all([
      appSql<
        Array<{ accountId: string | null; anonymousSubjectId: string | null }>
      >`select account_id as "accountId", anonymous_subject_id as "anonymousSubjectId" from learning_events where session_id in (select id from learning_training_sessions where release_id = ${fixture.releaseId})`,
      appSql<
        Array<{ accountId: string | null; anonymousSubjectId: string | null }>
      >`select account_id as "accountId", anonymous_subject_id as "anonymousSubjectId" from learning_training_sessions where release_id = ${fixture.releaseId}`,
      appSql<
        Array<{ total: number }>
      >`select (select count(*) from learning_bookmarks where account_id = ${fixture.accountId})::int + (select count(*) from learning_needs_review where account_id = ${fixture.accountId})::int + (select count(*) from learning_word_completions where account_id = ${fixture.accountId})::int as total`,
      appSql<Array<{ total: number }>>`select
        (select count(*) from learning_companions where account_id = ${fixture.accountId})::int +
        (select count(*) from learning_point_redemptions where account_id = ${fixture.accountId})::int +
        (select count(*) from learning_reward_transactions where account_id = ${fixture.accountId})::int as total`,
    ])
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((item) => !item.accountId && item.anonymousSubjectId)).toBe(true)
    expect(sessions.every((item) => !item.accountId && item.anonymousSubjectId)).toBe(true)
    expect(projections[0]?.total).toBe(0)
    expect(personalRewards[0]?.total).toBe(0)
    expect(await overview.learning('local', range)).toEqual(before)
  })
})
