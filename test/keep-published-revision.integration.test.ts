import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ReleaseContentSnapshotV1 } from '@/modules/content/release/contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for kept revision integration tests`)
  return value
}

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = requireEnvironment('CONTEXTA_DATABASE_HOST')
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
process.env.BETTER_AUTH_SECRET ??= 'kept-revision-integration-secret-32chars'

const appSql = postgres(appUrl, { max: 3, prepare: false })
const migratorSql = postgres(
  connectionUrl(
    requireEnvironment('CONTEXTA_MIGRATOR_ROLE'),
    requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD'),
  ),
  { max: 1, prepare: false },
)

const fixture = {
  adminId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  purposeId: '',
  wordbookId: '',
  activeReleaseId: '',
  words: [] as Array<{ wordId: string; revisionId: string }>,
  revisionIds: [] as string[],
}

function actor() {
  return { adminUserId: fixture.adminId, role: 'admin' as const, requestId: 'req_kept_revision' }
}

async function insertRevision(wordId: string, revisionNumber: number, status: string) {
  const [revision] = await appSql<Array<{ id: string }>>`
    insert into word_revisions (
      word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number,
      status, content_hash, created_by_admin_user_id, approved_by_admin_user_id, approved_at
    ) values (
      ${wordId}, ${fixture.purposeId}, ${fixture.themeId}, ${fixture.scopeId}, 'manual',
      ${revisionNumber}, ${status}, ${'b'.repeat(64)}, ${fixture.adminId},
      ${status === 'approved' ? fixture.adminId : null}, ${status === 'approved' ? new Date() : null}
    ) returning id
  `
  if (!revision) throw new Error('Failed to create a revision')
  fixture.revisionIds.push(revision.id)
  return revision.id
}

function snapshot(wordId: string, revisionId: string, lemma: string): ReleaseContentSnapshotV1 {
  return {
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId, lemma },
    revision: { revisionId, contentHash: 'b'.repeat(64) },
    learningPriority: 'high',
    card: {
      pronunciation: { general: '/kept/', british: '/kept-uk/', american: '/kept-us/' },
      senses: [
        {
          senseId: randomUUID(),
          position: 1,
          partOfSpeech: 'noun',
          definitionZh: `${lemma} 释义`,
          definitionEn: null,
          usageNoteZh: null,
          examples: [],
        },
      ],
      reading: {
        title: { en: `${lemma} reading`, zh: `${lemma} 阅读` },
        paragraphs: [{ position: 1, textEn: `${lemma} appears.`, translationZh: '测试译文。' }],
        targetOccurrences: [{ paragraph: 1, text: lemma }],
      },
    },
    questions: [
      {
        questionId: randomUUID(),
        position: 1,
        focus: 'vocabulary_in_context',
        context: { text: { en: `${lemma} context.`, zh: '测试语境。' }, targetText: lemma },
        prompt: { en: 'Is this correct?', zh: '这个说法正确吗？' },
        explanationZh: '测试解析',
        evidence: { quote: lemma, explanationZh: '测试证据' },
        senseId: null,
        type: 'true_false',
        answer: true,
      },
    ],
  }
}

async function releaseItems(releaseId: string) {
  return appSql<Array<{ wordId: string; revisionId: string; hash: string }>>`
    select word_id as "wordId", word_revision_id as "revisionId", snapshot_hash as hash
    from wordbook_release_items where release_id = ${releaseId} order by position
  `
}

beforeAll(async () => {
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Kept revision tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID().slice(0, 8)
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Kept revision ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create the source')
  fixture.sourceId = source.id
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id))
  fixture.purposeId = (await ensureTestLearningPurpose(appSql, `保留线上版本 ${suffix}`)).id
  const [wordbook] = await appSql<Array<{ id: string }>>`
    insert into wordbooks (
      code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id
    ) values (
      ${`kept-revision-${suffix}`}, '保留线上版本词本', 'Kept Revision Wordbook',
      ${fixture.purposeId}, ${fixture.themeId}, 'arch-book', ${admin.id}
    ) returning id
  `
  if (!wordbook) throw new Error('Failed to create the wordbook')
  fixture.wordbookId = wordbook.id
  const [active] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes,
      activated_at, created_by_admin_user_id, activated_by_admin_user_id
    ) values (${wordbook.id}, 'local', 1, 'active', 'R1', now(), ${admin.id}, ${admin.id})
    returning id
  `
  if (!active) throw new Error('Failed to create R1')
  fixture.activeReleaseId = active.id
  for (let index = 1; index <= 3; index += 1) {
    const lemma = `kept${suffix}${index}`
    const [word] = await appSql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${lemma}, ${lemma}, ${admin.id})
      returning id
    `
    if (!word) throw new Error('Failed to create a word')
    await appSql`
      insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
      values (${wordbook.id}, ${word.id}, ${index}, ${admin.id})
    `
    const revisionId = await insertRevision(word.id, 1, 'approved')
    const content = snapshot(word.id, revisionId, lemma)
    await appSql`
      insert into wordbook_release_items (
        release_id, word_id, word_revision_id, position, snapshot_schema_version,
        snapshot_hash, content_snapshot, frozen_at
      ) values (
        ${active.id}, ${word.id}, ${revisionId}, ${index}, ${content.schemaVersion},
        ${stableGenerationHash(content)}, ${appSql.json(content)}, now()
      )
    `
    fixture.words.push({ wordId: word.id, revisionId })
  }
})

afterAll(async () => {
  if (fixture.wordbookId) {
    await migratorSql`
      delete from release_activation_commands where release_id in (
        select id from wordbook_releases where wordbook_id = ${fixture.wordbookId}
      )
    `
    await migratorSql`
      delete from wordbook_release_items where release_id in (
        select id from wordbook_releases where wordbook_id = ${fixture.wordbookId}
      )
    `
    await migratorSql`delete from wordbook_releases where wordbook_id = ${fixture.wordbookId}`
    await migratorSql`delete from wordbook_words where wordbook_id = ${fixture.wordbookId}`
    await migratorSql`delete from wordbooks where id = ${fixture.wordbookId}`
  }
  if (fixture.revisionIds.length) {
    await migratorSql`delete from word_revisions where id in ${migratorSql(fixture.revisionIds)}`
  }
  if (fixture.words.length) {
    await migratorSql`delete from words where id in ${migratorSql(fixture.words.map((word) => word.wordId))}`
  }
  if (fixture.purposeId) {
    await migratorSql`delete from learning_purposes where id = ${fixture.purposeId}`
  }
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('publishing keeps published content until its replacement is approved', () => {
  it('carries the frozen item into the next release and removes only words that left', async () => {
    const publishing = await import('@/modules/content/release/wordbook-publishing')
    const [regenerated, unchanged, leaving] = fixture.words
    if (!regenerated || !unchanged || !leaving) throw new Error('Expected fixture words')
    const before = await releaseItems(fixture.activeReleaseId)

    // A regenerated draft and a word that left the wordbook.
    await insertRevision(regenerated.wordId, 2, 'draft')
    await appSql`
      update wordbook_words set archived_at = now()
      where wordbook_id = ${fixture.wordbookId} and word_id = ${leaving.wordId}
    `
    const plan = await publishing.getWordbookPublishPlan(fixture.wordbookId, actor())
    const entry = (wordId: string) => plan.entries.find((item) => item.wordId === wordId)
    expect(entry(regenerated.wordId)).toMatchObject({
      change: 'keep',
      keepsPublished: true,
      blockers: ['not_approved'],
      publishedRevisionNumber: 1,
      latestRevisionNumber: 2,
    })
    expect(entry(leaving.wordId)).toMatchObject({ change: 'remove', inWordbook: false })
    expect(plan.counts).toMatchObject({ remove: 1, add: 0, update: 0 })
    expect(plan.publishWordIds).toEqual([regenerated.wordId, unchanged.wordId])

    const published = await publishing.publishWordbook(
      {
        wordbookId: fixture.wordbookId,
        expectedActiveReleaseId: fixture.activeReleaseId,
        expectedWordIds: plan.publishWordIds,
        confirmedRemovedWordIds: [leaving.wordId],
        idempotencyKey: `kept-revision-${randomUUID()}`,
      },
      actor(),
    )
    expect(published.idempotent).toBe(false)
    // The kept words learners read are exactly the published ones: same revision, same snapshot.
    expect(await releaseItems(published.releaseId)).toEqual(before.slice(0, 2))
    const [status] = await appSql<Array<{ previous: string; next: string }>>`
      select
        (select status::text from wordbook_releases where id = ${fixture.activeReleaseId}) as previous,
        (select status::text from wordbook_releases where id = ${published.releaseId}) as next
    `
    expect(status).toEqual({ previous: 'inactive', next: 'active' })

    const settled = await publishing.getWordbookPublishPlan(fixture.wordbookId, actor())
    expect(settled.hasChanges).toBe(false)
    expect(settled.counts.keptPublished).toBeGreaterThanOrEqual(1)
  })

  it('finds the queued versions that hold back published words', async () => {
    const { listReviewQueue } = await import('@/modules/content/service')
    const [regenerated, revisedTwice, left] = fixture.words
    if (!regenerated || !revisedTwice || !left) throw new Error('Expected fixture words')
    // The draft of the previous test, two versions of an online word, and one of a word that left.
    await insertRevision(revisedTwice.wordId, 2, 'draft')
    await insertRevision(revisedTwice.wordId, 3, 'draft')
    await insertRevision(left.wordId, 2, 'draft')
    await appSql`
      update word_revisions
      set status = 'in_review', submitted_at = now(), submitted_by_admin_user_id = ${fixture.adminId}
      where purpose_id = ${fixture.purposeId} and status = 'draft'
    `
    const queue = async (filters: Omit<Parameters<typeof listReviewQueue>[0], 'purposeId'>) =>
      (await listReviewQueue({ ...filters, purposeId: fixture.purposeId }, actor())).items.map(
        (item) => [item.wordId, item.revisionNumber],
      )
    // Versions submitted at the same instant are listed by word.
    expect(await queue({})).toHaveLength(4)
    expect(await queue({ version: 'latest' })).toEqual([
      [regenerated.wordId, 2],
      [revisedTwice.wordId, 3],
      [left.wordId, 2],
    ])
    expect(await queue({ version: 'replaces_published' })).toEqual([
      [regenerated.wordId, 2],
      [revisedTwice.wordId, 3],
    ])
    expect(await queue({ version: 'outdated' })).toEqual([[revisedTwice.wordId, 2]])

    const lemmas = await appSql<Array<{ lemma: string }>>`
      select lemma from words where id in ${appSql([regenerated.wordId, left.wordId])} order by lemma
    `
    const query = lemmas.map(({ lemma }) => lemma).join('，')
    expect(await queue({ query })).toEqual([
      [regenerated.wordId, 2],
      [left.wordId, 2],
    ])
    expect(await queue({ themeId: fixture.themeId })).toHaveLength(4)
    expect(await queue({ themeId: randomUUID() })).toEqual([])
    const page = await listReviewQueue({ purposeId: fixture.purposeId, pageSize: 50 }, actor())
    expect(page).toMatchObject({ total: 4, pageSize: 50 })
  })
})
