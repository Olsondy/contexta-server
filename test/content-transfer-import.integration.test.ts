import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import {
  fingerprintTransferFile,
  uploadMissingTransferParts,
} from '@/modules/content-transfer/browser-upload'
import { FakeObjectStorageProvider, sha256Bytes } from '@/modules/object-storage'
import {
  readContentMigrationArchive,
  writeContentMigrationArchive,
} from '../scripts/content-migration/archive'
import {
  loadContentMigrationPackage,
  writeContentMigrationManifest,
  writeContentMigrationObject,
} from '../scripts/content-migration/package'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'
import { multipartS3Fixture } from './fixtures/multipart-s3'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
const bookId = randomUUID()
const bookCode = `import-${bookId}`
const oldAssetId = randomUUID()
const storage = new FakeObjectStorageProvider()
let temporary: string
let fixture: Awaited<ReturnType<typeof multipartS3Fixture>>
let actor: { adminUserId: string; role: 'admin' }
let adminEmail: string
let archive: string
let clipId: string
let service: typeof import('@/modules/content-transfer/import-service')
let cleanup: typeof import('@/modules/content-transfer/import-cleanup')
let importer: typeof import('../scripts/content-migration/import-package')
let digestTarget: typeof import('../scripts/content-migration/target-state').migrationTargetDigest
let database: typeof import('@/db/client').db

beforeAll(async () => {
  await mkdir(resolve('.local'), { recursive: true })
  temporary = await mkdtemp(resolve('.local/import-preview-test-'))
  fixture = await multipartS3Fixture(temporary)
  for (const [name, value] of Object.entries({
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
    vi.stubEnv(name, value)
  vi.stubEnv('OBJECT_STORAGE_WRITE_STATE_FILE', undefined)

  database = (await import('@/db/client')).db
  importer = await import('../scripts/content-migration/import-package')
  digestTarget = (await import('../scripts/content-migration/target-state')).migrationTargetDigest
  const { exportContentMigrationPackage } = await import(
    '../scripts/content-migration/export-package'
  )
  service = await import('@/modules/content-transfer/import-service')
  cleanup = await import('@/modules/content-transfer/import-cleanup')
  const { createManualWordRevision, loadRevisionContentPackage } = await import(
    '@/modules/content/revision-content-service'
  )
  const { expectedTtsCapability } = await import('@/modules/content/tts/batch-audio-selection')
  const [admin] = await sql<
    Array<{ id: string; email: string }>
  >`select id,email from admin_users where role='admin'`
  if (!admin) throw new Error('Missing test administrator')
  actor = { adminUserId: admin.id, role: 'admin' }
  adminEmail = admin.email
  const purpose = await ensureTestLearningPurpose(sql)
  const { themeId } = await createTestContentTheme(sql, admin.id)
  const input = validGenerationInput()
  const wordId = randomUUID()
  await sql`insert into words (id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${wordId},${input.word.lemma},${input.word.lemma},${admin.id})`
  await sql`insert into wordbooks (id,code,name,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
    values (${bookId},${bookCode},'预览测试词本',${purpose.id},${themeId},'arch-book',${admin.id})`
  await sql`insert into wordbook_words (wordbook_id,word_id,position,created_by_admin_user_id)
    values (${bookId},${wordId},1,${admin.id})`
  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Missing generated content fixture')
  const { revisionId } = await createManualWordRevision(
    wordId,
    {
      purposeId: purpose.id,
      themeId,
      modules: generated.package.modules,
    },
    actor,
  )
  const content = await loadRevisionContentPackage(revisionId)
  if (!content) throw new Error('Missing revision content fixture')
  const reading = extractTtsSourceInputs({
    capability: expectedTtsCapability({ british: false, questionContext: false }),
    packageValue: content.packageValue,
    lemma: input.word.lemma,
  }).find((item) => item.slotKey === 'card.reading')
  if (!reading) throw new Error('Missing reading fixture')
  const oldBytes = encodeWavToMp3(createDeterministicFakeWav('old reading', 24_000))
  const objectKey = 'tts/preview/old.mp3'
  const fixtureAsset = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes: oldBytes,
    mimeType: 'audio/mpeg',
  })
  const jobId = randomUUID()
  const itemId = randomUUID()
  await sql`insert into tts_import_jobs
    (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${jobId},'succeeded','fake','transfer','preview/fixture.zip',${'a'.repeat(64)},'application/zip',1,${admin.id},now())`
  await sql`insert into tts_import_items
    (id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
    values (${itemId},${jobId},${randomUUID()},${revisionId},'card.reading',${reading.sourceTextHash},'succeeded')`
  await sql`insert into audio_assets
    (id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${oldAssetId},'s3','media',${objectKey},${fixtureAsset.sha256},'audio/mpeg',${oldBytes.length},500,'external_import',${itemId})`
  await sql`insert into revision_audio_bindings
    (word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id)
    values (${revisionId},'card.reading','card.reading',${reading.sourceTextHash},${oldAssetId},${itemId})`

  const oldFile = resolve(temporary, 'old.mp3')
  await writeFile(oldFile, oldBytes)
  await fixture.provideObject(`/media/${objectKey}`, oldFile, fixtureAsset)
  const { getObjectStorageProvider } = await import('@/modules/object-storage')
  const source = resolve(temporary, 'source')
  await exportContentMigrationPackage({
    database,
    storage: getObjectStorageProvider('s3'),
    outputDirectory: source,
    wordbookCodes: [bookCode],
    sourceEnvironment: 'local',
    statuses: ['draft'],
    includeExpectedAudio: true,
  })
  const { manifest } = await loadContentMigrationPackage(source)
  const clip = manifest.revisions[0]?.audio[0]
  if (!clip) throw new Error('Missing exported clip')
  clipId = clip.binding.id
  const newBytes = encodeWavToMp3(createDeterministicFakeWav('replacement reading', 24_000))
  clip.asset.objectKey = 'tts/preview/new.mp3'
  clip.asset.sha256 = sha256Bytes(newBytes)
  clip.asset.byteSize = newBytes.length
  await writeContentMigrationObject(source, clip.asset.objectKey, newBytes)
  await writeContentMigrationManifest(source, manifest)
  archive = resolve(temporary, 'source.ctxa')
  await writeContentMigrationArchive(source, archive)
}, 30_000)

afterAll(async () => {
  await fixture?.close()
  if (temporary) await rm(temporary, { force: true, recursive: true })
  await sql.end()
  vi.unstubAllEnvs()
})

async function receive(path: string) {
  const file = await openAsBlob(path)
  const metadata = {
    filename: 'source.ctxa',
    size: file.size,
    fingerprint: await fingerprintTransferFile(file),
  }
  const { packageId } = await service.startContentUpload(metadata, actor)
  const resume = await service.resumeContentUpload(packageId, metadata, actor)
  expect(resume).toEqual({ received: false, uploaded: [] })
  await uploadMissingTransferParts(
    file,
    [],
    async (part) => (await service.signContentUploadPart(packageId, part, actor)).url,
    () => {},
  )
  await service.finishContentUpload(packageId, actor)
  await expect
    .poll(async () => (await service.readContentImport(packageId, actor))?.status, {
      timeout: 20_000,
    })
    .not.toBe('checking')
  return packageId
}

async function contentSnapshot() {
  const tables = [
    'learning_purposes',
    'content_themes',
    'content_theme_scope_revisions',
    'words',
    'wordbooks',
    'wordbook_words',
    'word_revisions',
    'revision_content_modules',
    'word_senses',
    'word_examples',
    'word_revision_contexts',
    'word_revision_generated_contents',
    'question_revisions',
    'question_options',
    'audio_assets',
    'revision_audio_bindings',
    'word_pronunciation_bindings',
    'tts_import_jobs',
    'tts_import_items',
    'tts_jobs',
    'tts_job_items',
    'wordbook_releases',
    'audit_logs',
  ]
  const rows = await Promise.all(
    tables.map(
      (table) => sql`
    select md5(coalesce(string_agg(to_jsonb(row)::text, ',' order by to_jsonb(row)::text), '')) as digest
    from ${sql(table)} row ${table === 'audit_logs' ? sql`where action not like 'content_transfer.%'` : sql``}
  `,
    ),
  )
  return rows.map(([row]) => row?.digest)
}

it('checks in an independent process and keeps the script preview, digest and playback read-only', async () => {
  const before = await contentSnapshot()
  const id = await receive(archive)
  expect(await service.readContentImport(id, actor)).toMatchObject({
    status: 'ready',
    wordbooks: [{ name: '预览测试词本', code: bookCode }],
  })
  expect(await service.getContentImportEntry(actor)).toBe(1)
  expect(await service.readContentImports(actor, { page: 1, query: '预览测试' })).toMatchObject({
    records: [{ id, status: 'ready' }],
  })
  const preview = await service.readImportPreview(id, bookCode, actor)
  const input = {
    database,
    package: await readContentMigrationArchive(archive),
    adminEmail,
    storage,
    dryRun: true,
  }
  const group = importer
    .groupImportManifest(input.package.manifest)
    .find((group) => group.wordbookCode === bookCode)
  if (!group) throw new Error('Missing preview group')
  expect(preview?.book?.targetDigest).toBe(await digestTarget(database, group))
  const cli = await importer.importContentMigrationPackage(input)
  expect(preview?.report).toEqual({ ...cli, ttsImportJobId: null, ttsImportJobIds: [] })
  expect(preview?.report.audio.replaced).toBe(1)
  expect(preview?.book?.words[0]?.audio).toMatchObject([
    { id: clipId, previousAssetId: oldAssetId, disposition: 'replaced' },
  ])
  const recomputed = await database.transaction((tx) =>
    importer.calculateContentMigrationGroupPlan(tx, input, bookCode),
  )
  expect(preview?.book?.digest).toBe(recomputed.digest)
  await sql`update audio_assets set sha256=${stableGenerationHash('different old audio')} where id=${oldAssetId}`
  try {
    const changed = await database.transaction((tx) =>
      importer.calculateContentMigrationGroupPlan(tx, input, bookCode),
    )
    expect(changed.digest).not.toEqual(recomputed.digest)
    expect(await digestTarget(database, group)).not.toBe(preview?.book?.targetDigest)
  } finally {
    const [previous] = await sql`select id from audio_assets where id=${oldAssetId}`
    if (previous) {
      const object = await storage.getObject({
        bucketRole: 'media',
        objectKey: 'tts/preview/old.mp3',
      })
      await sql`update audio_assets set sha256=${sha256Bytes(object.bytes)} where id=${oldAssetId}`
    }
  }
  const incoming = await service.openImportPreviewAudio(id, clipId, false, actor)
  if (!incoming || !('stream' in incoming)) throw new Error('Missing incoming playback')
  const entry = input.package.manifest.revisions[0]?.audio[0]
  if (!entry) throw new Error('Missing incoming audio')
  expect(sha256Bytes(new Uint8Array(await new Response(incoming.stream).arrayBuffer()))).toBe(
    entry.asset.sha256,
  )
  const old = await service.openImportPreviewAudio(id, clipId, true, actor)
  if (!old || !('location' in old) || !old.location) throw new Error('Missing old playback')
  expect(new URL(old.location).pathname).toBe('/media/tts/preview/old.mp3')
  const oldAudio = await fetch(old.location)
  expect(oldAudio.ok).toBe(true)
  expect(sha256Bytes(new Uint8Array(await oldAudio.arrayBuffer()))).toBe(
    sha256Bytes(
      (await storage.getObject({ bucketRole: 'media', objectKey: 'tts/preview/old.mp3' })).bytes,
    ),
  )
  const partial = await service.openImportPreviewAudio(id, clipId, false, actor, 'bytes=0-15')
  if (!partial || !('stream' in partial)) throw new Error('Missing ranged playback')
  expect(partial.contentRange).toBe(`bytes 0-15/${entry.asset.byteSize}`)
  expect((await new Response(partial.stream).arrayBuffer()).byteLength).toBe(16)
  expect(preview?.book?.words[0]?.missingAudio).toBe(true)
  expect(input.package.manifest.revisions[0]?.expectedAudio?.map(({ slot }) => slot)).not.toContain(
    'question.context',
  )
  expect(await contentSnapshot()).toEqual(before)
  expect(fixture.mediaWrites).toEqual([])
  expect(fixture.errors).toEqual([])
})

it.each([
  ['damaged', '音频损坏'],
  ['incomplete', '内容包不完整'],
  ['unsupported', '清单版本不受支持'],
  ['invalid-field', 'revision.status'],
] as const)('gives a readable reason for a %s package', async (kind, reason) => {
  const bytes = await readFile(archive)
  const path = resolve(temporary, `${kind}.ctxa`)
  if (kind === 'damaged') {
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff
    await writeFile(path, bytes)
  } else if (kind === 'incomplete') {
    await writeFile(path, bytes.subarray(0, bytes.length - 1))
  } else if (kind === 'invalid-field') {
    const field = bytes.indexOf('"status":"draft"')
    expect(field).toBeGreaterThan(0)
    Buffer.from('"status":"bad__"').copy(bytes, field)
    await writeFile(path, bytes)
  } else {
    const version = bytes.indexOf('content-migration-package.v5')
    Buffer.from('content-migration-package.v9').copy(bytes, version)
    await writeFile(path, bytes)
  }
  const id = await receive(path)
  const result = await service.readContentImport(id, actor)
  expect(result?.status).toBe('failed')
  expect(result?.failureReason).toContain(reason)
  if (kind === 'damaged' || kind === 'invalid-field') {
    expect(result?.failureReason).toContain('预览测试词本')
    expect(result?.failureReason).toContain(validGenerationInput().word.lemma)
  }
  expect(await service.readImportPreview(id, undefined, actor)).toBeNull()
})

it('aborts an expired unfinished upload during storage cleanup and keeps the history', async () => {
  const file = await openAsBlob(archive)
  const { packageId } = await service.startContentUpload(
    {
      filename: 'upload.ctxa',
      size: file.size,
      fingerprint: await fingerprintTransferFile(file),
    },
    actor,
  )
  await sql`update content_transfer_uploads set expires_at=now()-interval '1 second' where package_id=${packageId}`
  expect(await cleanup.cleanupContentUploads(new Date())).toBe(1)
  expect(fixture.aborted).toContain(`/transfer/content-transfer/test/${packageId}.ctxa`)
  expect(await service.readContentImport(packageId, actor)).toMatchObject({ status: 'expired' })
  await expect(service.signContentUploadPart(packageId, 1, actor)).rejects.toThrow('保留期')
})

it('reconciles an abandoned check and never lists a package from another environment or direction', async () => {
  const file = await openAsBlob(archive)
  const { packageId } = await service.startContentUpload(
    {
      filename: 'interrupted.ctxa',
      size: file.size,
      fingerprint: await fingerprintTransferFile(file),
    },
    actor,
  )
  const runId = randomUUID()
  const { importScratch } = await import('@/modules/content-transfer/import-repository')
  const scratch = importScratch('test', runId)
  await mkdir(scratch, { recursive: true })
  await writeFile(resolve(scratch, 'package.ctxa'), 'partial')
  await sql`update content_transfer_uploads set received_at=now(),upload_id=null where package_id=${packageId}`
  await sql`insert into content_transfer_runs (id,package_id,kind,status,heartbeat_at)
    values (${runId},${packageId},'check','running',now()-interval '61 seconds')`
  try {
    expect((await service.readContentImport(packageId, actor))?.status).toBe('interrupted')
    await expect(readFile(resolve(scratch, 'package.ctxa'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await sql`update content_transfer_packages set environment='staging' where id=${packageId}`
    expect(await service.readContentImport(packageId, actor)).toBeNull()
    expect(
      await service.readContentImports(actor, { page: 1, query: 'interrupted.ctxa' }),
    ).toMatchObject({ records: [] })
    await expect(service.finishContentUpload(packageId, actor)).rejects.toThrow('找不到此内容包')
    await sql`update content_transfer_packages set environment='test',direction='export' where id=${packageId}`
    expect(await service.readContentImport(packageId, actor)).toBeNull()
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
