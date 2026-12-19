import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { FakeObjectStorageProvider } from '@/modules/object-storage/fake-provider'
import { exportContentMigrationPackage } from '../scripts/content-migration/export-package'
import { loadContentMigrationPackage } from '../scripts/content-migration/package'
import type { AudioSlotKey } from '../scripts/content-migration/request'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
const database = drizzle(sql, { schema })
const storage = new FakeObjectStorageProvider()
const fixtures: Array<{
  bookId: string
  code: string
  themeId: string
  scopeId: string
  purposeId: string
  revisionId: string
  objectKey: string
}> = []
const wordId = randomUUID()
const otherWordId = randomUUID()
const outsideWordId = randomUUID()
const lemma = `scope-${randomUUID()}`
const otherLemma = `other-${randomUUID()}`
const outsideLemma = `outside-${randomUUID()}`
let directory = ''

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'export-scope-test-'))
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test administrator')
  const sourceId = randomUUID()
  await sql`insert into content_sources(id,name,kind,license_note,created_by_admin_user_id)
    values (${sourceId},${sourceId},'manual','scope regression',${admin.id})`
  const purposes = [
    await ensureTestLearningPurpose(sql),
    await ensureTestLearningPurpose(sql, '雅思'),
  ]
  const themes = [
    await createTestContentTheme(sql, admin.id),
    await createTestContentTheme(sql, admin.id),
  ]
  await sql`insert into words(id,lemma,normalized_lemma,created_by_admin_user_id) values
    (${wordId},${lemma},${lemma},${admin.id}),
    (${otherWordId},${otherLemma},${otherLemma},${admin.id}),
    (${outsideWordId},${outsideLemma},${outsideLemma},${admin.id})`
  for (let index = 0; index < 3; index += 1) {
    const theme = themes[index === 1 ? 1 : 0]
    const purpose = purposes[index === 2 ? 1 : 0]
    if (!theme || !purpose) throw new Error('Missing ownership fixture')
    const bookId = randomUUID(),
      revisionId = randomUUID(),
      code = `book-${randomUUID()}`
    await sql`insert into wordbooks(id,code,name,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
      values (${bookId},${code},${code},${purpose.id},${theme.themeId},'arch-book',${admin.id})`
    await sql`insert into wordbook_words(wordbook_id,word_id,position,created_by_admin_user_id)
      values (${bookId},${wordId},1,${admin.id})`
    // Same Word has both different themes and a different purpose within one theme.
    await sql`insert into word_revisions(id,word_id,purpose_id,theme_id,theme_scope_revision_id,
      revision_number,status,created_by_admin_user_id)
      values (${revisionId},${wordId},${purpose.id},${theme.themeId},${theme.scopeId},1,'approved',${admin.id})`
    const bytes = Buffer.from(`audio:${revisionId}`),
      objectKey = `audio/scope/${revisionId}.mp3`
    const stored = await storage.putImmutable({
      bucketRole: 'media',
      objectKey,
      bytes,
      mimeType: 'audio/mpeg',
    })
    const assetId = randomUUID(),
      jobId = randomUUID(),
      itemId = randomUUID()
    await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
      values (${assetId},'fake','media',${objectKey},${stored.sha256},'audio/mpeg',${bytes.length},800,'external_import',${itemId})`
    await sql`insert into tts_import_jobs(id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
      values (${jobId},'succeeded','fake','transfer',${`imports/${jobId}.zip`},${'a'.repeat(64)},'application/zip',1,${admin.id},now())`
    await sql`insert into tts_import_items(id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
      values (${itemId},${jobId},${randomUUID()},${revisionId},'question.context',${'b'.repeat(64)},'succeeded')`
    await sql`insert into revision_audio_bindings(word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id)
      values (${revisionId},'question.context','question.context',${'b'.repeat(64)},${assetId},${itemId})`
    fixtures.push({
      bookId,
      code,
      themeId: theme.themeId,
      scopeId: theme.scopeId,
      purposeId: purpose.id,
      revisionId,
      objectKey,
    })
  }
  const first = fixtures[0],
    second = fixtures[1]
  if (!first || !second) throw new Error('Missing books')
  await sql`insert into wordbook_words(wordbook_id,word_id,position,created_by_admin_user_id)
    values (${first.bookId},${otherWordId},2,${admin.id})`
  // A selected Word must not inherit a selected book's content line unless it is a member.
  await sql`insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,status,created_by_admin_user_id)
    values (${otherWordId},${second.purposeId},${second.themeId},${second.scopeId},1,'approved',${admin.id})`
  // Later scope does not describe the exported revision and must not leak into its package.
  await sql`insert into content_theme_scope_revisions(theme_id,revision_number,scenes,created_by_admin_user_id)
    values (${first.themeId},2,'["new scene"]',${admin.id})`
}, 20000)

afterAll(async () => {
  await sql.end()
  if (directory) await rm(directory, { recursive: true, force: true })
})

async function exportSelection(
  wordbookCodes?: string[],
  lemmas?: string[],
  audioSlots?: AudioSlotKey[],
) {
  const outputDirectory = join(directory, randomUUID())
  const getObject = vi.spyOn(storage, 'getObject')
  try {
    const summary = await exportContentMigrationPackage({
      database,
      storage,
      outputDirectory,
      sourceEnvironment: 'staging',
      wordbookCodes,
      lemmas,
      audioSlots,
    })
    const pkg = await loadContentMigrationPackage(outputDirectory)
    return {
      summary,
      manifest: pkg.manifest,
      objectsRead: getObject.mock.calls.map(([input]) => input.objectKey),
      outputDirectory,
    }
  } finally {
    getObject.mockRestore()
  }
}

it('exports only the selected book ownership and its audio and referenced scope', async () => {
  const first = fixtures[0]
  if (!first) throw new Error('Missing book')
  const result = await exportSelection([first.code])
  expect(result.manifest.schemaVersion).toBe('content-migration-package.v4')
  expect(result.manifest).not.toHaveProperty('contentSources')
  for (const theme of result.manifest.contentThemes) expect(theme).not.toHaveProperty('sourceId')
  for (const purpose of result.manifest.learningPurposes) {
    expect(purpose).toHaveProperty('archivedAt')
    expect(purpose).toHaveProperty('updatedAt')
  }
  expect(result.manifest.revisions.map((entry) => entry.revision.id)).toEqual([first.revisionId])
  expect(result.objectsRead).toEqual([first.objectKey])
  expect(result.manifest.contentThemes.map((theme) => theme.id)).toEqual([first.themeId])
  expect(result.manifest.contentThemeScopeRevisions.map((scope) => scope.id)).toEqual([
    first.scopeId,
  ])
  expect(result.manifest.learningPurposes.map((purpose) => purpose.id)).toEqual([first.purposeId])
  expect(await readdir(join(result.outputDirectory, 'objects/audio/scope'))).toEqual([
    `${first.revisionId}.mp3`,
  ])
})

it('unions only content lines of actual memberships across selected books', async () => {
  const result = await exportSelection(fixtures.map((book) => book.code))
  expect(new Set(result.manifest.revisions.map((entry) => entry.revision.id))).toEqual(
    new Set(fixtures.map((book) => book.revisionId)),
  )
  expect(result.objectsRead).toHaveLength(3)
  expect(result.manifest.contentThemeScopeRevisions).toHaveLength(2)
})

it('intersects explicit words with selected book members without widening ownership', async () => {
  const first = fixtures[0]
  if (!first) throw new Error('Missing book')
  const result = await exportSelection([first.code], [lemma, outsideLemma])
  expect(result.manifest.words.map((word) => word.id)).toEqual([wordId])
  expect(result.manifest.revisions.map((entry) => entry.revision.id)).toEqual([first.revisionId])
  expect(result.manifest.wordbookWords.map((member) => member.wordId)).toEqual([wordId])
  const empty = await exportSelection([first.code], [outsideLemma])
  expect(empty.summary).toMatchObject({ words: 0, revisions: 0, audioObjects: 0 })
  expect(empty.manifest.contentThemes).toEqual([])
})

it('preserves all content lines and theme scopes when only a word is selected', async () => {
  const result = await exportSelection(undefined, [lemma])
  expect(new Set(result.manifest.revisions.map((entry) => entry.revision.id))).toEqual(
    new Set(fixtures.map((book) => book.revisionId)),
  )
  expect(result.objectsRead).toHaveLength(3)
  expect(result.manifest.contentThemeScopeRevisions).toHaveLength(3)
})

it('limits exported audio to the selected slots without changing text content', async () => {
  const third = fixtures[2]
  if (!third) throw new Error('Missing book')
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test administrator')
  const bytes = Buffer.from(`reading:${third.revisionId}`),
    objectKey = `audio/scope/${third.revisionId}-reading.mp3`
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes,
    mimeType: 'audio/mpeg',
  })
  const assetId = randomUUID(),
    jobId = randomUUID(),
    itemId = randomUUID()
  await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'fake','media',${objectKey},${stored.sha256},'audio/mpeg',${bytes.length},800,'external_import',${itemId})`
  await sql`insert into tts_import_jobs(id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${jobId},'succeeded','fake','transfer',${`imports/${jobId}.zip`},${'a'.repeat(64)},'application/zip',1,${admin.id},now())`
  await sql`insert into tts_import_items(id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
    values (${itemId},${jobId},${randomUUID()},${third.revisionId},'card.reading',${'c'.repeat(64)},'succeeded')`
  await sql`insert into revision_audio_bindings(word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id)
    values (${third.revisionId},'card.reading','card.reading',${'c'.repeat(64)},${assetId},${itemId})`

  const all = await exportSelection([third.code])
  expect(new Set(all.objectsRead)).toEqual(new Set([third.objectKey, objectKey]))

  const reading = await exportSelection([third.code], undefined, ['card.reading'])
  expect(reading.objectsRead).toEqual([objectKey])
  expect(reading.summary.audioObjects).toBe(1)
  const [entry] = reading.manifest.revisions
  expect(entry?.audio.map((row) => row.binding.slotKey)).toEqual(['card.reading'])
  expect(reading.manifest.revisions.map((row) => row.revision.id)).toEqual([third.revisionId])

  const pronunciation = await exportSelection([third.code], undefined, ['question.context'])
  expect(pronunciation.objectsRead).toEqual([third.objectKey])

  await expect(
    exportContentMigrationPackage({
      database,
      storage,
      outputDirectory: join(directory, randomUUID()),
      sourceEnvironment: 'staging',
      wordbookCodes: [third.code],
      skipAudio: true,
      audioSlots: ['card.reading'],
    }),
  ).rejects.toThrow('--slot')
})
