import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for release replacement integration tests`)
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
process.env.BETTER_AUTH_SECRET ??= 'release-replacement-integration-secret-32'

const appSql = postgres(appUrl, { max: 3, prepare: false })
const migratorSql = postgres(
  connectionUrl(
    requireEnvironment('CONTEXTA_MIGRATOR_ROLE'),
    requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD'),
  ),
  { max: 1, prepare: false },
)

type ReleaseService = typeof import('@/modules/content/release/service')
let releases: ReleaseService
const fixture = {
  adminId: '',
  sourceId: '',
  themeId: '',
  scopeId: '',
  purposeId: '',
  wordbookId: '',
  activeReleaseId: '',
  draftReleaseId: '',
  words: [] as Array<{ wordId: string; revisionId: string; lemma: string }>,
  extraRevisionIds: [] as string[],
}

function actor() {
  return { adminUserId: fixture.adminId, role: 'admin' as const, requestId: 'req_release_guard' }
}

function snapshot(wordId: string, revisionId: string, lemma: string) {
  return {
    schemaVersion: 'release-content-snapshot.v1' as const,
    word: { wordId, lemma },
    revision: { revisionId },
  }
}

async function insertRevision(wordId: string, revisionNumber: number, status: string) {
  const [revision] = await appSql<Array<{ id: string }>>`
    insert into word_revisions (
      word_id, purpose_id, theme_id, theme_scope_revision_id, creation_method, revision_number, status, content_hash, created_by_admin_user_id,
      approved_by_admin_user_id, approved_at
    ) values (
      ${wordId}, ${fixture.purposeId}, ${fixture.themeId}, ${fixture.scopeId}, 'manual', ${revisionNumber}, ${status}, ${'a'.repeat(64)},
      ${fixture.adminId},
      ${status === 'approved' ? fixture.adminId : null},
      ${status === 'approved' ? new Date() : null}
    ) returning id
  `
  if (!revision) throw new Error('Failed to create a revision')
  fixture.extraRevisionIds.push(revision.id)
  return revision.id
}

/** Replaces the open draft's members; activation guards run before content readiness. */
async function setDraftItems(items: Array<{ wordId: string; revisionId: string }>) {
  await migratorSql`delete from wordbook_release_items where release_id = ${fixture.draftReleaseId}`
  for (const [index, item] of items.entries()) {
    await appSql`
      insert into wordbook_release_items (release_id, word_id, word_revision_id, position)
      values (${fixture.draftReleaseId}, ${item.wordId}, ${item.revisionId}, ${index + 1})
    `
  }
}

function activate(confirmedRemovedWordIds?: string[], expectedActiveReleaseId?: string) {
  return releases.activateWordbookRelease(
    {
      releaseId: fixture.draftReleaseId,
      expectedActiveReleaseId: expectedActiveReleaseId ?? fixture.activeReleaseId,
      idempotencyKey: `release-guard-${randomUUID()}`,
      releaseNotes: '整本发布保护',
      ...(confirmedRemovedWordIds ? { confirmedRemovedWordIds } : {}),
    },
    actor(),
  )
}

async function activeSnapshotState() {
  const [release] = await appSql<Array<{ id: string }>>`
    select id from wordbook_releases
    where wordbook_id = ${fixture.wordbookId} and environment = 'local' and status = 'active'
  `
  const items = await appSql<Array<{ hash: string }>>`
    select snapshot_hash as hash from wordbook_release_items
    where release_id = ${fixture.activeReleaseId} order by position
  `
  return { activeId: release?.id ?? null, hashes: items.map((item) => item.hash) }
}

beforeAll(async () => {
  releases = await import('@/modules/content/release/service')
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Release replacement tests require an administrator')
  fixture.adminId = admin.id
  const suffix = randomUUID().slice(0, 8)
  const [source] = await appSql<Array<{ id: string }>>`
    insert into content_sources (name, kind, license_note, created_by_admin_user_id)
    values (${`Release guard ${suffix}`}, 'manual', '集成测试原创来源', ${admin.id})
    returning id
  `
  if (!source) throw new Error('Failed to create the source')
  fixture.sourceId = source.id
  Object.assign(fixture, await createTestContentTheme(appSql, admin.id))
  fixture.purposeId = (await ensureTestLearningPurpose(appSql, `整本发布 ${suffix}`)).id
  const [wordbook] = await appSql<Array<{ id: string }>>`
    insert into wordbooks (
      code, name, title_en, purpose_id, theme_id, cover_preset_key, created_by_admin_user_id
    ) values (
      ${`release-guard-${suffix}`}, '整本发布词本', 'Release Guard Wordbook',
      ${fixture.purposeId}, ${fixture.themeId}, 'arch-book', ${admin.id}
    ) returning id
  `
  if (!wordbook) throw new Error('Failed to create the wordbook')
  fixture.wordbookId = wordbook.id

  // 50 planned members; the first 40 are approved and form the public release R1.
  for (let index = 1; index <= 50; index += 1) {
    const lemma = `guard${suffix}${String(index).padStart(2, '0')}`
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
    const revisionId =
      index <= 40
        ? await insertRevision(word.id, 1, 'approved')
        : await insertRevision(word.id, 1, 'draft')
    fixture.words.push({ wordId: word.id, revisionId, lemma })
  }
  const [active] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (
      wordbook_id, environment, version, status, release_notes,
      activated_at, created_by_admin_user_id, activated_by_admin_user_id
    ) values (
      ${wordbook.id}, 'local', 1, 'active', 'R1', now(), ${admin.id}, ${admin.id}
    ) returning id
  `
  if (!active) throw new Error('Failed to create R1')
  fixture.activeReleaseId = active.id
  for (const [index, word] of fixture.words.slice(0, 40).entries()) {
    const content = snapshot(word.wordId, word.revisionId, word.lemma)
    await appSql`
      insert into wordbook_release_items (
        release_id, word_id, word_revision_id, position, snapshot_schema_version,
        snapshot_hash, content_snapshot, frozen_at
      ) values (
        ${active.id}, ${word.wordId}, ${word.revisionId}, ${index + 1}, ${content.schemaVersion},
        ${stableGenerationHash(content)}, ${appSql.json(content)}, now()
      )
    `
  }
  const [draft] = await appSql<Array<{ id: string }>>`
    insert into wordbook_releases (wordbook_id, environment, version, created_by_admin_user_id)
    values (${wordbook.id}, 'local', 2, ${admin.id})
    returning id
  `
  if (!draft) throw new Error('Failed to create R2')
  fixture.draftReleaseId = draft.id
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
  if (fixture.extraRevisionIds.length) {
    await migratorSql`delete from word_revisions where id in ${migratorSql(fixture.extraRevisionIds)}`
  }
  if (fixture.words.length) {
    await migratorSql`delete from words where id in ${migratorSql(fixture.words.map((word) => word.wordId))}`
  }
  if (fixture.sourceId)
    if (fixture.purposeId)
      // Owned theme history is removed by the isolated schema teardown.
      await migratorSql`delete from learning_purposes where id = ${fixture.purposeId}`
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

describe('whole-wordbook release replacement', () => {
  it('protects a 40-word public release across replacement, removal and shrinking', async () => {
    const before = await activeSnapshotState()
    const [first, second, third] = fixture.words
    if (!first || !second || !third) throw new Error('Expected fixture words')

    // ID lookup opens the wordbook, its words, revisions and releases (ADR 0053 §3).
    const { lookupAdminObject } = await import('@/modules/lookup/service')
    for (const [id, kind, href] of [
      [fixture.wordbookId, 'wordbook', `/dashboard/wordbooks/${fixture.wordbookId}`],
      [first.wordId, 'word', `/dashboard/words/${first.wordId}`],
      [
        first.revisionId,
        'revision',
        `/dashboard/words/${first.wordId}?revision=${first.revisionId}`,
      ],
      [
        fixture.activeReleaseId,
        'release',
        `/dashboard/releases?release=${fixture.activeReleaseId}`,
      ],
    ] as const) {
      await expect(lookupAdminObject(id, { role: 'editor' })).resolves.toEqual({
        status: 'found',
        matches: [expect.objectContaining({ kind, href })],
      })
    }

    // 50 planned / 40 approved / 40 public; the plan is not reported as published.
    const initial = await releases.getReleaseDraftBaseline(fixture.wordbookId, actor())
    expect(initial.counts).toEqual({ planned: 50, approved: 40, public: 40, candidate: 40 })
    expect(initial.candidateWordIds).toEqual(fixture.words.slice(0, 40).map((word) => word.wordId))

    // Replacing one word keeps all 40 and needs no removal confirmation.
    const replacement = await insertRevision(second.wordId, 2, 'approved')
    const replaced = fixture.words
      .slice(0, 40)
      .map((word) =>
        word.wordId === second.wordId ? { wordId: word.wordId, revisionId: replacement } : word,
      )
    await setDraftItems(replaced)
    const replacementReadiness = await releases.getReleaseReadiness(fixture.draftReleaseId, actor())
    expect(replacementReadiness).toMatchObject({ publicCount: 40 })
    expect(replacementReadiness.items).toHaveLength(40)
    expect(replacementReadiness.diff.removed).toEqual([])
    expect(replacementReadiness.diff.revisionChanged).toEqual([
      { wordId: second.wordId, from: second.revisionId, to: replacement },
    ])
    expect(replacementReadiness.revisionNumbers[replacement]).toBe(2)
    expect(replacementReadiness.labels[second.wordId]).toBe(second.lemma)
    // The removal guard passes; only content readiness of these SQL fixtures stops activation.
    await expect(activate()).rejects.toMatchObject({ code: 'INVALID_STATE' })

    // Removing one member as well: the baseline candidate becomes 39 and activation needs consent.
    await appSql`
      update wordbook_words set archived_at = now()
      where wordbook_id = ${fixture.wordbookId} and word_id = ${first.wordId}
    `
    const baseline = await releases.getReleaseDraftBaseline(fixture.wordbookId, actor())
    expect(baseline.counts).toEqual({ planned: 49, approved: 39, public: 40, candidate: 39 })
    expect(baseline.members[0]).toMatchObject({ wordId: first.wordId, status: 'remove' })
    expect(baseline.members[1]).toMatchObject({ wordId: second.wordId, status: 'replace' })
    await setDraftItems(replaced.slice(1))
    const removal = await releases.getReleaseReadiness(fixture.draftReleaseId, actor())
    expect(removal.items).toHaveLength(39)
    expect(removal.diff.removed).toEqual([first.wordId])
    await expect(activate()).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: { removedWordIds: [first.wordId] },
    })
    await expect(activate([third.wordId])).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(activate([first.wordId])).rejects.toMatchObject({ code: 'INVALID_STATE' })

    // Accidentally keeping only the revised word: 39 members would leave and must be confirmed.
    await setDraftItems([{ wordId: second.wordId, revisionId: replacement }])
    const shrunk = await releases.getReleaseReadiness(fixture.draftReleaseId, actor())
    expect(shrunk.publicCount).toBe(40)
    expect(shrunk.diff.removed).toHaveLength(39)
    await expect(activate()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(activate(shrunk.diff.removed.slice(1))).rejects.toMatchObject({
      code: 'CONFLICT',
    })

    // A stale expected Active Release is rejected before anything else.
    await expect(activate(shrunk.diff.removed, randomUUID())).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '当前 Active Release 已变化，请刷新后重试',
    })

    // None of the rejected commands touched the public release or its frozen snapshots.
    expect(await activeSnapshotState()).toEqual(before)
    const commands = await appSql`
      select id from release_activation_commands where release_id = ${fixture.draftReleaseId}
    `
    expect(commands).toHaveLength(0)
  })
})
