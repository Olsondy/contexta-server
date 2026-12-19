import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type {
  ReleaseContentSnapshot,
  ReleaseContentSnapshotV1,
} from '@/modules/content/release/contracts'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for Client Release Reader integration tests`)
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
  throw new Error('Client Release Reader integration tests require local PostgreSQL')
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
process.env.BETTER_AUTH_SECRET ??= 'client-release-reader-integration-secret-32'

const appSql = postgres(appUrl, { max: 3, prepare: false })
const migratorSql = postgres(migratorUrl, { max: 1, prepare: false })
const fixture = {
  adminId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  wordbookId: '',
  releaseId: '',
  items: [] as Array<{ wordId: string; revisionId: string; releaseItemId: string }>,
}

type ClientReaderModule = typeof import('@/modules/content/release/client-reader')
let clientReader: ClientReaderModule

function snapshot(
  wordId: string,
  revisionId: string,
  lemma: string,
  version: 1 | 2,
): ReleaseContentSnapshot {
  const content: ReleaseContentSnapshotV1 = {
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId, lemma },
    revision: { revisionId, contentHash: 'a'.repeat(64) },
    learningPriority: 'high',
    card: {
      pronunciation: { general: '/reader/', british: '/reader-uk/', american: '/reader-us/' },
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
  if (version === 1) return content
  return {
    ...content,
    schemaVersion: 'release-content-snapshot.v2',
    card: {
      ...content.card,
      pronunciation: {
        ...content.card.pronunciation,
        britishAudioAssetId: randomUUID(),
        americanAudioAssetId: randomUUID(),
      },
      reading: { ...content.card.reading, audioAssetId: randomUUID() },
    },
    questions: content.questions.map((question) => ({
      ...question,
      context: { ...question.context, audioAssetId: randomUUID() },
    })),
  }
}

beforeAll(async () => {
  clientReader = await import('@/modules/content/release/client-reader')
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Client Release Reader tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID()
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Client reader ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create Client Reader source')
  fixture.sourceId = source.id
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id, `综合词汇-${randomUUID()}`))
  const purpose = await ensureTestLearningPurpose(appSql)
  const [wordbook] = await appSql<Array<{ id: string }>>`
    insert into wordbooks (
      code, name, title_en, description, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id
    ) values (
      ${`client-reader-${suffix}`}, 'Client Reader 词本', 'Client Reader Wordbook', '综合场景词汇练习',
      ${purpose.id}, ${fixture.themeId}, 'arch-book', ${admin.id}
    ) returning id
  `
  if (!wordbook) throw new Error('Failed to create Client Reader wordbook')
  fixture.wordbookId = wordbook.id

  for (const [index, lemma] of ['reader-alpha', 'reader-beta'].entries()) {
    const [word] = await appSql<Array<{ id: string }>>`
      insert into words (lemma, normalized_lemma, created_by_admin_user_id)
      values (${`${lemma}-${suffix}`}, ${`${lemma}-${suffix}`}, ${admin.id})
      returning id
    `
    if (!word) throw new Error('Failed to create Client Reader word')
    const [revision] = await appSql<Array<{ id: string }>>`
      insert into word_revisions (
        word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number, status, content_hash, created_by_admin_user_id,
        approved_by_admin_user_id, approved_at
      ) values (
        ${word.id}, ${purpose.id}, ${fixture.themeId}, ${fixture.scopeId}, 'manual', 1, 'approved', ${'a'.repeat(64)}, ${admin.id}, ${admin.id}, now()
      )
      returning id
    `
    if (!revision) throw new Error('Failed to create Client Reader revision')
    await appSql`
      insert into wordbook_words (wordbook_id, word_id, position, created_by_admin_user_id)
      values (${wordbook.id}, ${word.id}, ${index + 1}, ${admin.id})
    `
    fixture.items.push({ wordId: word.id, revisionId: revision.id, releaseItemId: '' })
  }

  const [release] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes,
      activated_at, created_by_admin_user_id, activated_by_admin_user_id
    ) values (
      ${wordbook.id}, 'local', 1, 'active', 'Client Reader integration',
      now(), ${admin.id}, ${admin.id}
    ) returning id
  `
  if (!release) throw new Error('Failed to create Client Reader release')
  fixture.releaseId = release.id
  for (const [index, item] of fixture.items.entries()) {
    const content = snapshot(
      item.wordId,
      item.revisionId,
      `reader-word-${index + 1}`,
      (index + 1) as 1 | 2,
    )
    const [stored] = await appSql<Array<{ id: string }>>`
      insert into wordbook_release_items (
        release_id, word_id, word_revision_id, position, snapshot_schema_version,
        snapshot_hash, content_snapshot, frozen_at
      ) values (
        ${release.id}, ${item.wordId}, ${item.revisionId}, ${index + 1},
        ${content.schemaVersion}, ${stableGenerationHash(content)},
        ${appSql.json(content)}, now()
      ) returning id
    `
    if (!stored) throw new Error('Failed to create Client Reader release item')
    item.releaseItemId = stored.id
  }
})

afterAll(async () => {
  if (fixture.releaseId) {
    await migratorSql`delete from release_revocations where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_release_items where release_id = ${fixture.releaseId}`
    await migratorSql`delete from wordbook_releases where id = ${fixture.releaseId}`
  }
  if (fixture.wordbookId) {
    await migratorSql`delete from wordbook_words where wordbook_id = ${fixture.wordbookId}`
    await migratorSql`delete from wordbooks where id = ${fixture.wordbookId}`
  }
  for (const item of fixture.items) {
    await migratorSql`delete from word_revisions where id = ${item.revisionId}`
    await migratorSql`delete from words where id = ${item.wordId}`
  }
  if (fixture.sourceId) {
    // Owned theme history is removed by the isolated schema teardown.
  }
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('Client Release Reader PostgreSQL query seams', () => {
  it('lists and paginates one immutable active release, then blocks it after revocation', async () => {
    const reader = clientReader.createClientReleaseReader('local')
    const catalog = await reader.listAvailableWordbooks()
    expect(catalog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          wordbookId: fixture.wordbookId,
          themeName: expect.stringMatching(/^综合词汇-/),
          description: '综合场景词汇练习',
          releaseId: fixture.releaseId,
          availability: 'available',
          totalWordCount: 2,
        }),
      ]),
    )
    await expect(reader.getWordbook(fixture.wordbookId)).resolves.toMatchObject({
      availability: 'available',
      description: '综合场景词汇练习',
      releaseId: fixture.releaseId,
    })

    const first = await reader.listActiveReleaseItems({ wordbookId: fixture.wordbookId, limit: 1 })
    expect(first).toMatchObject({
      status: 'available',
      releaseId: fixture.releaseId,
      totalWordCount: 2,
      items: [{ position: 1, snapshot: { word: { lemma: 'reader-word-1' } } }],
      nextCursor: { releaseId: fixture.releaseId, position: 1 },
    })
    if (first.status !== 'available' || !first.nextCursor) {
      throw new Error('Expected the first Client Reader page')
    }
    const second = await reader.listActiveReleaseItems({
      wordbookId: fixture.wordbookId,
      cursor: first.nextCursor,
      limit: 1,
    })
    expect(second).toMatchObject({
      status: 'available',
      items: [
        {
          position: 2,
          snapshotSchemaVersion: 'release-content-snapshot.v2',
          snapshot: {
            word: { lemma: 'reader-word-2' },
            card: { reading: { audioAssetId: expect.any(String) } },
          },
        },
      ],
      nextCursor: null,
    })
    expect(first.items[0]?.snapshotSchemaVersion).toBe('release-content-snapshot.v1')
    await expect(
      reader.listActiveReleaseItems({
        wordbookId: fixture.wordbookId,
        cursor: { releaseId: randomUUID(), position: 1 },
      }),
    ).resolves.toEqual({ status: 'releaseChanged', currentReleaseId: fixture.releaseId })

    const firstItem = fixture.items[0]
    if (!firstItem) throw new Error('Client Reader release item is missing')
    await expect(reader.getReleaseItem(firstItem.releaseItemId)).resolves.toMatchObject({
      status: 'available',
      item: {
        releaseItemId: firstItem.releaseItemId,
        snapshot: { word: { lemma: 'reader-word-1' } },
      },
    })

    await migratorSql.begin(async (tx) => {
      await tx`
        insert into release_revocations (
          release_id, reason_category, explanation, confirmed_wordbook_name,
          revoked_by_admin_user_id, revoked_at
        ) values (
          ${fixture.releaseId}, 'content_integrity', 'Client Reader integration revocation.',
          'Client Reader 词本', ${fixture.adminId}, now()
        )
      `
      await tx`
        update wordbook_releases set status = 'inactive', deactivated_at = now(), updated_at = now()
        where id = ${fixture.releaseId}
      `
    })

    expect((await reader.listAvailableWordbooks()).map((item) => item.wordbookId)).not.toContain(
      fixture.wordbookId,
    )
    await expect(reader.getWordbook(fixture.wordbookId)).resolves.toMatchObject({
      availability: 'revoked',
      description: '综合场景词汇练习',
      releaseId: fixture.releaseId,
      totalWordCount: 2,
    })
    await expect(
      reader.listActiveReleaseItems({ wordbookId: fixture.wordbookId }),
    ).resolves.toEqual({ status: 'revoked' })
    await expect(reader.getReleaseItem(firstItem.releaseItemId)).resolves.toEqual({
      status: 'revoked',
    })
  })
})
