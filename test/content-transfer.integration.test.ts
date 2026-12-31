import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import { readContentMigrationArchive } from '../scripts/content-migration/archive'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
const packageIds: string[] = []
const wordbookId = randomUUID()
const wordId = randomUUID()
let temporary = ''
let adminEmail = ''
let actor: { adminUserId: string; role: 'admin' }
let service: typeof import('@/modules/content-transfer/service')

beforeAll(async () => {
  await mkdir(resolve('.local'), { recursive: true })
  temporary = await mkdtemp(resolve('.local/content-transfer-test-'))
  vi.stubEnv('APP_ENV', 'local')
  vi.stubEnv('OBJECT_STORAGE_BACKEND', 'local')
  vi.stubEnv('OBJECT_STORAGE_LOCAL_ROOT', resolve(temporary, 'media'))
  vi.stubEnv(
    'NODE_ENV',
    process.env.CONTEXTA_EXPORT_RUN_BUILT === '1' ? 'production' : 'development',
  )
  const [admin] = await sql<
    Array<{ id: string; email: string }>
  >`select id,email from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test administrator')
  actor = { adminUserId: admin.id, role: 'admin' }
  adminEmail = admin.email
  const purpose = await ensureTestLearningPurpose(sql)
  const theme = await createTestContentTheme(sql, admin.id)
  const input = validGenerationInput()
  await sql`insert into words (id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${wordId},${input.word.lemma},${input.word.lemma},${admin.id})`
  await sql`insert into wordbooks (id,code,name,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
    values (${wordbookId},${`export-${wordbookId}`},'导出测试词本',${purpose.id},${theme.themeId},'arch-book',${admin.id})`
  await sql`insert into wordbook_words (wordbook_id,word_id,position,created_by_admin_user_id)
    values (${wordbookId},${wordId},1,${admin.id})`
  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Missing generated content fixture')
  const { createManualWordRevision, loadRevisionContentPackage } = await import(
    '@/modules/content/revision-content-service'
  )
  const contentService = await import('@/modules/content/service')
  const { revisionId } = await createManualWordRevision(
    wordId,
    {
      purposeId: purpose.id,
      themeId: theme.themeId,
      modules: generated.package.modules,
    },
    actor,
  )
  await contentService.submitWordRevision(revisionId, undefined, actor)
  await contentService.approveWordRevision(revisionId, actor)
  const content = await loadRevisionContentPackage(revisionId)
  if (!content) throw new Error('Missing revision content fixture')
  const { expectedTtsCapability } = await import('@/modules/content/tts/batch-audio-selection')
  const [reading] = extractTtsSourceInputs({
    capability: expectedTtsCapability({ british: false, questionContext: false }),
    packageValue: content.packageValue,
    lemma: input.word.lemma,
  }).filter((item) => item.slotKey === 'card.reading')
  if (!reading) throw new Error('Missing reading fixture')
  const { getResourceStorageProvider } = await import('@/modules/object-storage')
  const { db } = await import('@/db/client')
  const storage = await getResourceStorageProvider('content', db)
  const bytes = createDeterministicFakeWav('export integration reading', 24_000)
  const objectKey = 'tts/export-test/reading.wav'
  const asset = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes,
    mimeType: 'audio/wav',
  })
  const jobId = randomUUID()
  const itemId = randomUUID()
  const assetId = randomUUID()
  await sql`insert into tts_import_jobs (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at)
    values (${jobId},'succeeded','local','transfer','exports/fixture.zip',${'a'.repeat(64)},'application/zip',1,${admin.id},now())`
  await sql`insert into tts_import_items (id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
    values (${itemId},${jobId},${randomUUID()},${revisionId},'card.reading',${reading.sourceTextHash},'succeeded')`
  await sql`insert into audio_assets (id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'local','media',${objectKey},${asset.sha256},'audio/wav',${asset.byteSize},500,'external_import',${itemId})`
  await sql`insert into revision_audio_bindings (word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id)
    values (${revisionId},'card.reading','card.reading',${reading.sourceTextHash},${assetId},${itemId})`
  service = await import('@/modules/content-transfer/service')
})

afterAll(async () => {
  const { exportArtifact } = await import('@/modules/content-transfer/artifacts')
  for (const id of packageIds)
    await rm(exportArtifact('local', id).directory, { recursive: true, force: true })
  if (temporary) await rm(temporary, { recursive: true, force: true })
  await sql.end()
  vi.unstubAllEnvs()
})

it('estimates selected content, packs after the initiating action returns and downloads the same importable archive twice', async () => {
  const selection = {
    wordbookIds: [wordbookId],
    statuses: ['approved'],
    audioSlots: ['word.pronunciation.us', 'card.reading'],
  }
  // Question audio is optional: a version that never asked for it is not missing any.
  const estimate = await service.getExportEstimate(
    { ...selection, audioSlots: [...selection.audioSlots, 'question.context'] },
    actor,
  )
  expect(estimate).toMatchObject({
    books: [{ id: wordbookId, wordCount: 1 }],
    wordCount: 1,
    audioCount: 1,
    missingAudio: [{ slot: 'word.pronunciation.us' }],
  })
  expect(estimate.estimatedBytes).toBeGreaterThan(0)

  const started = await service.startContentExport({ ...selection, name: ' 雅思第二批 ' }, actor)
  if ('error' in started) throw new Error(started.error)
  packageIds.push(started.packageId)
  // There is no open page or request. Only the standalone packer can advance this row.
  await expect
    .poll(
      async () => {
        const [run] =
          await sql`select status from content_transfer_runs where package_id=${started.packageId}`
        return run?.status
      },
      { timeout: 20_000 },
    )
    .toBe('succeeded')

  const record = await service.readContentExport(started.packageId, actor)
  expect(record).toMatchObject({
    progress: 100,
    status: 'succeeded',
    summary: { wordCount: 1, audioCount: 1 },
  })
  if (!record) throw new Error('Missing export record')
  expect(record.filename).toBe('雅思第二批.ctxa')
  const named = await service.readContentExports({ page: 1, query: '雅思第二' }, actor)
  expect(named.records.map(({ id }) => id)).toEqual([started.packageId])
  const listed = await service.readContentExports({ page: 1, status: 'succeeded' }, actor)
  expect(listed.total).toBeGreaterThanOrEqual(listed.records.length)
  expect(listed.records.map(({ id }) => id)).toContain(started.packageId)
  // A page past the end shows the last page instead of an empty list.
  const last = await service.readContentExports({ page: 9999, status: 'succeeded' }, actor)
  expect(last.page).toBe(Math.ceil(last.total / last.pageSize))
  expect(last.records.length).toBeGreaterThan(0)
  const auth = await import('@/modules/auth/service')
  const session = vi.spyOn(auth, 'getOptionalAdminSession').mockResolvedValue({
    user: {
      id: actor.adminUserId,
      role: 'admin',
      name: 'Integration administrator',
      email: adminEmail,
    },
    session: { id: 'export-test', expiresAt: new Date(Date.now() + 60_000) },
  })
  try {
    const { GET } = await import(
      '@/app/dashboard/(protected)/wordbooks/export/[packageId]/download/route'
    )
    const request = () =>
      GET(new Request('http://127.0.0.1/download'), { params: Promise.resolve(started) })
    const initial = await request()
    expect(initial.status).toBe(200)
    expect(initial.headers.get('Content-Disposition')).toContain(
      `filename*=UTF-8''${encodeURIComponent(record.filename)}`,
    )
    expect(initial.headers.get('Content-Length')).toBe(String(record.byteSize))
    const first = Buffer.from(await initial.arrayBuffer())
    const second = Buffer.from(await (await request()).arrayBuffer())
    expect(second).toEqual(first)
    const archive = resolve(temporary, 'download.ctxa')
    await writeFile(archive, first)
    const loaded = await readContentMigrationArchive(archive)
    expect(loaded.manifest.wordbooks.map(({ id }) => id)).toEqual([wordbookId])
    const asset = loaded.manifest.revisions[0]?.audio[0]?.asset
    if (!asset) throw new Error('Missing packed audio')
    const { inspectMp3Media } = await import('@/modules/content/tts/audio-validation')
    expect(inspectMp3Media(await loaded.readObject(asset.objectKey)).maxBitrateKbps).toBe(48)
    const { importContentMigrationPackage } = await import(
      '../scripts/content-migration/import-package'
    )
    const { FakeObjectStorageProvider } = await import('@/modules/object-storage')
    const { db } = await import('@/db/client')
    const imported = await importContentMigrationPackage({
      database: db,
      package: loaded,
      adminEmail,
      storage: new FakeObjectStorageProvider(),
      dryRun: true,
    })
    expect(imported.revisions.matched).toBe(1)
    expect(await service.readContentExport(started.packageId, actor)).toMatchObject({
      deliveries: [{ status: 'succeeded' }, { status: 'succeeded' }],
    })
    expect(
      await sql`select kind from content_transfer_runs where package_id=${started.packageId}`,
    ).toEqual([{ kind: 'pack' }])
    expect(
      await sql`select action from audit_logs where target_id=${started.packageId} order by created_at`,
    ).toEqual([
      { action: 'content_transfer.export_started' },
      { action: 'content_transfer.download_started' },
      { action: 'content_transfer.download_started' },
    ])
  } finally {
    session.mockRestore()
  }
})

it('uses the package name as its file name and rejects names a file cannot have', async () => {
  const { exportPackageFilename, exportSelectionSchema, packageNameFromFilename } = await import(
    '@/modules/content-transfer/contracts'
  )
  const id = randomUUID()
  expect(packageNameFromFilename(exportPackageFilename(id, '雅思第二批'))).toBe('雅思第二批')
  expect(packageNameFromFilename(exportPackageFilename(id))).toBeNull()
  const parse = (name: string) =>
    exportSelectionSchema.safeParse({
      wordbookIds: [wordbookId],
      statuses: ['draft'],
      audioSlots: [],
      name,
    })
  expect(parse('  ').data?.name).toBeUndefined()
  for (const name of ['a/b', 'a\\b', 'a"b', 'a\nb', '长'.repeat(61)])
    expect(parse(name).success).toBe(false)
})

it('refuses a selection whose text exceeds what one package can hold', async () => {
  const contracts = await import('@/modules/content-transfer/contracts')
  const selection = { wordbookIds: [wordbookId], statuses: ['approved'], audioSlots: [] }
  const { indexBytes } = await service.getExportEstimate(selection, actor)
  expect(indexBytes).toBeGreaterThan(0)
  expect(contracts.exportLimitIssue(indexBytes)).toBeNull()
  expect(contracts.exportLimitIssue(contracts.exportIndexLimitBytes * 1.031)).toContain('约 4%')
  await sql`update revision_content_modules
    set payload = payload || jsonb_build_object('padding', repeat('x', 60000000))
    where module_type='lexical' and word_revision_id in (select id from word_revisions where word_id=${wordId})`
  try {
    expect(await service.startContentExport(selection, actor)).toEqual({
      error: expect.stringContaining('请减少词本'),
    })
  } finally {
    await sql`update revision_content_modules set payload = payload - 'padding'
      where module_type='lexical' and word_revision_id in (select id from word_revisions where word_id=${wordId})`
  }
})

it.each(['pending', 'running'] as const)(
  'marks an expired %s export interrupted without cancelling a fresh lease',
  async (status) => {
    const expired = randomUUID()
    const fresh = randomUUID()
    packageIds.push(expired, fresh)
    await sql`insert into content_transfer_packages (id,environment,direction,requested_by_admin_user_id,selection,wordbooks)
    values (${expired},'local','export',${actor.adminUserId},'{}','[]'),
      (${fresh},'local','export',${actor.adminUserId},'{}','[]')`
    await sql`insert into content_transfer_runs (package_id,kind,status,heartbeat_at)
    values (${expired},'pack',${status},now()-interval '61 seconds'), (${fresh},'pack',${status},now())`
    const oldRecord = await service.readContentExport(expired, actor)
    expect(oldRecord).toMatchObject({
      status: 'interrupted',
      failureReason: '打包已中断，请重新开始。',
    })
    expect(await service.readContentExport(fresh, actor)).toMatchObject({ status })
  },
)

it('closes downloads that Web left unfinished when it starts again', async () => {
  const packageId = randomUUID()
  packageIds.push(packageId)
  await sql`insert into content_transfer_packages (id,environment,direction,requested_by_admin_user_id,selection,wordbooks)
    values (${packageId},'local','export',${actor.adminUserId},'{}','[]')`
  await sql`insert into content_transfer_deliveries (package_id,method,status,requested_by_admin_user_id)
    values (${packageId},'download','running',${actor.adminUserId})`
  const { reconcileExportsAtStartup } = await import('@/modules/content-transfer/repository')
  await reconcileExportsAtStartup('local')
  expect(
    await sql`select status from content_transfer_deliveries where package_id=${packageId}`,
  ).toEqual([{ status: 'failed' }])
})
