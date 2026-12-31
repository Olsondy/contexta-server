import { spawn } from 'node:child_process'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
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
  archiveSha256,
  readContentMigrationArchive,
  writeContentMigrationArchive,
} from '../scripts/content-migration/archive'
import {
  loadContentMigrationPackage,
  writeContentMigrationManifest,
  writeContentMigrationObject,
} from '../scripts/content-migration/package'
import { contentPushHttpFixture } from './fixtures/content-push-http'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'
import { multipartS3Fixture } from './fixtures/multipart-s3'

const requestHeaders = vi.hoisted(() => vi.fn<() => Promise<Headers>>())
vi.mock('next/headers', async (load) => ({
  ...(await load<typeof import('next/headers')>()),
  headers: requestHeaders,
}))

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
const bookId = randomUUID()
const bookCode = `import-${bookId}`
const oldAssetId = randomUUID()
const storage = new FakeObjectStorageProvider()
let temporary: string
let fixture: Awaited<ReturnType<typeof multipartS3Fixture>>
let receiver: Awaited<ReturnType<typeof contentPushHttpFixture>>
const pushArtifacts: string[] = []
let actor: { adminUserId: string; role: 'admin' }
let adminEmail: string
let archive: string
let clipId: string
let service: typeof import('@/modules/content-transfer/import-service')
let cleanup: typeof import('@/modules/content-transfer/import-cleanup')
let importer: typeof import('../scripts/content-migration/import-package')
let digestTarget: typeof import('../scripts/content-migration/target-state').migrationTargetDigest
let settings: typeof import('@/modules/content-transfer/push-settings')
let pushes: typeof import('@/modules/content-transfer/push-runs')
let signatures: typeof import('@/modules/content-transfer/push-signature')
let protocol: typeof import('@/modules/content-transfer/push-client')
let exporter: typeof import('@/modules/content-transfer/service')
let pushRoute: typeof import('@/app/api/content-transfer/[...operation]/route')
let clipRoute: typeof import('@/app/dashboard/(protected)/wordbooks/import/[packageId]/audio/[clipId]/route')
let exportArtifact: typeof import('@/modules/content-transfer/artifacts').exportArtifact
let confirmContentImportAction: typeof import('@/app/dashboard/actions/content-import').confirmContentImportAction
let runStorageCleanup: typeof import('../scripts/storage/maintenance').runStorageCleanup
let decryptProviderApiKey: typeof import('@/modules/content/generation/provider-secret').decryptProviderApiKey
let database: typeof import('@/db/client').db

beforeAll(async () => {
  await mkdir(resolve('.local'), { recursive: true })
  temporary = await mkdtemp(resolve('.local/import-preview-test-'))
  fixture = await multipartS3Fixture(temporary)
  receiver = await contentPushHttpFixture()
  for (const [name, value] of Object.entries({
    APP_ENV: 'test',
    BETTER_AUTH_URL: receiver.origin,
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
  pushRoute = await import('@/app/api/content-transfer/[...operation]/route')
  receiver.use(pushRoute)
  clipRoute = await import(
    '@/app/dashboard/(protected)/wordbooks/import/[packageId]/audio/[clipId]/route'
  )
  ;({ exportArtifact } = await import('@/modules/content-transfer/artifacts'))
  ;({ confirmContentImportAction } = await import('@/app/dashboard/actions/content-import'))
  ;({ runStorageCleanup } = await import('../scripts/storage/maintenance'))
  ;({ decryptProviderApiKey } = await import('@/modules/content/generation/provider-secret'))
  settings = await import('@/modules/content-transfer/push-settings')
  pushes = await import('@/modules/content-transfer/push-runs')
  signatures = await import('@/modules/content-transfer/push-signature')
  protocol = await import('@/modules/content-transfer/push-client')
  exporter = await import('@/modules/content-transfer/service')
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
  await receiver?.close()
  await fixture?.close()
  for (const path of pushArtifacts) await rm(path, { force: true, recursive: true })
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
    total: 1,
    page: 1,
  })
  // A page past the end shows the last page instead of an empty list.
  expect(await service.readContentImports(actor, { page: 9, query: '预览测试' })).toMatchObject({
    records: [{ id }],
    page: 1,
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

async function registerPushSigner(name: string) {
  const { publicKey, privateKey: key } = generateKeyPairSync('ed25519')
  const info = signatures.decodePushPublicKey(
    publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
  )
  const entry = await settings.registerReceiverKey({ name, publicKey: info.publicKey }, actor)
  return { key, fingerprint: info.fingerprint, id: entry.id }
}

async function sendArchive(
  signer: Awaited<ReturnType<typeof settings.loadPushSigner>>,
  sha256: string,
) {
  const file = await openAsBlob(archive)
  const document = { sourceId: randomUUID(), filename: 'source.ctxa', size: file.size, sha256 }
  const request = (method: 'GET' | 'POST', path: string, body?: unknown) =>
    protocol.requestContentPush(receiver.origin, signer, method, path, body)
  const receipt = (await request('POST', '/deliveries', document)) as { packageId: string }
  expect(await request('POST', '/deliveries', document)).toEqual(receipt)
  const endpoint = `/deliveries/${receipt.packageId}`
  await uploadMissingTransferParts(
    file,
    [],
    async (part) => {
      const response = (await request('POST', `${endpoint}/part`, { part })) as { url: string }
      return signatures.signedPartUrl(response.url, true)
    },
    () => {},
  )
  await request('POST', `${endpoint}/complete`)
  return receipt.packageId
}

it('uses the same preview for browser uploads and signed pushes and rejects a mismatched archive hash', async () => {
  const browserId = await receive(archive)
  const signer = await registerPushSigner('Preview source')
  const id = await sendArchive(signer, await archiveSha256(archive))
  const pushState = (packageId: string) =>
    protocol.requestContentPush(receiver.origin, signer, 'GET', `/deliveries/${packageId}`)
  await expect.poll(() => pushState(id), { timeout: 20_000 }).toEqual({ status: 'ready' })
  expect(await service.readImportPreview(id, bookCode, actor)).toEqual(
    await service.readImportPreview(browserId, bookCode, actor),
  )
  expect(await service.readContentImport(id, actor)).toMatchObject({
    method: 'push',
    pushKeyName: 'Preview source',
    status: 'ready',
  })
  expect(await service.readContentImports(actor, { page: 1 })).toMatchObject({
    records: expect.arrayContaining([
      expect.objectContaining({ id, method: 'push', pushKeyName: 'Preview source' }),
    ]),
  })
  const wrong = await sendArchive(signer, 'a'.repeat(64))
  await expect
    .poll(() => pushState(wrong), { timeout: 20_000 })
    .toEqual({
      status: 'failed',
      reason: 'hash_mismatch',
    })
  expect(await service.readImportPreview(wrong, bookCode, actor)).toBeNull()
  expect(await service.readContentImport(wrong, actor)).toMatchObject({
    status: 'failed',
    failureReason: expect.stringContaining('不完整或已损坏'),
  })
})

it('rejects unknown and revoked keys, invalid signatures and concurrent replay before changing a delivery', async () => {
  const signer = await registerPushSigner('Signature cases')
  const another = await registerPushSigner('Other source')
  const path = '/api/content-transfer/ping?probe=1'
  const create = '/api/content-transfer/deliveries'
  const sign = (fields: Partial<Parameters<typeof signatures.signPushRequest>[1]> = {}) =>
    signatures.signPushRequest(signer.key, {
      method: 'GET',
      path,
      target: receiver.origin,
      fingerprint: signer.fingerprint,
      body: '',
      ...fields,
    })
  const request = (
    options: { url?: string; headers?: HeadersInit; method?: 'GET' | 'POST'; body?: string } = {},
  ) =>
    fetch(receiver.origin + (options.url ?? path), {
      headers: options.headers ?? sign(),
      method: options.method ?? 'GET',
      body: options.body,
    })
  const rejection = async (response: Promise<Response>, status: number, code: string) => {
    const result = await response
    expect(result.status).toBe(status)
    expect(await result.json()).toEqual({ code })
  }
  await rejection(
    request({ headers: sign({ fingerprint: 'c'.repeat(64) }) }),
    401,
    'authentication',
  )
  await rejection(
    request({ headers: sign({ fingerprint: another.fingerprint }) }),
    401,
    'authentication',
  )
  await rejection(
    request({ headers: sign({ timestamp: Math.floor(Date.now() / 1000) - 301 }) }),
    401,
    'expired_signature',
  )
  await rejection(request({ headers: sign({ target: 'https://wrong.example' }) }), 400, 'target')
  await rejection(request({ url: '/api/content-transfer/ping?probe=2' }), 401, 'authentication')
  await rejection(request({ headers: sign({ method: 'POST' }) }), 401, 'authentication')
  await rejection(
    request({
      url: create,
      method: 'POST',
      body: '{}',
      headers: sign({ method: 'POST', path: create, body: '{"changed":true}' }),
    }),
    401,
    'authentication',
  )
  await rejection(request({ url: create, method: 'POST', body: 'a'.repeat(4097) }), 413, 'invalid')
  // A running import holds this lock for a whole wordbook.
  await sql.begin(async (tx) => {
    await tx`select id from admin_users where id=${actor.adminUserId} for share`
    expect((await request()).status).toBe(200)
  })
  const { publicKey } = (await settings.readReceiverKeys(actor)).find(
    ({ id }) => id === signer.id,
  ) ?? { publicKey: '' }
  await expect(
    settings.registerReceiverKey({ name: 'Duplicate', publicKey }, actor),
  ).rejects.toMatchObject({ code: 'key_exists' })
  await expect(
    settings.registerReceiverKey({ name: 'Broken', publicKey: 'not-a-key' }, actor),
  ).rejects.toMatchObject({ code: 'public_key' })
  const nonce = randomUUID()
  const headers = sign({ nonce })
  const concurrent = await Promise.all([request({ headers }), request({ headers })])
  expect(concurrent.map((result) => result.status).sort()).toEqual([200, 409])
  await rejection(request({ headers }), 409, 'replay')
  const entries =
    await sql`select nonce from content_transfer_push_nonces where key_id=${signer.id} and nonce=${nonce}`
  expect(entries).toHaveLength(1)
  expect(await settings.readReceiverKeys(actor)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: signer.id, lastUsedAt: expect.any(Date) }),
    ]),
  )

  const hostMismatch = await pushRoute.GET(
    new Request(`https://untrusted-host.example${path}`, {
      headers: { ...sign(), host: 'untrusted-host.example' },
    }),
    { params: Promise.resolve({ operation: ['ping'] }) },
  )
  expect(hostMismatch.status).toBe(200)
  const expiredNonce = randomUUID()
  await sql`insert into content_transfer_push_nonces(key_id,nonce,expires_at)
    values (${signer.id},${expiredNonce},now()-interval '1 second')`
  const retention = await runStorageCleanup({
    storage,
    transferRetentionDays: 3650,
    mediaRetentionDays: 3650,
  })
  expect(retention.pushNoncesDeleted).toBe(1)
  expect(
    await sql`select nonce from content_transfer_push_nonces where key_id=${signer.id} and nonce=${nonce}`,
  ).toHaveLength(1)

  const file = await stat(archive)
  const receipt = (await protocol.requestContentPush(
    receiver.origin,
    signer,
    'POST',
    '/deliveries',
    {
      filename: 'source.ctxa',
      size: file.size,
      sourceId: randomUUID(),
      sha256: await archiveSha256(archive),
    },
  )) as { packageId: string }
  const endpoint = `/deliveries/${receipt.packageId}`
  for (const [method, path, body] of [
    ['GET', endpoint, undefined],
    ['POST', `${endpoint}/part`, { part: 1 }],
    ['POST', `${endpoint}/complete`, undefined],
  ] as const) {
    await expect(
      protocol.requestContentPush(receiver.origin, another, method, path, body),
    ).rejects.toMatchObject({ code: 'not_found' })
  }
  expect(await service.readContentImport(receipt.packageId, actor)).toMatchObject({
    status: 'uploading',
  })
  for (const otherRoute of [`${endpoint}/confirm`, `${endpoint}/preview`, `${endpoint}/audio`]) {
    const url = `/api/content-transfer${otherRoute}`
    expect(
      (await request({ url, method: 'POST', headers: sign({ method: 'POST', path: url }) })).status,
    ).toBe(404)
  }
  // Signed headers cannot create a dashboard session, including for confirmation or audio.
  requestHeaders.mockResolvedValue(new Headers(sign()))
  await expect(confirmContentImportAction(receipt.packageId, randomUUID())).rejects.toMatchObject({
    digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
  })
  await expect(
    clipRoute.GET(
      new Request(
        `${receiver.origin}/dashboard/wordbooks/import/${receipt.packageId}/audio/${clipId}`,
      ),
      {
        params: Promise.resolve({ packageId: receipt.packageId, clipId }),
      },
    ),
  ).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' })
  await settings.revokeReceiverKey(signer.id, actor)
  await rejection(request(), 401, 'authentication')
  await expect(
    protocol.requestContentPush(receiver.origin, signer, 'GET', endpoint),
  ).rejects.toMatchObject({ code: 'authentication' })
})

it('pushes automatically after packing, keeps a download and allows a new delivery of that package', async () => {
  const encryption = process.env.PROVIDER_SECRET_ENCRYPTION_KEY
  vi.stubEnv('PROVIDER_SECRET_ENCRYPTION_KEY', undefined)
  try {
    await expect(settings.rotatePushKey(null, actor)).rejects.toMatchObject({ code: 'encryption' })
  } finally {
    vi.stubEnv('PROVIDER_SECRET_ENCRYPTION_KEY', encryption)
  }
  await settings.rotatePushKey(null, actor)
  const sender = await settings.readPushSettings(actor)
  if (!sender.sender) throw new Error('Missing sender key')
  const registered = await settings.registerReceiverKey(
    { name: 'Local dashboard', publicKey: sender.sender.publicKey },
    actor,
  )
  const target = await settings.addPushTarget(
    { name: 'Loopback target', origin: receiver.origin },
    actor,
  )
  await expect(settings.testPushTarget(target.id, actor)).resolves.toBeUndefined()
  const result = await exporter.startContentExport(
    {
      name: '推送命名包',
      wordbookIds: [bookId],
      statuses: ['draft'],
      audioSlots: [],
    },
    actor,
    target.id,
  )
  if ('error' in result) throw new Error(result.error)
  pushArtifacts.push(exportArtifact('test', result.packageId).directory)
  const waitForPush = () =>
    expect
      .poll(async () => (await pushes.readPushes(result.packageId, actor))[0]?.status, {
        timeout: 20_000,
      })
      .toBe('succeeded')
  await waitForPush()
  const [first] = await pushes.readPushes(result.packageId, actor)
  expect(first?.previewHref).toMatch(
    new RegExp(`^${receiver.origin}/dashboard/wordbooks/import/[a-f0-9-]+$`, 'u'),
  )
  const received = await service.readContentImports(actor, { page: 1, query: '推送命名' })
  expect(received.records).toMatchObject([{ filename: '推送命名包.ctxa' }])
  const download = await exporter.openContentExportDownload(result.packageId, actor)
  expect(download?.byteSize).toBeGreaterThan(0)
  if (!download) throw new Error('Missing download')
  await new Response(download.stream).arrayBuffer()
  await pushes.startContentPush(result.packageId, target.id, actor)
  await waitForPush()
  const deliveries = await pushes.readPushes(result.packageId, actor)
  expect(deliveries.map(({ status }) => status)).toEqual(['succeeded', 'succeeded'])
  expect(deliveries[0]?.previewHref).not.toBe(first?.previewHref)

  // Source-side failures are persisted as localized user messages without the remote response.
  await settings.revokeReceiverKey(registered.id, actor)
  await expect(settings.testPushTarget(target.id, actor)).rejects.toMatchObject({
    code: 'authentication',
  })
  await pushes.startContentPush(result.packageId, target.id, actor)
  await expect
    .poll(async () => (await pushes.readPushes(result.packageId, actor))[0], { timeout: 20_000 })
    .toMatchObject({ status: 'failed', failureReason: expect.stringContaining('不认可当前密钥') })
  vi.stubEnv('PROVIDER_SECRET_ENCRYPTION_KEY', undefined)
  try {
    const fallback = await exporter.openContentExportDownload(result.packageId, actor)
    expect(fallback?.byteSize).toBe(download.byteSize)
    if (fallback) await new Response(fallback.stream).arrayBuffer()
  } finally {
    vi.stubEnv('PROVIDER_SECRET_ENCRYPTION_KEY', encryption)
  }
  const { sender: current } = await settings.readPushSettings(actor)
  await settings.rotatePushKey(current?.fingerprint ?? null, actor)
  await settings.removePushTarget(target.id, actor)
  expect((await settings.readPushSettings(actor)).targets).toEqual([])
  const audits = await sql`select action from audit_logs where action like 'content_transfer.%'`
  expect(audits.map(({ action }) => action)).toEqual(
    expect.arrayContaining([
      'content_transfer.sender_key_created',
      'content_transfer.sender_key_rotated',
      'content_transfer.target_added',
      'content_transfer.target_removed',
      'content_transfer.receiver_key_registered',
      'content_transfer.receiver_key_revoked',
    ]),
  )
})

it('continues a killed push without re-sending the accepted part and keeps signing material private', async () => {
  if (!(await settings.readPushSettings(actor)).sender) await settings.rotatePushKey(null, actor)
  const signer = await settings.loadPushSigner('test')
  const dto = await settings.readPushSettings(actor)
  if (!dto.sender) throw new Error('Missing sender key')
  await settings.registerReceiverKey(
    { name: 'Recovery source', publicKey: dto.sender.publicKey },
    actor,
  )
  const target = await settings.addPushTarget(
    { name: 'Recovery target', origin: receiver.origin },
    actor,
  )
  const packageId = randomUUID()
  const artifact = exportArtifact('test', packageId)
  pushArtifacts.push(artifact.directory)
  await mkdir(artifact.directory, { recursive: true })
  // The index is JSON. Use legal trailing whitespace to create a two-part package with the same manifest and audio.
  const bytes = await readFile(archive)
  const headerSize = Buffer.byteLength('contexta-content-archive.v1\n')
  const indexSize = bytes.readUInt32BE(headerSize)
  const padding = Buffer.alloc(16 * 1024 * 1024, ' ')
  bytes.writeUInt32BE(indexSize + padding.length, headerSize)
  const indexEnd = headerSize + 4 + indexSize
  await writeFile(
    artifact.archive,
    Buffer.concat([bytes.subarray(0, indexEnd), padding, bytes.subarray(indexEnd)]),
  )
  const sha256 = await archiveSha256(artifact.archive)
  const { size } = await stat(artifact.archive)
  await sql`insert into content_transfer_packages (id,environment,direction,selection,wordbooks,requested_by_admin_user_id,sha256,byte_size)
    values (${packageId},'test','export','{"wordbookIds":[],"statuses":["draft"],"audioSlots":[]}','[]',${actor.adminUserId},${sha256},${size})`
  await sql`insert into content_transfer_runs (package_id,kind,status) values (${packageId},'pack','succeeded')`
  const { runId, deliveryId } = await database.transaction((tx) =>
    pushes.enqueueContentPush(tx, 'test', actor, packageId, target.id),
  )
  const before = fixture.putParts.length
  const started = receiver.pauseSecondPart()
  const args =
    process.env.NODE_ENV === 'production'
      ? ['dist/content-transfer/content-transfer/push-process.js']
      : ['--conditions=react-server', '--import', 'tsx', 'scripts/content-transfer/push-process.ts']
  const child = spawn(process.execPath, [...args, runId], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  const exited = once(child, 'exit')
  let logs = ''
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (chunk) => {
      logs += String(chunk)
    })
  try {
    const stopped = await Promise.race([
      started.then(() => 'paused'),
      exited.then(() => 'exited'),
      delay(12_000, 'timeout', { ref: false }),
    ])
    expect(stopped).toBe('paused')
    expect(fixture.putParts.slice(before)).toEqual([1])
    child.kill('SIGKILL')
    expect(await exited).toEqual([null, 'SIGKILL'])
  } finally {
    child.kill('SIGKILL')
    await exited
    receiver.resumeParts()
  }
  // Advance the lease beyond the same 60-second cutoff used after a Web restart.
  await sql`update content_transfer_runs set heartbeat_at=now()-interval '61 seconds' where id=${runId}`
  const interrupted = await exporter.readContentExport(packageId, actor)
  expect(interrupted?.pushes).toMatchObject([{ id: deliveryId, status: 'interrupted' }])
  await pushes.retryContentPush(packageId, deliveryId, actor)
  await expect
    .poll(async () => (await pushes.readPushes(packageId, actor))[0]?.status, {
      timeout: 20_000,
    })
    .toBe('succeeded')
  expect(fixture.putParts.slice(before)).toEqual([1, 2])
  for (const headers of fixture.partHeaders.slice(before)) {
    expect(Object.keys(headers).some((header) => header.startsWith('x-ctxa-'))).toBe(false)
    expect(headers.cookie).toBeUndefined()
    expect(headers.authorization).toBeUndefined()
  }

  const plaintext = signer.key.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  const [stored] = await sql`select encrypted_private_key, to_jsonb(sender)::text as row
    from content_transfer_sender_keys sender where environment='test'`
  if (!stored) throw new Error('Missing encrypted key')
  const audit =
    await sql`select to_jsonb(log)::text as row from audit_logs log where action like 'content_transfer.%'`
  const ping = await protocol.requestContentPush(receiver.origin, signer, 'GET', '/ping')
  for (const value of [
    stored.row,
    JSON.stringify(audit),
    JSON.stringify(dto),
    JSON.stringify(ping),
    logs,
  ]) {
    expect(value).not.toContain(plaintext)
    if (value !== stored.row) expect(value).not.toContain(stored.encrypted_private_key)
  }
  expect(stored.encrypted_private_key).toMatch(/^v1\./u)
  expect(() => decryptProviderApiKey(stored.encrypted_private_key)).toThrow()
  expect(receiver.errors).toEqual([])
})
