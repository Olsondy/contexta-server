import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import {
  type ContentModule,
  sealContentModule,
} from '@/modules/content/generation/content-modules/registry'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import { pronunciationReading } from '@/modules/content/tts/word-pronunciation'
import {
  fingerprintTransferFile,
  uploadMissingTransferParts,
} from '@/modules/content-transfer/browser-upload'
import type { ImportChoice } from '@/modules/content-transfer/import-run-contracts'
import { importObjectKey } from '@/modules/content-transfer/multipart'
import { writeContentMigrationArchive } from '../scripts/content-migration/archive'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'
import { multipartS3Fixture } from './fixtures/multipart-s3'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 2, onnotice: () => {} })
let directory: string
let fixture: Awaited<ReturnType<typeof multipartS3Fixture>>
let actor: { adminUserId: string; role: 'admin' }
let uploads: typeof import('@/modules/content-transfer/import-service')
let runs: typeof import('@/modules/content-transfer/import-run-service')
let content: typeof import('@/modules/content/service')
let revisions: typeof import('@/modules/content/revision-content-service')
let exporter: typeof import('../scripts/content-migration/export-package')
let database: typeof import('@/db/client').db
let storage: import('@/modules/object-storage').ObjectStorageProvider
let cleanup: typeof import('@/modules/content-transfer/import-cleanup')
let publishing: typeof import('@/modules/content/release/wordbook-publishing')
let withLock: typeof import('../scripts/content-migration/database').withMigrationImportSession

beforeAll(async () => {
  await mkdir(resolve('.local'), { recursive: true })
  directory = await mkdtemp(resolve('.local/import-run-test-'))
  fixture = await multipartS3Fixture(directory, { writable: true })
  for (const [key, value] of Object.entries({
    APP_ENV: 'test',
    NODE_ENV: process.env.CONTEXTA_CHECK_RUN_BUILT === '1' ? 'production' : 'development',
    OBJECT_STORAGE_BACKEND: 's3',
    OBJECT_STORAGE_ENDPOINT: fixture.endpoint,
    OBJECT_STORAGE_INTERNAL_ENDPOINT: fixture.endpoint,
    OBJECT_STORAGE_REGION: 'garage',
    OBJECT_STORAGE_MEDIA_BUCKET: 'media',
    OBJECT_STORAGE_MEDIA_ACCESS_KEY_ID: 'fixture-media',
    OBJECT_STORAGE_MEDIA_SECRET_ACCESS_KEY: 'fixture-media',
    OBJECT_STORAGE_TRANSFER_BUCKET: 'transfer',
    OBJECT_STORAGE_TRANSFER_ACCESS_KEY_ID: 'fixture-transfer',
    OBJECT_STORAGE_TRANSFER_SECRET_ACCESS_KEY: 'fixture-transfer',
  }))
    vi.stubEnv(key, value)
  vi.stubEnv('OBJECT_STORAGE_WRITE_STATE_FILE', undefined)
  database = (await import('@/db/client')).db
  content = await import('@/modules/content/service')
  revisions = await import('@/modules/content/revision-content-service')
  uploads = await import('@/modules/content-transfer/import-service')
  runs = await import('@/modules/content-transfer/import-run-service')
  exporter = await import('../scripts/content-migration/export-package')
  publishing = await import('@/modules/content/release/wordbook-publishing')
  cleanup = await import('@/modules/content-transfer/import-cleanup')
  withLock = (await import('../scripts/content-migration/database')).withMigrationImportSession
  storage = (await import('@/modules/object-storage')).getObjectStorageProvider('s3')
  const [admin] = await sql<
    Array<{ id: string }>
  >`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing administrator')
  actor = { adminUserId: admin.id, role: 'admin' }
})

afterAll(async () => {
  await fixture?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
  await sql.end()
  vi.unstubAllEnvs()
})

function changedModules(modules: ContentModule[], label: string) {
  return modules.map(({ contentHash, ...module }) =>
    module.moduleType === 'lexical'
      ? sealContentModule({
          ...module,
          payload: {
            ...module.payload,
            senses: module.payload.senses.map((sense) => ({
              ...sense,
              definitionZh: `${sense.definitionZh} ${label}`,
            })),
          },
        })
      : { ...module, contentHash },
  ) as ContentModule[]
}

async function createWord(lemma: string, purposeId: string, themeId: string) {
  const id = randomUUID()
  await sql`insert into words(id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${id},${lemma},${lemma},${actor.adminUserId})`
  const input = validGenerationInput()
  input.word = { ...input.word, wordId: id, lemma, normalizedLemma: lemma }
  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Missing generated fixture')
  const { revisionId } = await revisions.createManualWordRevision(
    id,
    {
      purposeId,
      themeId,
      modules: generated.package.modules,
    },
    actor,
  )
  return { id, lemma, revisionId, modules: generated.package.modules }
}

async function attachReading(
  word: { id: string; lemma: string; revisionId: string },
  take = 'source',
  version = 1,
) {
  const revision = await revisions.loadRevisionContentPackage(word.revisionId)
  if (!revision) throw new Error('Missing exclusive revision')
  const reading = extractTtsSourceInputs({
    capability: {
      schemaVersion: 'recipe-tts-capability.v1',
      requiredSlots: [{ slotKey: 'card.reading', language: 'en', accent: 'american' }],
      autoGenerateByDefault: false,
    },
    packageValue: revision.packageValue,
    lemma: word.lemma,
  })[0]
  if (!reading) throw new Error('Missing reading')
  const bytes = encodeWavToMp3(createDeterministicFakeWav(`${word.lemma}:${take}`, 24_000))
  const objectKey = `tts/fixture/${word.id}-${take}.mp3`
  const asset = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes,
    mimeType: 'audio/mpeg',
  })
  const job = randomUUID()
  const item = randomUUID()
  const assetId = randomUUID()
  await sql`insert into tts_import_jobs
    (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${job},'succeeded','s3','transfer',${`fixture/${job}.zip`},${'a'.repeat(64)},'application/zip',1,${actor.adminUserId},now())`
  await sql`insert into tts_import_items
    (id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
    values (${item},${job},${randomUUID()},${word.revisionId},'card.reading',${reading.sourceTextHash},'succeeded')`
  await sql`insert into audio_assets
    (id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'s3','media',${objectKey},${asset.sha256},'audio/mpeg',${bytes.length},500,'external_import',${item})`
  await sql`insert into revision_audio_bindings
    (word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id,binding_version)
    values (${word.revisionId},'card.reading','card.reading',${reading.sourceTextHash},${assetId},${item},${version})`
  return { assetId, job, item, asset }
}

async function attachPronunciation(
  word: { id: string; lemma: string; modules: ContentModule[] },
  take: string,
  version: number,
) {
  const hash = stableGenerationHash(word.lemma)
  const reading = pronunciationReading(
    word.modules.find(({ moduleType }) => moduleType === 'pronunciation')?.payload,
    'american',
  )
  const bytes = encodeWavToMp3(createDeterministicFakeWav(`${word.lemma}:${take}`, 24_000))
  const objectKey = `tts/fixture/${word.id}-us-${take}.mp3`
  const asset = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes,
    mimeType: 'audio/mpeg',
  })
  const job = randomUUID()
  const item = randomUUID()
  const assetId = randomUUID()
  await sql`insert into tts_import_jobs
    (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${job},'succeeded','s3','transfer',${`fixture/${job}.zip`},${'a'.repeat(64)},'application/zip',1,${actor.adminUserId},now())`
  await sql`insert into tts_import_items
    (id,tts_import_job_id,manifest_item_id,word_id,slot_instance_key,source_text_hash,status)
    values (${item},${job},${randomUUID()},${word.id},'word.pronunciation.us',${hash},'succeeded')`
  await sql`insert into audio_assets
    (id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'s3','media',${objectKey},${asset.sha256},'audio/mpeg',${bytes.length},500,'external_import',${item})`
  const bind = async (bindingVersion: number) => {
    await sql`update word_pronunciation_bindings set status='superseded' where word_id=${word.id}`
    await sql`insert into word_pronunciation_bindings
      (word_id,accent,phonetic,reading_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id,binding_version)
      values (${word.id},'american',${reading.phonetic},${reading.readingKey},${hash},${assetId},${item},${bindingVersion})`
  }
  await bind(version)
  return bind
}

async function createPackage(
  lemma: string,
  otherLemma: string,
  opts: {
    divergent?: boolean
    audio?: boolean
    release?: boolean
    replacement?: boolean
    pronunciation?: boolean
  } = {},
) {
  const purpose = await ensureTestLearningPurpose(sql)
  const { themeId } = await createTestContentTheme(sql, actor.adminUserId)
  const shared = await createWord(lemma, purpose.id, themeId)
  const exclusive = await createWord(otherLemma, purpose.id, themeId)
  const a = { id: randomUUID(), code: `a-${lemma}` }
  const b = { id: randomUUID(), code: `b-${lemma}` }
  for (const book of [a, b]) {
    await sql`insert into wordbooks(id,code,name,title_en,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
      values(${book.id},${book.code},${book.code},'Fixture wordbook',${purpose.id},${themeId},'arch-book',${actor.adminUserId})`
    await sql`insert into wordbook_words(wordbook_id,word_id,position,created_by_admin_user_id)
      values(${book.id},${shared.id},1,${actor.adminUserId})`
  }
  await content.submitWordRevision(shared.revisionId, undefined, actor)
  await content.approveWordRevision(shared.revisionId, actor)
  if (opts.release)
    await publishing.publishWordbook(
      {
        wordbookId: a.id,
        idempotencyKey: randomUUID(),
        expectedActiveReleaseId: null,
        expectedWordIds: [shared.id],
      },
      actor,
      storage,
    )
  await sql`insert into wordbook_words(wordbook_id,word_id,position,created_by_admin_user_id)
    values(${b.id},${exclusive.id},2,${actor.adminUserId})`
  const incoming = opts.replacement
    ? { revisionId: shared.revisionId }
    : await revisions.createManualWordRevision(
        shared.id,
        {
          purposeId: purpose.id,
          themeId,
          modules: changedModules(shared.modules, '源内容修订'),
        },
        actor,
      )
  const audio = opts.audio ? await attachReading(exclusive) : undefined
  if (opts.replacement) await attachReading(shared)
  const bindIncomingPronunciation = opts.pronunciation
    ? await attachPronunciation(shared, 'source', 1)
    : undefined
  const source = resolve(directory, lemma)
  await exporter.exportContentMigrationPackage({
    database,
    storage,
    outputDirectory: source,
    sourceEnvironment: 'local',
    wordbookCodes: [a.code, b.code],
    statuses: opts.replacement ? ['approved', 'draft'] : ['draft'],
  })
  const filename = resolve(directory, `${lemma}.ctxa`)
  await writeContentMigrationArchive(source, filename)
  if (audio) {
    await sql`delete from revision_audio_bindings where word_revision_id=${exclusive.revisionId}`
    await sql`delete from tts_import_items where id=${audio.item}`
    await sql`delete from tts_import_jobs where id=${audio.job}`
    await sql`delete from audio_assets where id=${audio.assetId}`
    await storage.deleteIfMatch({
      bucketRole: 'media',
      objectKey: audio.asset.objectKey,
      expectedSha256: audio.asset.sha256,
    })
  }
  if (opts.pronunciation) await attachPronunciation(shared, 'target', 2)
  await sql`delete from word_revisions where id = ${exclusive.revisionId}`
  if (opts.replacement) {
    await sql`update revision_audio_bindings set status='superseded' where word_revision_id=${shared.revisionId}`
    await attachReading(shared, 'target', 2)
  } else {
    await sql`delete from word_revisions where id = ${incoming.revisionId}`
  }
  await sql`delete from wordbook_words where word_id=${exclusive.id}`
  if (opts.divergent)
    await revisions.createManualWordRevision(
      shared.id,
      {
        purposeId: purpose.id,
        themeId,
        modules: changedModules(shared.modules, '目标内容修订'),
      },
      actor,
    )

  const file = await openAsBlob(filename)
  const { packageId } = await uploads.startContentUpload(
    {
      filename: `${lemma}.ctxa`,
      size: file.size,
      fingerprint: await fingerprintTransferFile(file),
    },
    actor,
  )
  await uploadMissingTransferParts(
    file,
    [],
    async (part) => (await uploads.signContentUploadPart(packageId, part, actor)).url,
    () => {},
  )
  await uploads.finishContentUpload(packageId, actor)
  await expect
    .poll(async () => (await uploads.readContentImport(packageId, actor))?.status, {
      timeout: 10_000,
    })
    .not.toBe('checking')
  expect(await uploads.readContentImport(packageId, actor)).toMatchObject({ status: 'ready' })
  return { packageId, a, b, shared, exclusive, incoming, filename, bindIncomingPronunciation }
}

function choose(...codes: string[]): ImportChoice {
  return codes.map((code) => ({ code, forceRevisionIds: [] }))
}

async function plan(packageId: string, selection: ImportChoice) {
  const { runId } = await runs.prepareContentImport(packageId, selection, actor)
  await expect
    .poll(async () => (await runs.readContentImportPlan(packageId, runId, actor))?.status, {
      timeout: 10_000,
    })
    .not.toMatch(/pending|running/u)
  return { id: runId, plan: await runs.readContentImportPlan(packageId, runId, actor) }
}

async function prepare(packageId: string, selection: ImportChoice) {
  const prepared = await plan(packageId, selection)
  expect(prepared.plan).toMatchObject({ status: 'succeeded', reason: null, needsPreview: false })
  return { id: prepared.id, totals: prepared.plan?.totals }
}

async function result(packageId: string) {
  await expect
    .poll(async () => (await runs.readLatestContentImport(packageId, actor))?.status, {
      timeout: 10_000,
    })
    .not.toMatch(/pending|running/u)
  return runs.readLatestContentImport(packageId, actor)
}

async function versions(wordId: string) {
  return sql`select id,revision_number,status,creation_method from word_revisions where word_id=${wordId} order by revision_number`
}

it('confirms only the later book and imports its shared word, without changing the active Release', async () => {
  const { packageId, a, b, shared, exclusive } = await createPackage('ubiquitous', 'meticulous', {
    release: true,
  })
  const releases = await sql`select * from wordbook_releases where wordbook_id=${a.id}`
  const frozen = await sql`select * from wordbook_release_items`
  const count = await uploads.getContentImportEntry(actor)
  const preview = await uploads.readImportPreview(packageId, b.code, actor)
  expect(preview?.report.wordbookRevisions).toContainEqual(
    expect.objectContaining({ wordbookCode: b.code, matched: 1 }),
  )
  const plan = await prepare(packageId, choose(b.code))
  expect(plan.totals).toMatchObject({ updated: 1, added: 1, review: 2, members: 1, replaced: 0 })
  const { runId } = await runs.confirmContentImport(packageId, plan.id, actor)
  expect(await result(packageId)).toMatchObject({
    id: runId,
    status: 'succeeded',
    data: { books: [{ code: b.code, actual: { review: 2, updated: 1 } }] },
  })
  for (const word of [shared, exclusive]) {
    const imported = (await versions(word.id)).filter((row) => row.creation_method === 'import')
    expect(imported).toEqual([expect.objectContaining({ status: 'in_review' })])
  }
  expect(await sql`select * from wordbook_releases where wordbook_id=${a.id}`).toEqual(releases)
  expect(await sql`select * from wordbook_release_items`).toEqual(frozen)
  expect(await uploads.getContentImportEntry(actor)).toBe((count ?? 0) - 1)
  expect(await sql`select action from audit_logs where target_id=${runId} order by action`).toEqual(
    [{ action: 'content.migration_imported' }, { action: 'content.migration_wordbook_imported' }],
  )
})

it('imports the wordbooks left out of a finished import after a new comparison', async () => {
  const { packageId, a, b, shared, exclusive } = await createPackage('candid', 'diligent')
  const first = await prepare(packageId, choose(a.code))
  await runs.confirmContentImport(packageId, first.id, actor)
  expect(await result(packageId)).toMatchObject({ status: 'succeeded', hasRemaining: true })
  const committed = await versions(shared.id)
  expect(await uploads.readContentImport(packageId, actor)).toMatchObject({ status: 'imported' })
  await expect(runs.prepareContentImport(packageId, choose(b.code), actor)).rejects.toThrow(
    '重新对比',
  )

  await uploads.beginContentCheck(packageId, actor)
  await expect
    .poll(async () => (await uploads.readContentImport(packageId, actor))?.status, {
      timeout: 10_000,
    })
    .toBe('ready')
  await expect(runs.prepareContentImport(packageId, choose(a.code), actor)).rejects.toThrow(
    '已完成',
  )
  const second = await prepare(packageId, choose(b.code))
  await runs.confirmContentImport(packageId, second.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    hasRemaining: false,
    data: {
      books: [
        { code: a.code, actual: { updated: 1 } },
        { code: b.code, actual: { added: 1, matched: 1 } },
      ],
    },
  })
  expect(await versions(shared.id)).toEqual(committed)
  expect(await versions(exclusive.id)).toEqual([expect.objectContaining({ status: 'in_review' })])
  expect(await uploads.readContentImport(packageId, actor)).toMatchObject({ status: 'imported' })
  await expect(uploads.beginContentCheck(packageId, actor)).rejects.toThrow('内容包已导入')
})

it('counts and executes a forced shared word only in the selected later book', async () => {
  const { packageId, a, b, shared, incoming } = await createPackage('resilient', 'tenacious', {
    divergent: true,
  })
  const selection = choose(a.code, b.code)
  selection[1]?.forceRevisionIds.push(incoming.revisionId)
  const plan = await prepare(packageId, selection)
  expect(plan.totals).toMatchObject({ skipped: 1, updated: 1, added: 1, review: 2 })
  await runs.confirmContentImport(packageId, plan.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    data: {
      books: [
        { code: a.code, actual: { skipped: 1, review: 0 } },
        { code: b.code, actual: { updated: 1, review: 2 } },
      ],
    },
  })
  expect(
    (await versions(shared.id)).filter((row) => row.creation_method === 'import'),
  ).toHaveLength(1)
})

it('does not accept external edits to the second book as a consequence of the first commit', async () => {
  const { packageId, a, b, shared, exclusive } = await createPackage('prudent', 'lucid')
  const plan = await prepare(packageId, choose(a.code, b.code))
  await sql`update wordbook_words set position=8 where wordbook_id=${b.id}`
  await runs.confirmContentImport(packageId, plan.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'failed',
    failureReason: expect.stringContaining('请重新对比'),
    data: {
      needsPreview: true,
      books: [
        { code: a.code, actual: { updated: 1 } },
        { code: b.code, failure: expect.stringContaining('请重新对比') },
      ],
    },
  })
  const committed = await versions(shared.id)
  expect(committed.filter((row) => row.creation_method === 'import')).toHaveLength(1)
  expect(await versions(exclusive.id)).toEqual([])
  await expect(runs.resumeContentImport(packageId, actor)).rejects.toThrow('请重新对比')
  await uploads.beginContentCheck(packageId, actor)
  await expect
    .poll(async () => (await uploads.readContentImport(packageId, actor))?.status, {
      timeout: 10_000,
    })
    .toBe('ready')
  const refreshed = await prepare(packageId, choose(b.code))
  await runs.confirmContentImport(packageId, refreshed.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    data: {
      books: [
        { code: a.code, actual: { updated: 1 } },
        { code: b.code, actual: { added: 1 } },
      ],
    },
  })
  expect(await versions(shared.id)).toEqual(committed)
})

it('imports without a new comparison after another package brought the same shared pronunciation', async () => {
  const { packageId, b, bindIncomingPronunciation } = await createPackage('cohesive', 'astute', {
    pronunciation: true,
  })
  expect((await prepare(packageId, choose(b.code))).totals).toMatchObject({ replaced: 1 })
  await bindIncomingPronunciation?.(3)
  const prepared = await prepare(packageId, choose(b.code))
  expect(prepared.totals).toMatchObject({ replaced: 0, updated: 1, added: 1 })
  await runs.confirmContentImport(packageId, prepared.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    data: { books: [{ code: b.code, actual: { replaced: 0, updated: 1, added: 1 } }] },
  })
})

it('requires a new comparison when the import would go beyond the preview', async () => {
  const { packageId, b, shared, bindIncomingPronunciation } = await createPackage(
    'eloquent',
    'frugal',
    { pronunciation: true },
  )
  const outdated = {
    status: 'failed',
    needsPreview: true,
    reason: expect.stringContaining('请重新对比'),
  }
  // Someone voiced the word again: the preview never listed this clip as replaced.
  await attachPronunciation(shared, 'edited', 3)
  expect((await plan(packageId, choose(b.code))).plan).toMatchObject(outdated)
  await bindIncomingPronunciation?.(4)
  await prepare(packageId, choose(b.code))
  await sql`update wordbook_words set position=8 where wordbook_id=${b.id}`
  expect((await plan(packageId, choose(b.code))).plan).toMatchObject(outdated)
})

it('refuses the dashboard while the script holds the lock and counts replacements for selected books only', async () => {
  const { packageId, a, exclusive } = await createPackage('robust', 'nimble', { replacement: true })
  const plan = await prepare(packageId, choose(a.code))
  expect(plan.totals).toMatchObject({ replaced: 1, review: 0, added: 0 })
  await withLock(database, async () => {
    await expect(runs.confirmContentImport(packageId, plan.id, actor)).rejects.toThrow('已有导入')
    expect(await runs.readLatestContentImport(packageId, actor)).toBeNull()
  })
  await runs.confirmContentImport(packageId, plan.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    data: { books: [{ code: a.code, actual: { replaced: 1, review: 0 } }] },
  })
  expect(await versions(exclusive.id)).toEqual([])
})

it('revalidates the execution actor and the complete archive before writing', async () => {
  const { packageId, b, exclusive, filename } = await createPackage('precise', 'durable')
  const denied = await prepare(packageId, choose(b.code))
  await sql`update admin_users set banned=true where id=${actor.adminUserId}`
  try {
    await runs.confirmContentImport(packageId, denied.id, actor)
    expect(await result(packageId)).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('已失去内容导入权限'),
    })
    expect(await versions(exclusive.id)).toEqual([])
  } finally {
    await sql`update admin_users set banned=false where id=${actor.adminUserId}`
  }

  const checked = await prepare(packageId, choose(b.code))
  const bytes = await readFile(filename)
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1
  const modified = resolve(directory, 'modified.ctxa')
  await writeFile(modified, bytes)
  await fixture.provideObject(`/transfer/${importObjectKey('test', packageId)}`, modified, {
    mimeType: 'application/octet-stream',
    sha256: 'a'.repeat(64),
  })
  await runs.confirmContentImport(packageId, checked.id, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'failed',
    failureReason: expect.stringContaining('不完整或已损坏'),
    data: { needsUpload: true },
  })
  expect(await versions(exclusive.id)).toEqual([])
})

it('keeps the completed book when the Web process dies mid-write and resumes only the rolled-back book', async () => {
  const { packageId, a, b, shared, exclusive } = await createPackage('coherent', 'steadfast', {
    audio: true,
  })
  const plan = await prepare(packageId, choose(a.code, b.code))
  const waiting = fixture.pauseMediaWrite()
  const web = fork(
    resolve('test/fixtures/import-web-parent.ts'),
    [packageId, plan.id, actor.adminUserId],
    {
      execArgv: ['--conditions=react-server', '--import', 'tsx'],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    },
  )
  const done = once(web, 'exit')
  let interruptedRun: string | undefined
  try {
    const [message] = (await once(web, 'message')) as [{ runId?: string; error?: string }]
    if (!message.runId) throw new Error(message.error ?? 'No run launched')
    interruptedRun = message.runId
    await waiting
    expect(await runs.readLatestContentImport(packageId, actor)).toMatchObject({
      status: 'running',
      data: {
        currentBook: b.code,
        books: [{ code: a.code, actual: { updated: 1 } }, { code: b.code }],
      },
    })
    expect(await versions(exclusive.id)).toEqual([])
    await expect(runs.confirmContentImport(packageId, plan.id, actor)).rejects.toThrow()
    await sql`update content_transfer_runs set heartbeat_at=now()-interval '61 seconds' where id=${interruptedRun}`
    expect((await runs.readLatestContentImport(packageId, actor))?.status).toBe('running')
    expect(
      await cleanup.cleanupContentUploads(new Date(Date.now() + 8 * 86_400_000)),
    ).toBeGreaterThanOrEqual(0)
    expect(
      await storage.multipartTransfer?.size(importObjectKey('test', packageId)),
    ).toBeGreaterThan(0)
    web.kill('SIGKILL')
    await done
  } finally {
    fixture.resumeMediaWrites()
    if (web.exitCode === null && web.signalCode === null) {
      web.kill()
      await done
    }
  }
  if (!interruptedRun) throw new Error('No interrupted run')
  await expect
    .poll(
      async () => {
        await sql`update content_transfer_runs set heartbeat_at=now()-interval '61 seconds'
      where id=${interruptedRun} and status='running'`
        return (await runs.readLatestContentImport(packageId, actor))?.status
      },
      { timeout: 10_000 },
    )
    .toBe('interrupted')
  expect(await versions(exclusive.id)).toEqual([])
  const committed = await versions(shared.id)
  await runs.resumeContentImport(packageId, actor)
  expect(await result(packageId)).toMatchObject({
    status: 'succeeded',
    data: {
      books: [
        { code: a.code, actual: { updated: 1 } },
        { code: b.code, actual: { added: 1, filled: 1 } },
      ],
    },
  })
  expect(await versions(shared.id)).toEqual(committed)
  expect(await versions(exclusive.id)).toEqual([expect.objectContaining({ status: 'in_review' })])
  const audits = await sql`select metadata->>'wordbookCode' as code from audit_logs
    where action='content.migration_wordbook_imported' and metadata->>'wordbookCode' in (${a.code},${b.code})`
  expect(audits.filter(({ code }) => code === a.code)).toHaveLength(1)
})
