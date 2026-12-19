import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ClientReleaseReader } from '@/modules/content/release/client-reader'
import type { ReleaseSnapshotQuestion } from '@/modules/content/release/contracts'
import type { ShareChallengeEnvironment } from '@/modules/share-challenges/repository'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

process.env.BETTER_AUTH_SECRET ??= 'share-challenge-integration-secret-at-least-32-characters'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 4, prepare: false })

type Handlers = typeof import('@/modules/client-api/share-challenge-handlers')
type Challenges = typeof import('@/modules/share-challenges')
type Learner = typeof import('@/modules/learner-identity')
type ShareImages = typeof import('@/modules/share-challenges/share-image')
type Storage = typeof import('@/modules/object-storage')
let handlers: Handlers
let challenges: Challenges
let learner: Learner
let shareImages: ShareImages
let storage: Storage
/** Share images rendered so far; each question is drawn once and then reused. */
const rendered: string[] = []

const fixture = {
  wordbookId: '',
  wordId: '',
  releaseId: '',
  releaseItemId: '',
  revisionId: '',
  sharer: { accountId: '', sessionId: '' },
  friendAccountId: '',
  answeredQuestionId: randomUUID(),
  pendingQuestionId: randomUUID(),
}
/** Whether the fake reader reports the challenge's Release as the Wordbook's Active Release. */
let releaseActive = true

function frozenQuestion(questionId: string): ReleaseSnapshotQuestion {
  return {
    questionId,
    position: 1,
    type: 'true_false',
    prompt: { en: 'Access changed study habits.', zh: '这种访问方式改变了学习习惯。' },
    answer: true,
    context: {
      text: {
        en: 'Ubiquitous access changed how students study.',
        zh: '随处可用的访问方式改变了学生的学习。',
      },
      targetText: 'Ubiquitous',
      audioAssetId: null,
    },
    explanationZh: '原文直接说明了这一点。',
    evidence: { quote: 'changed how students study', explanationZh: '与陈述一致。' },
  } as unknown as ReleaseSnapshotQuestion
}

const releaseReader: Pick<ClientReleaseReader, 'getReleaseItem'> = {
  async getReleaseItem(releaseItemId) {
    if (!releaseActive) return { status: 'releaseChanged', currentReleaseId: randomUUID() }
    return {
      status: 'available',
      item: {
        wordbookId: fixture.wordbookId,
        releaseId: fixture.releaseId,
        releaseItemId,
        wordId: fixture.wordId,
        position: 1,
        accessTier: 'paid',
        snapshotSchemaVersion: 'release-content-snapshot.v2',
        snapshotHash: 'c'.repeat(64),
        snapshot: {
          schemaVersion: 'release-content-snapshot.v2',
          word: { wordId: fixture.wordId, lemma: 'tide' },
          card: {
            pronunciation: {
              general: '/taɪd/',
              british: null,
              american: '/taɪd/',
              britishAudioAssetId: null,
              americanAudioAssetId: fixture.wordId,
            },
          },
          questions: [
            frozenQuestion(fixture.answeredQuestionId),
            frozenQuestion(fixture.pendingQuestionId),
          ],
        },
      } as never,
    }
  },
}

function runtime(accountId: string) {
  return {
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account: { id: accountId } } as never
      },
    },
    shareChallenges: challenges.createShareChallengeService({
      repository: challenges.createDrizzleShareChallengeRepository(),
      learnerIdentity: { requireCapability: async () => ({}) as never },
      releaseReader,
      environment: 'local',
      shareImage: shareImages.createShareImagePublisher({
        storage: async () => new storage.FakeObjectStorageProvider(),
        render: async (content) => {
          rendered.push(content.targetText)
          return new TextEncoder().encode('png')
        },
      }),
    }),
  }
}

function request(path: string, method: string, body?: unknown, key: string | null = null) {
  return new Request(`http://127.0.0.1:3100/api/v1${path}`, {
    method,
    headers: {
      authorization: 'Bearer integration-test',
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function issue(accountId: string, sessionId: string, questionId: string) {
  const response = await handlers.handleIssueShareChallenge(
    request(
      `/training-sessions/${sessionId}/questions/${questionId}/share-challenge`,
      'POST',
      undefined,
      randomUUID(),
    ),
    { sessionId, questionId },
    runtime(accountId),
  )
  return { status: response.status, body: await response.json() }
}

async function read(accountId: string, token: string) {
  const response = await handlers.handleGetShareChallenge(
    request(`/share-challenges/${token}`, 'GET'),
    { token },
    runtime(accountId),
  )
  return { status: response.status, body: await response.json() }
}

async function answer(accountId: string, token: string, value: boolean, key = randomUUID()) {
  const response = await handlers.handleAnswerShareChallenge(
    request(
      `/share-challenges/${token}/answers`,
      'POST',
      { answer: { kind: 'trueFalse', value } },
      key,
    ),
    { token },
    runtime(accountId),
  )
  return { status: response.status, body: await response.json() }
}

async function counters(token: string) {
  const [row] = await sql<Array<{ opens: number; answers: number; correct: number }>>`
    select open_count as opens, answer_count as answers, correct_count as correct
    from share_challenges where token = ${token}`
  return row
}

async function createAccount() {
  const [account] = await sql<Array<{ id: string }>>`
    insert into learner_accounts default values returning id`
  if (!account) throw new Error('Failed to create learner account')
  return account.id
}

type AccuracyRelease = {
  revisionId: string
  wordbookId: string
  releaseId: string
  releaseItemId: string
  questionId: string
  environment: ShareChallengeEnvironment
}

let accuracyVersion = 1
let accuracyRevision = 1

async function accuracyService(environment: ShareChallengeEnvironment) {
  const { createClientReleaseReader } = await import('@/modules/content/release/client-reader')
  return challenges.createShareChallengeService({
    repository: challenges.createDrizzleShareChallengeRepository(),
    learnerIdentity: { requireCapability: async () => ({}) as never },
    releaseReader: createClientReleaseReader(environment),
    environment,
  })
}

/** Freeze real projections so the tests exercise the production Revision → questionId mapping. */
async function createAccuracyRelease(
  input: Partial<Pick<AccuracyRelease, 'revisionId' | 'wordbookId' | 'environment'>> = {},
): Promise<AccuracyRelease> {
  let revisionId = input.revisionId
  if (!revisionId) {
    const [revision] = await sql<Array<{ id: string }>>`
      insert into word_revisions (
        word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
        status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at
      ) select word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method,
        ${++accuracyRevision}, status, content_hash, created_by_admin_user_id,
        approved_by_admin_user_id, approved_at
      from word_revisions where id = ${fixture.revisionId} returning id`
    if (!revision) throw new Error('Failed to create accuracy revision')
    revisionId = revision.id
    await sql`insert into word_revision_generated_contents
      (word_revision_id, pronunciation_text, related_words, originality_statement)
      values (${revisionId}, ${sql.json({ ipa: '/taɪd/', uk: '/taɪd/', us: '/taɪd/' })},
        '[]'::jsonb, 'Integration test original')`
    await sql`insert into word_revision_contexts (
      word_revision_id, context_key, kind, position, title, title_zh, paragraphs,
      translation_zh, word_count, target_occurrences, originality_statement
    ) values (${revisionId}, 'reading', 'anchor_reading', 1, 'The tide', '潮汐',
      ${sql.json(['The tide changed.'])}, '潮汐变化了。', 3,
      ${sql.json([{ paragraph: 1, text: 'tide' }])}, 'Integration test original')`
    const [context] = await sql<Array<{ id: string }>>`
      insert into word_revision_contexts (
        word_revision_id, context_key, kind, position, text, translation_zh, target_text
      ) values (${revisionId}, 'question', 'question', 2, 'The tide changed.',
        '潮汐变化了。', 'tide') returning id`
    if (!context) throw new Error('Failed to create accuracy context')
    await sql`insert into question_revisions (
      word_revision_id, revision_number, question_key, position, type, focus, context_id,
      prompt, prompt_zh, explanation, answer_boolean, explanation_answer_boolean,
      evidence_quote, evidence_explanation_zh, created_by_admin_user_id
    ) select ${revisionId}, 1, 'accuracy-question', 1, 'true_false', 'reading_comprehension',
      ${context.id}, 'The tide changed.', '潮汐变化了。', '与原文一致。', true, true,
      'The tide changed.', '原文直接说明。', created_by_admin_user_id
      from word_revisions where id = ${revisionId}`
  }
  const { buildReleaseContentSnapshot } = await import('@/modules/content/release/snapshot-builder')
  const { snapshot, snapshotHash } = await buildReleaseContentSnapshot(revisionId)
  const question = snapshot.questions[0]
  if (!question) throw new Error('Accuracy snapshot requires a question')
  let wordbookId = input.wordbookId
  if (!wordbookId) {
    const [wordbook] = await sql<Array<{ id: string }>>`
      insert into wordbooks (
        code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id
      ) select ${`accuracy-${randomUUID()}`}, name, title_en, purpose_id, theme_id,
        cover_preset_key, created_by_admin_user_id from wordbooks where id = ${fixture.wordbookId}
      returning id`
    if (!wordbook) throw new Error('Failed to create accuracy wordbook')
    wordbookId = wordbook.id
  }
  const environment = input.environment ?? 'local'
  await sql`update wordbook_releases set status = 'inactive'
    where wordbook_id = ${wordbookId} and environment = ${environment} and status = 'active'`
  const [release] = await sql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, activated_at, created_by_admin_user_id
    ) select ${wordbookId}, ${environment}, ${++accuracyVersion}, 'active', now(),
      created_by_admin_user_id from word_revisions where id = ${revisionId} returning id`
  if (!release) throw new Error('Failed to create accuracy release')
  const [item] = await sql<Array<{ id: string }>>`
    insert into wordbook_release_items (
      release_id, word_id, word_revision_id, position, snapshot_schema_version, snapshot_hash,
      content_snapshot, frozen_at
    ) values (${release.id}, ${fixture.wordId}, ${revisionId}, 1, ${snapshot.schemaVersion},
      ${snapshotHash}, ${sql.json(snapshot)}, now()) returning id`
  if (!item) throw new Error('Failed to create accuracy release item')
  return {
    revisionId,
    wordbookId,
    releaseId: release.id,
    releaseItemId: item.id,
    questionId: question.questionId,
    environment,
  }
}

async function issueAccuracyToken(release: AccuracyRelease, sharerAccountId?: string) {
  const sharer = sharerAccountId ?? (await createAccount())
  const [session] = await sql<Array<{ id: string }>>`
    insert into learning_training_sessions (
      account_id, environment, wordbook_id, word_id, release_id, release_item_id, word_revision_id,
      snapshot_schema_version, snapshot_hash, content_snapshot, question_count
    ) select ${sharer}, ${release.environment}, ${release.wordbookId}, word_id, release_id,
      id, word_revision_id, snapshot_schema_version, snapshot_hash, content_snapshot, 1
      from wordbook_release_items where id = ${release.releaseItemId} returning id`
  if (!session) throw new Error('Failed to create accuracy session')
  await sql`insert into learning_session_questions (session_id, question_id, position)
    values (${session.id}, ${release.questionId}, 1)`
  const service = await accuracyService(release.environment)
  const issued = await service.issue({
    accountId: sharer,
    sessionId: session.id,
    questionId: release.questionId,
    idempotencyKey: randomUUID(),
  })
  return issued.token
}

async function seedAccuracy(token: string, answers: number, correct: number) {
  await sql`update share_challenges set answer_count = ${answers}, correct_count = ${correct}
    where token = ${token}`
}

async function answerAccuracy(
  token: string,
  value: boolean,
  key = randomUUID(),
  environment: ShareChallengeEnvironment = 'local',
) {
  const service = await accuracyService(environment)
  return service.answer({
    accountId: fixture.friendAccountId,
    token,
    answer: { value },
    idempotencyKey: key,
  })
}

beforeAll(async () => {
  ;[handlers, challenges, learner, shareImages, storage] = await Promise.all([
    import('@/modules/client-api/share-challenge-handlers'),
    import('@/modules/share-challenges'),
    import('@/modules/learner-identity'),
    import('@/modules/share-challenges/share-image'),
    import('@/modules/object-storage'),
  ])
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1`
  if (!admin) throw new Error('Share challenge tests require an administrator')
  const suffix = randomUUID()
  const [source] = await sql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Challenges ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id}) returning id`
  if (!source) throw new Error('Failed to create source')
  const { themeId, scopeId } = await createTestContentTheme(sql, admin.id)
  const purpose = await ensureTestLearningPurpose(sql)
  const [wordbook] = await sql<Array<{ id: string }>>`
    insert into wordbooks (code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id)
    values (${`challenges-${suffix}`}, 'Challenges', 'Challenges', ${purpose.id}, ${themeId}, 'arch-book', ${admin.id})
    returning id`
  const [word] = await sql<Array<{ id: string }>>`
    insert into words (lemma, normalized_lemma, created_by_admin_user_id)
    values (${`challenge-${suffix}`}, ${`challenge-${suffix}`}, ${admin.id}) returning id`
  if (!wordbook || !word) throw new Error('Failed to create wordbook or word')
  const [revision] = await sql<Array<{ id: string }>>`
    insert into word_revisions (
      word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
      status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at
    ) values (
      ${word.id}, ${purpose.id}, ${themeId}, ${scopeId}, 'manual', 1, 'approved', ${'b'.repeat(64)},
      ${admin.id}, ${admin.id}, now()
    ) returning id`
  const [release] = await sql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes, activated_at,
      created_by_admin_user_id, activated_by_admin_user_id
    ) values (${wordbook.id}, 'local', 1, 'active', 'Challenges', now(), ${admin.id}, ${admin.id})
    returning id`
  if (!revision || !release) throw new Error('Failed to create revision or release')
  const [item] = await sql<Array<{ id: string }>>`
    insert into wordbook_release_items (
      release_id, word_id, word_revision_id, position, snapshot_schema_version, snapshot_hash,
      content_snapshot, frozen_at
    ) values (
      ${release.id}, ${word.id}, ${revision.id}, 1, 'release-content-snapshot.v1',
      ${'c'.repeat(64)}, '{}'::jsonb, now()
    ) returning id`
  if (!item) throw new Error('Failed to create release item')
  Object.assign(fixture, {
    wordbookId: wordbook.id,
    wordId: word.id,
    releaseId: release.id,
    releaseItemId: item.id,
    revisionId: revision.id,
  })
  fixture.sharer.accountId = await createAccount()
  fixture.friendAccountId = await createAccount()
  const [session] = await sql<Array<{ id: string }>>`
    insert into learning_training_sessions (
      account_id, environment, wordbook_id, word_id, release_id, release_item_id, word_revision_id,
      snapshot_schema_version, snapshot_hash, content_snapshot, question_count
    ) values (
      ${fixture.sharer.accountId}, 'local', ${wordbook.id}, ${word.id}, ${release.id}, ${item.id},
      ${revision.id}, 'release-content-snapshot.v1', ${'c'.repeat(64)}, '{}'::jsonb, 2
    ) returning id`
  if (!session) throw new Error('Failed to create session')
  fixture.sharer.sessionId = session.id
  await sql`insert into learning_session_questions
      (session_id, question_id, position, state, selected_answer, correct, handled_at)
    values (${session.id}, ${fixture.answeredQuestionId}, 1, 'answered_incorrect',
      ${sql.json({ value: false })}, false, now())`
  await sql`insert into learning_session_questions (session_id, question_id, position)
    values (${session.id}, ${fixture.pendingQuestionId}, 2)`
})

afterAll(async () => {
  await sql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('single-question challenges (ADR 0103 §2)', () => {
  it('issues one token per question of the own session, answered or not, with one share image', async () => {
    const { sharer } = fixture
    const renderedBefore = rendered.length
    const first = await issue(sharer.accountId, sharer.sessionId, fixture.answeredQuestionId)
    expect(first.status).toBe(201)
    expect(first.body.challenge.token).toMatch(/^[A-Za-z0-9_-]{22}$/u)
    expect(decodeURIComponent(first.body.challenge.shareImageUrl)).toContain(
      shareImages.shareImageObjectKey(fixture.releaseItemId, fixture.answeredQuestionId),
    )
    const again = await issue(sharer.accountId, sharer.sessionId, fixture.answeredQuestionId)
    expect(again).toMatchObject({
      status: 200,
      body: { challenge: { token: first.body.challenge.token } },
    })
    expect(rendered.slice(renderedBefore)).toEqual(['Ubiquitous'])

    const pending = await issue(sharer.accountId, sharer.sessionId, fixture.pendingQuestionId)
    expect(pending.status).toBe(201)
    expect(pending.body.challenge.token).not.toBe(first.body.challenge.token)
    const foreign = await issue(
      fixture.friendAccountId,
      sharer.sessionId,
      fixture.answeredQuestionId,
    )
    expect(foreign).toMatchObject({ status: 404, body: { code: 'QUESTION_NOT_FOUND' } })

    const [stored] = await sql`
      select sharer_account_id, wordbook_id, release_id, release_item_id, question_id
      from share_challenges where token = ${first.body.challenge.token}`
    expect(stored).toEqual({
      sharer_account_id: sharer.accountId,
      wordbook_id: fixture.wordbookId,
      release_id: fixture.releaseId,
      release_item_id: fixture.releaseItemId,
      question_id: fixture.answeredQuestionId,
    })
  })

  it('serves the question without its solution, counts friends only and grades their answers', async () => {
    releaseActive = true
    const { sharer, friendAccountId } = fixture
    const { body } = await issue(sharer.accountId, sharer.sessionId, fixture.answeredQuestionId)
    const token: string = body.challenge.token
    const before = await counters(token)

    const opened = await read(friendAccountId, token)
    expect(opened.status).toBe(200)
    expect(opened.body.challenge).toMatchObject({
      status: 'available',
      wordbookId: fixture.wordbookId,
      releaseItemId: fixture.releaseItemId,
      word: 'tide',
      pronunciation: { uk: '/taɪd/', us: '/taɪd/', usAudioAssetId: fixture.wordId },
      sharedByMe: false,
      question: { questionId: fixture.answeredQuestionId, questionType: 'true-false.v1' },
    })
    expect(opened.body.challenge.question).not.toHaveProperty('solution')
    expect(opened.body.challenge).not.toHaveProperty('questionAccuracy')
    expect(body.challenge).not.toHaveProperty('questionAccuracy')
    const own = await read(sharer.accountId, token)
    expect(own.body.challenge).toMatchObject({ status: 'available', sharedByMe: true })

    const key = randomUUID()
    const correct = await answer(friendAccountId, token, true, key)
    expect(correct.status).toBe(200)
    expect(correct.body.result).toMatchObject({
      correct: true,
      questionAccuracy: null,
      wordbookId: fixture.wordbookId,
      question: { solution: { answer: { value: true } } },
    })
    const replay = await answer(friendAccountId, token, true, key)
    expect(replay.body.result.correct).toBe(true)
    const wrong = await answer(friendAccountId, token, false)
    expect(wrong.body.result.correct).toBe(false)
    const ownAnswer = await answer(sharer.accountId, token, true)
    expect(ownAnswer).toMatchObject({ status: 409, body: { code: 'OWN_SHARE_CHALLENGE' } })

    expect(await counters(token)).toEqual({
      opens: (before?.opens ?? 0) + 1,
      answers: (before?.answers ?? 0) + 2,
      correct: (before?.correct ?? 0) + 1,
    })
    const [facts] = await sql<Array<{ events: number; claims: number; rewards: number }>>`
      select
        (select count(*)::int from learning_events where account_id = ${friendAccountId}) as events,
        (select count(*)::int from learning_daily_question_claims where account_id = ${friendAccountId}) as claims,
        (select count(*)::int from learning_reward_transactions where account_id = ${friendAccountId}) as rewards`
    expect(facts).toEqual({ events: 0, claims: 0, rewards: 0 })
  })

  it('fails closed once the Release is no longer active', async () => {
    const { sharer, friendAccountId } = fixture
    const { body } = await issue(sharer.accountId, sharer.sessionId, fixture.answeredQuestionId)
    releaseActive = false
    try {
      const opened = await read(friendAccountId, body.challenge.token)
      expect(opened.body.challenge).toEqual({
        status: 'unavailable',
        wordbookId: fixture.wordbookId,
      })
      const answered = await answer(friendAccountId, body.challenge.token, true)
      expect(answered).toMatchObject({
        status: 409,
        body: {
          code: 'SHARE_CHALLENGE_UNAVAILABLE',
          details: { wordbookId: fixture.wordbookId },
        },
      })
    } finally {
      releaseActive = true
    }
    const missing = await read(friendAccountId, 'AAAAAAAAAAAAAAAAAAAAAA')
    expect(missing).toMatchObject({ status: 404, body: { code: 'SHARE_CHALLENGE_NOT_FOUND' } })
  })

  it('attributes a new account to the challenge and unlinks the sharer on closure', async () => {
    const { sharer } = fixture
    const { body } = await issue(sharer.accountId, sharer.sessionId, fixture.answeredQuestionId)
    const token: string = body.challenge.token
    const service = learner.createLearnerIdentityService({
      repository: learner.createDrizzleLearnerAccountRepository(),
      subjectDigestKey: Buffer.alloc(32, 7).toString('base64'),
    })
    const identity = {
      provider: 'wechat' as const,
      providerAppId: 'integration-wechat-app',
      providerSubject: `wechat-${randomUUID()}`,
    }
    const created = await service.resolveProviderAccount({
      ...identity,
      acquisition: { scene: 1007, channel: null, shareToken: token },
    })
    const unknown = await service.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'integration-wechat-app',
      providerSubject: `wechat-${randomUUID()}`,
      acquisition: { scene: 1008, channel: null, shareToken: 'AAAAAAAAAAAAAAAAAAAAAA' },
    })
    const [rows] = await sql<Array<{ attributed: string | null; dropped: string | null }>>`
      select
        (select acquisition_share_challenge_id from learner_accounts where id = ${created.account.id}) as attributed,
        (select acquisition_share_challenge_id from learner_accounts where id = ${unknown.account.id}) as dropped`
    const [challenge] = await sql<Array<{ id: string }>>`
      select id from share_challenges where token = ${token}`
    expect(rows).toEqual({ attributed: challenge?.id, dropped: null })

    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const { overviewRange } = await import('@/modules/operational-overview/range')
    const { sql: appSql } = await import('@/db/client')
    const today = new Date().toISOString().slice(0, 10)
    const overview = await createOverviewRepository(appSql).acquisition(
      overviewRange({ from: today, to: today }, new Date(), 'UTC'),
      today,
    )
    expect(overview.items).toContainEqual(
      expect.objectContaining({ scene: 1007, channel: null, challenge: true }),
    )
    expect(overview.challenges.shares).toBeGreaterThanOrEqual(1)
    expect(overview.challenges.newAccounts).toBeGreaterThanOrEqual(1)
    expect(overview.challenges.answers).toBeGreaterThanOrEqual(2)

    await challenges
      .createShareChallengeClosureParticipant(challenges.createDrizzleShareChallengeRepository())
      .finalize({ closureRequestId: randomUUID(), accountId: sharer.accountId })
    const [after] = await sql`
      select sharer_account_id from share_challenges where token = ${token}`
    expect(after).toEqual({ sharer_account_id: null })
    expect((await read(fixture.friendAccountId, token)).body.challenge.status).toBe('available')
  })
})

describe('question accuracy after answering (ADR 0103, 2026-12-13)', () => {
  it('hides accuracy at 19 answers, includes the 20th, and freezes both null and numeric replays', async () => {
    const release = await createAccuracyRelease()
    const token = await issueAccuracyToken(release)
    for (let index = 0; index < 18; index++) {
      const result = await answerAccuracy(token, index % 2 === 0)
      expect(result.questionAccuracy).toBeNull()
    }
    const belowKey = randomUUID()
    const below = await answerAccuracy(token, false, belowKey)
    expect(below).toMatchObject({ correct: false, questionAccuracy: null })
    expect(await counters(token)).toMatchObject({ answers: 19, correct: 9 })
    const thresholdKey = randomUUID()
    const threshold = await answerAccuracy(token, true, thresholdKey)
    expect(threshold).toMatchObject({ correct: true, questionAccuracy: 50 })
    expect(await counters(token)).toMatchObject({ answers: 20, correct: 10 })
    expect(await answerAccuracy(token, true)).toMatchObject({ questionAccuracy: 52 })
    const beforeReplay = await counters(token)
    expect(await answerAccuracy(token, false, belowKey)).toEqual(below)
    expect(await answerAccuracy(token, true, thresholdKey)).toEqual(threshold)
    expect(await counters(token)).toEqual(beforeReplay)
  })

  it('merges tokens and successive Releases of the same frozen Revision', async () => {
    const previous = await createAccuracyRelease()
    const first = await issueAccuracyToken(previous)
    const second = await issueAccuracyToken(previous, await createAccount())
    expect(first).not.toBe(second)
    await seedAccuracy(first, 12, 3)
    await seedAccuracy(second, 7, 4)
    const current = await createAccuracyRelease(previous)
    expect(current.releaseId).not.toBe(previous.releaseId)
    expect(current.releaseItemId).not.toBe(previous.releaseItemId)
    expect(current.questionId).toBe(previous.questionId)
    const token = await issueAccuracyToken(current)
    expect(await answerAccuracy(token, true)).toMatchObject({ questionAccuracy: 40 })
    expect(await counters(token)).toMatchObject({ answers: 1, correct: 1 })
    expect(await counters(first)).toMatchObject({ answers: 12, correct: 3 })
    expect(await counters(second)).toMatchObject({ answers: 7, correct: 4 })
  })

  it('replays an answer saved before accuracy existed without recalculating or counting it again', async () => {
    const release = await createAccuracyRelease()
    const token = await issueAccuracyToken(release)
    const key = randomUUID()
    await answerAccuracy(token, true, key)
    await sql`update learning_idempotency_records set response = response - 'questionAccuracy'
      where account_id = ${fixture.friendAccountId} and command = 'answerShareChallenge'
        and idempotency_key = ${key}`
    await seedAccuracy(token, 20, 20)
    const beforeReplay = await counters(token)
    expect(await answerAccuracy(token, true, key)).toMatchObject({
      correct: true,
      questionAccuracy: null,
    })
    expect(await counters(token)).toEqual(beforeReplay)
  })

  it('isolates environments and gives a revised question a fresh total', async () => {
    const original = await createAccuracyRelease()
    const oldToken = await issueAccuracyToken(original)
    await seedAccuracy(oldToken, 100, 100)
    const revised = await createAccuracyRelease({ wordbookId: original.wordbookId })
    expect(revised.questionId).not.toBe(original.questionId)
    const local = await issueAccuracyToken(revised)
    await seedAccuracy(local, 18, 0)
    const staging = await createAccuracyRelease({ ...revised, environment: 'staging' })
    expect(staging.questionId).toBe(revised.questionId)
    const otherEnvironment = await issueAccuracyToken(staging)
    await seedAccuracy(otherEnvironment, 100, 100)
    expect(await answerAccuracy(local, false)).toMatchObject({ questionAccuracy: null })
    expect(await answerAccuracy(local, true)).toMatchObject({ questionAccuracy: 5 })
    expect(await counters(local)).toMatchObject({ answers: 20, correct: 1 })
    expect(await counters(oldToken)).toMatchObject({ answers: 100, correct: 100 })
    expect(await counters(otherEnvironment)).toMatchObject({ answers: 100, correct: 100 })
    expect(await answerAccuracy(otherEnvironment, false, randomUUID(), 'staging')).toMatchObject({
      questionAccuracy: 99,
    })
  })

  it.each([
    { correct: 7, answers: 21, value: false, expected: 33 },
    { correct: 14, answers: 21, value: true, expected: 67 },
    { correct: 1, answers: 40, value: true, expected: 3 },
    { correct: 57, answers: 200, value: true, expected: 29 },
    { correct: 0, answers: 20, value: false, expected: 0 },
    { correct: 20, answers: 20, value: true, expected: 100 },
  ])('rounds $correct/$answers to $expected%', async ({ correct, answers, value, expected }) => {
    const release = await createAccuracyRelease()
    const token = await issueAccuracyToken(release)
    await seedAccuracy(token, answers - 1, correct - (value ? 1 : 0))
    expect(await answerAccuracy(token, value)).toMatchObject({ questionAccuracy: expected })
    expect(await counters(token)).toMatchObject({ answers, correct })
  })
})
