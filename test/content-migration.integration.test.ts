import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { validateAudioMedia } from '@/modules/content/tts/audio-validation'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { FakeObjectStorageProvider } from '@/modules/object-storage/fake-provider'
import { sha256Bytes } from '@/modules/object-storage/provider'
import {
  loadContentMigrationArchive,
  writeContentMigrationArchive,
} from '../scripts/content-migration/archive'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'
import { readWordPronunciationUpgradeSql } from './fixtures/word-pronunciation-upgrade'

process.env.BETTER_AUTH_SECRET ??= 'content-migration-tests-secret-at-least-32-chars'
const sql = postgres(process.env.DATABASE_URL ?? '', { max: 1, onnotice: () => {} })
const storage = new FakeObjectStorageProvider()
const slotKey = 'card.reading' as const
let readingHash = ''
let directory = ''
let admin: { id: string; email: string }
let actor: { adminUserId: string; role: 'admin'; requestId: string }
let wordId = ''
let lemma = ''
type LoadedPackage = Awaited<ReturnType<ExchangePackage['loadContentMigrationPackage']>>
type ExportSummary = Awaited<ReturnType<Exchange['exportContentMigrationPackage']>>
/** Exported once from the source content; each test imports its own copy. */
let source: LoadedPackage
let textOnlySource: { summary: ExportSummary; loaded: LoadedPackage }

function copyOf(
  loaded: LoadedPackage,
  edit: (manifest: LoadedPackage['manifest']) => void = () => {},
) {
  const manifest = structuredClone(loaded.manifest)
  edit(manifest)
  return { ...loaded, manifest }
}

type Exchange = typeof import('../scripts/content-migration/export-package')
type Importer = typeof import('../scripts/content-migration/import-package')
type ExchangePackage = typeof import('../scripts/content-migration/package')
let exchange: Exchange
let importer: Importer
let exchangePackage: ExchangePackage

async function database() {
  return (await import('@/db/client')).db
}

/** Removes content rows of the word (or only the given revisions) to shape the target. */
async function clearWordContent(revisionIds?: string[]) {
  const revisions = revisionIds
    ? sql`select id from word_revisions where id in ${sql(revisionIds)}`
    : sql`select id from word_revisions where word_id=${wordId}`
  await sql`delete from tts_job_items where word_revision_id in (${revisions})`
  await sql`delete from revision_audio_bindings where word_revision_id in (${revisions})`
  await sql`delete from tts_import_items where word_revision_id in (${revisions})`
  await sql`delete from question_options where question_revision_id in
    (select id from question_revisions where word_revision_id in (${revisions}))`
  await sql`delete from question_revisions where word_revision_id in (${revisions})`
  await sql`delete from word_revision_contexts where word_revision_id in (${revisions})`
  await sql`delete from word_examples where word_sense_id in
    (select id from word_senses where word_revision_id in (${revisions}))`
  await sql`delete from word_senses where word_revision_id in (${revisions})`
  await sql`delete from word_revision_generated_contents where word_revision_id in (${revisions})`
  await sql`delete from revision_content_modules where word_revision_id in (${revisions})`
  await sql`delete from content_quality_reports where word_revision_id in (${revisions})`
  await sql`delete from word_revisions where id in (${revisions})`
}

async function exportPackage(
  name: string,
  options: {
    skipAudio?: boolean
    audioFormat?: 'original' | 'mp3'
    skipMissingAudio?: boolean
    statuses?: Array<'draft' | 'in_review' | 'approved'>
  } = {},
) {
  const outputDirectory = join(directory, name)
  const summary = await exchange.exportContentMigrationPackage({
    database: await database(),
    outputDirectory,
    sourceEnvironment: 'test',
    storage,
    lemmas: [lemma],
    statuses: ['approved'],
    ...options,
  })
  return { summary, loaded: await exchangePackage.loadContentMigrationPackage(outputDirectory) }
}

async function runImport(
  loaded: LoadedPackage,
  options: { audioOnly?: boolean; dryRun?: boolean; forceWords?: string[] } = {},
) {
  return importer.importContentMigrationPackage({
    database: await database(),
    package: loaded,
    adminEmail: admin.email,
    storage,
    ...options,
  })
}

async function currentRevision() {
  const [row] = await sql<
    Array<{
      id: string
      status: string
      submitted_by: string | null
      approved_by: string | null
      revision_number: number
      content_hash: string | null
    }>
  >`select id,status,submitted_by_admin_user_id as submitted_by,
      approved_by_admin_user_id as approved_by,revision_number,content_hash
    from word_revisions where word_id=${wordId} order by revision_number desc limit 1`
  if (!row) throw new Error('Expected an imported revision')
  return row
}

async function queueAudioSlot(
  revisionId: string,
  slot = { slotKey: 'card.reading', slotInstanceKey: 'card.reading', sourceTextHash: readingHash },
) {
  const jobId = randomUUID()
  const itemId = randomUUID()
  const capability = {
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [{ slotKey: slot.slotKey, language: 'en', accent: 'american' }],
    autoGenerateByDefault: false,
  }
  await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,requested_by_admin_user_id)
    values (${jobId},'manual','pending',${sql.json(defaultFakeTtsExecutionSnapshot)},${admin.id})`
  await sql`insert into tts_job_items
    (id,tts_job_id,word_revision_id,position,slot_key,slot_instance_key,source_text,
      source_text_hash,capability_hash,capability_snapshot,language,accent,status)
    values (${itemId},${jobId},${revisionId},1,${slot.slotKey},${slot.slotInstanceKey},${lemma},
      ${slot.sourceTextHash},${stableGenerationHash(capability)},
      ${sql.json(capability)},'en','american','pending')`
  return { jobId, itemId }
}

beforeAll(async () => {
  exchange = await import('../scripts/content-migration/export-package')
  importer = await import('../scripts/content-migration/import-package')
  exchangePackage = await import('../scripts/content-migration/package')
  directory = await mkdtemp(join(tmpdir(), 'contexta-content-migration-'))
  const [row] = await sql<Array<{ id: string; email: string }>>`
    select id,email from admin_users where role='admin' limit 1`
  if (!row) throw new Error('Missing test administrator')
  admin = row
  actor = { adminUserId: admin.id, role: 'admin', requestId: randomUUID() }

  // ADR 0113: migrated content and its theme reference no content source.
  const { themeId } = await createTestContentTheme(sql, admin.id)
  const purpose = await ensureTestLearningPurpose(sql)
  const input = validGenerationInput()
  lemma = input.word.lemma
  const [word] = await sql<Array<{ id: string }>>`
    insert into words (lemma,normalized_lemma,created_by_admin_user_id)
    values (${lemma},${lemma},${admin.id}) returning id`
  if (!word) throw new Error('Missing word fixture')
  wordId = word.id

  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Expected generated package fixture')
  const revisionContent = await import('@/modules/content/revision-content-service')
  const content = await import('@/modules/content/service')
  const { revisionId } = await revisionContent.createManualWordRevision(
    wordId,
    { themeId, purposeId: purpose.id, modules: generated.package.modules },
    actor,
  )
  await content.submitWordRevision(revisionId, undefined, actor)
  await content.approveWordRevision(revisionId, actor)

  const contentPackage = await revisionContent.loadRevisionContentPackage(revisionId)
  if (!contentPackage) throw new Error('Missing content package')
  const { extractTtsSourceInputs } = await import('@/modules/content/tts/source-inputs')
  const { expectedTtsCapability } = await import('@/modules/content/tts/batch-audio-selection')
  readingHash =
    extractTtsSourceInputs({
      capability: expectedTtsCapability({ british: false, questionContext: false }),
      packageValue: contentPackage.packageValue,
      lemma,
    }).find((item) => item.slotKey === slotKey)?.sourceTextHash ?? ''
  // One bound reading slot, stored where the export reads it.
  const bytes = encodeWavToMp3(createDeterministicFakeWav(`audio:${lemma}`, 24_000))
  const objectKey = `audio/test/${randomUUID()}.mp3`
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes,
    mimeType: 'audio/mpeg',
  })
  const assetId = randomUUID()
  await sql`insert into audio_assets
    (id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
    values (${assetId},'fake','media',${objectKey},${stored.sha256},'audio/mpeg',${bytes.byteLength},
      ${validateAudioMedia({ bytes, mimeType: 'audio/mpeg' }).durationMs},'external_import',${randomUUID()})`
  // Local audio arrives through an import, which is also what the binding records as its source.
  const importJobId = randomUUID()
  const importItemId = randomUUID()
  await sql`insert into tts_import_jobs
    (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,
      requested_by_admin_user_id,available_at)
    values (${importJobId},'succeeded','fake','transfer',${`imports/${importJobId}.zip`},
      ${'c'.repeat(64)},'application/zip',1,${admin.id},now())`
  await sql`insert into tts_import_items
    (id,tts_import_job_id,manifest_item_id,word_revision_id,slot_instance_key,source_text_hash,status)
    values (${importItemId},${importJobId},${randomUUID()},${revisionId},${slotKey},
      ${readingHash},'succeeded')`
  await sql`insert into revision_audio_bindings
    (word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_import_item_id)
    values (${revisionId},${slotKey},${slotKey},${readingHash},${assetId},${importItemId})`

  source = (await exportPackage('full')).loaded
  textOnlySource = await exportPackage('text-only', { skipAudio: true })
}, 60_000)

afterAll(async () => {
  await sql.end()
  if (directory) await rm(directory, { recursive: true, force: true })
})

it('exports text only when audio is skipped', () => {
  expect(textOnlySource.summary).toMatchObject({ revisions: 1, audioObjects: 0 })
  expect(textOnlySource.loaded.manifest.revisions[0]?.audio).toEqual([])
  expect(source.manifest.revisions[0]?.audio).toHaveLength(1)
})

it('exports MP3 packages with converted facts and unchanged MP3 bytes while original preserves WAV', async () => {
  const audio = source.manifest.revisions[0]?.audio[0]
  if (!audio) throw new Error('Missing audio fixture')
  const wav = createDeterministicFakeWav('export-wav', 24_000)
  const objectKey = `audio/test/${randomUUID()}.wav`
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    bytes: wav,
    mimeType: 'audio/wav',
  })
  const wavDuration = validateAudioMedia({ bytes: wav, mimeType: 'audio/wav' }).durationMs
  try {
    await sql`update audio_assets set object_key=${objectKey},sha256=${stored.sha256},mime_type='audio/wav',byte_size=${wav.byteLength},duration_ms=${wavDuration} where id=${audio.asset.id}`
    const original = await exportPackage('wav-original')
    const explicit = await exportPackage('wav-explicit-original', { audioFormat: 'original' })
    expect(original.loaded.manifest.revisions[0]?.audio[0]?.asset).toEqual(
      explicit.loaded.manifest.revisions[0]?.audio[0]?.asset,
    )
    expect(original.loaded.manifest.revisions[0]?.audio[0]?.asset).toMatchObject({
      objectKey,
      mimeType: 'audio/wav',
      sha256: stored.sha256,
      byteSize: wav.byteLength,
      durationMs: wavDuration,
    })
    expect(await original.loaded.readObject(objectKey)).toEqual(new Uint8Array(wav))
    const converted = await exportPackage('wav-mp3', { audioFormat: 'mp3' })
    const expected = encodeWavToMp3(wav)
    const asset = converted.loaded.manifest.revisions[0]?.audio[0]?.asset
    expect(asset).toMatchObject({
      mimeType: 'audio/mpeg',
      sha256: sha256Bytes(expected),
      byteSize: expected.byteLength,
      durationMs: validateAudioMedia({ bytes: expected, mimeType: 'audio/mpeg' }).durationMs,
    })
    expect(converted.summary.audioConversion).toEqual({
      transcoded: 1,
      copied: 0,
      bytesBefore: wav.byteLength,
      bytesAfter: expected.byteLength,
    })
    expect(await converted.loaded.readObject(asset?.objectKey ?? '')).toEqual(
      new Uint8Array(expected),
    )
    expect(await sql`select mime_type,sha256 from audio_assets where id=${audio.asset.id}`).toEqual(
      [{ mime_type: 'audio/wav', sha256: stored.sha256 }],
    )

    // Missing-object skipping does not hide an unsupported WAV/encoding error.
    const unsupported = createDeterministicFakeWav('unsupported-export', 8_000)
    const badKey = `audio/test/${randomUUID()}.wav`
    const bad = await storage.putImmutable({
      bucketRole: 'media',
      objectKey: badKey,
      bytes: unsupported,
      mimeType: 'audio/wav',
    })
    await sql`update audio_assets set object_key=${badKey},sha256=${bad.sha256},byte_size=${unsupported.byteLength} where id=${audio.asset.id}`
    await expect(
      exportPackage('bad-wav', { audioFormat: 'mp3', skipMissingAudio: true }),
    ).rejects.toThrow(`${badKey} (WAV_SAMPLE_RATE_UNSUPPORTED)`)
    const missingKey = `audio/test/${randomUUID()}.wav`
    await sql`update audio_assets set object_key=${missingKey} where id=${audio.asset.id}`
    await expect(exportPackage('missing-wav', { audioFormat: 'mp3' })).rejects.toThrow(missingKey)
    const skipped = await exportPackage('skipped-wav', {
      audioFormat: 'mp3',
      skipMissingAudio: true,
    })
    expect(skipped.summary).toMatchObject({
      audioObjects: 0,
      missingAudio: [expect.stringContaining(missingKey)],
    })
  } finally {
    await sql`update audio_assets set object_key=${audio.asset.objectKey},sha256=${audio.asset.sha256},mime_type='audio/mpeg',byte_size=${audio.asset.byteSize},duration_ms=${Number(audio.asset.durationMs)} where id=${audio.asset.id}`
  }
  const copied = await exportPackage('mp3-copy', { audioFormat: 'mp3' })
  const originalBytes = await source.readObject(audio.asset.objectKey)
  expect(copied.loaded.manifest.revisions[0]?.audio[0]?.asset).toEqual(audio.asset)
  expect(await copied.loaded.readObject(audio.asset.objectKey)).toEqual(originalBytes)
  expect(copied.summary.audioConversion).toEqual({
    transcoded: 0,
    copied: 1,
    bytesBefore: originalBytes.byteLength,
    bytesAfter: originalBytes.byteLength,
  })
})

it('promotes a legacy WAV archive through the shared importer as MP3 and deduplicates the encoded bytes', async () => {
  await clearWordContent()
  const wav = createDeterministicFakeWav('legacy-promotion', 24_000)
  const mp3 = encodeWavToMp3(wav)
  const sha256 = sha256Bytes(mp3)
  const loaded = copyOf(source, (manifest) => {
    manifest.sourceEnvironment = 'staging'
    for (const entry of manifest.revisions)
      for (const audio of entry.audio)
        Object.assign(audio.asset, {
          id: randomUUID(),
          objectKey: `legacy/${randomUUID()}.wav`,
          mimeType: 'audio/wav',
          sha256: sha256Bytes(wav),
          byteSize: wav.byteLength,
          durationMs: validateAudioMedia({ bytes: wav, mimeType: 'audio/wav' }).durationMs,
        })
  })
  const packageDirectory = join(directory, 'legacy-promotion')
  const audio = loaded.manifest.revisions[0]?.audio[0]
  if (!audio) throw new Error('Missing legacy audio')
  await exchangePackage.writeContentMigrationObject(packageDirectory, audio.asset.objectKey, wav)
  await exchangePackage.writeContentMigrationManifest(packageDirectory, loaded.manifest)
  const archive = join(directory, 'legacy.ctxa')
  await writeContentMigrationArchive(packageDirectory, archive)
  const archived = await loadContentMigrationArchive(archive)
  const put = vi.spyOn(storage, 'putImmutable')
  try {
    const dryRun = await runImport(archived, { dryRun: true })
    expect(dryRun.audio).toMatchObject({ bound: 1, objectsWritten: 0, assetsReused: 0 })
    expect(put).not.toHaveBeenCalled()
    const report = await runImport(archived)
    expect(report.audio).toMatchObject({ bound: 1, objectsWritten: 1, assetsReused: 0 })
    const [asset] =
      await sql`select id,object_key,mime_type,sha256,byte_size,duration_ms from audio_assets where sha256=${sha256}`
    expect(asset).toMatchObject({
      object_key: `tts/import/${sha256}.mp3`,
      mime_type: 'audio/mpeg',
      sha256,
      byte_size: mp3.byteLength,
      duration_ms: validateAudioMedia({ bytes: mp3, mimeType: 'audio/mpeg' }).durationMs,
    })
    expect(
      (await storage.getObject({ bucketRole: 'media', objectKey: asset?.object_key })).bytes,
    ).toEqual(new Uint8Array(mp3))
    expect(put.mock.calls.filter(([input]) => input.bucketRole === 'media')).toHaveLength(1)
    expect(
      await sql`select media_object_key,media_sha256 from tts_import_items where tts_import_job_id=${report.ttsImportJobId}`,
    ).toEqual([{ media_object_key: asset?.object_key, media_sha256: sha256 }])
    await clearWordContent()
    put.mockClear()
    const again = await runImport(archived)
    expect(again.audio).toMatchObject({ bound: 1, objectsWritten: 0, assetsReused: 1 })
    expect(put.mock.calls.filter(([input]) => input.bucketRole === 'media')).toHaveLength(0)
  } finally {
    put.mockRestore()
  }
})

it('imports approved content for review again and binds its audio', async () => {
  expect(source.manifest.revisions[0]?.revision.status).toBe('approved')
  await clearWordContent()

  const report = await runImport(copyOf(source))
  expect(report.revisions).toEqual({ inserted: 1, updated: 0, matched: 0, skippedChanged: 0 })
  expect(report.review).toEqual({ inReview: 1, keptDraft: [] })
  expect(report.audio).toMatchObject({ bound: 1, sourceChanged: 0 })
  const revision = await currentRevision()
  expect(revision).toMatchObject({
    status: 'in_review',
    submitted_by: admin.id,
    approved_by: null,
  })
  const questions = await sql`select distinct status, approved_at from question_revisions
    where word_revision_id=${revision.id}`
  expect(questions).toEqual([{ status: 'in_review', approved_at: null }])

  // Manual and migrated revisions share the same expected slots.
  const { loadTtsDeliveryReadiness } = await import('@/modules/content/tts/delivery-readiness')
  const delivery = (await loadTtsDeliveryReadiness([revision.id], await database(), storage)).get(
    revision.id,
  )
  expect(delivery?.ready).toBe(false)
  expect(delivery?.items).toContainEqual(
    expect.objectContaining({ slotKey, audioAssetId: expect.any(String), reason: null }),
  )
})

it('keeps content that fails the submission checks as a draft', async () => {
  await clearWordContent()
  const broken = copyOf(source, (manifest) => {
    for (const entry of manifest.revisions) entry.revision.contentHash = 'f'.repeat(64)
  })

  const report = await runImport(broken)
  expect(report.review.inReview).toBe(0)
  expect(report.review.keptDraft).toEqual([expect.stringContaining('content_hash_mismatch')])
  expect(await currentRevision()).toMatchObject({ status: 'draft', submitted_by: null })
})

it('fills empty slots of matching revisions and cancels their queued audio', async () => {
  // The target already holds the text (imported without audio) and waits on its speech service.
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const target = await currentRevision()
  const jobId = randomUUID()
  const itemId = randomUUID()
  await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,last_error,requested_by_admin_user_id)
    values (${jobId},'manual','pending',${sql.json(defaultFakeTtsExecutionSnapshot)},
      '等待语音服务恢复',${admin.id})`
  const capability = {
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [{ slotKey, language: 'en', accent: 'american' }],
    autoGenerateByDefault: false,
  }
  await sql`insert into tts_job_items
    (id,tts_job_id,word_revision_id,position,slot_key,slot_instance_key,source_text,
      source_text_hash,capability_hash,capability_snapshot,language,accent,status)
    values (${itemId},${jobId},${target.id},1,${slotKey},${slotKey},${lemma},
      ${readingHash},${'a'.repeat(64)},${sql.json(capability)},'en','american','pending')`

  // A revision the target does not hold is reported, never inserted.
  const withStranger = copyOf(source, (manifest) => {
    const stranger = structuredClone(manifest.revisions[0])
    if (!stranger) throw new Error('Expected an exported revision')
    stranger.revision.contentHash = 'e'.repeat(64)
    manifest.revisions.push(stranger)
  })

  const report = await runImport(withStranger, { audioOnly: true })
  expect(report).toMatchObject({
    audioOnly: true,
    words: { inserted: 0, matched: 1 },
    wordbooks: { inserted: 0, matched: 0 },
    revisions: { inserted: 0, matched: 1 },
    audio: { bound: 1, filled: 1, unchanged: 0, replaced: 0 },
    queuedAudio: { cancelledItems: 1, closedJobs: 1, leftRunning: 0 },
  })
  expect(report.conflicts).toEqual([expect.stringContaining('没有内容相同的版本')])
  expect(
    await sql`select count(*)::int as count from word_revisions where word_id=${wordId}`,
  ).toEqual([{ count: 1 }])
  expect(await sql`select status,error_code from tts_job_items where id=${itemId}`).toEqual([
    { status: 'cancelled', error_code: 'CONTENT_MIGRATED' },
  ])
  expect(await sql`select status from tts_jobs where id=${jobId}`).toEqual([
    { status: 'cancelled' },
  ])

  // A second run finds the slot filled and changes nothing.
  const again = await runImport(copyOf(source), { audioOnly: true })
  expect(again.audio).toMatchObject({ bound: 0, unchanged: 1 })
})

it.each([false, true])(
  'cancels backed-off retryable items after filling audio (audioOnly=%s)',
  async (audioOnly) => {
    await clearWordContent()
    await runImport(copyOf(textOnlySource.loaded))
    const target = await currentRevision()
    const { jobId, itemId } = await queueAudioSlot(target.id)
    const { claimNextTtsJob, failTtsJobItem, completeTtsJob } = await import(
      '@/modules/content/tts/repository'
    )
    const claim = await claimNextTtsJob('migration-retry-test', new Date(Date.now() + 1000))
    expect(claim?.jobId).toBe(jobId)
    if (!claim) throw new Error('Expected a queued pronunciation job')
    expect(
      await failTtsJobItem(claim, itemId, {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Provider is temporarily unavailable',
        retryable: true,
      }),
    ).toBe(true)
    expect(await completeTtsJob(claim)).toBe('rescheduled')
    expect(await sql`select status from tts_jobs where id=${jobId}`).toEqual([
      { status: 'pending' },
    ])
    expect(await sql`select status,error_retryable from tts_job_items where id=${itemId}`).toEqual([
      { status: 'failed', error_retryable: true },
    ])

    const report = await runImport(copyOf(source), { audioOnly })
    expect(report.audio.bound).toBe(1)
    expect(report.queuedAudio).toEqual({ cancelledItems: 1, closedJobs: 1, leftRunning: 0 })
    expect(
      await sql`select status,error_code,error_retryable,completed_at is not null as completed
        from tts_job_items where id=${itemId}`,
    ).toEqual([
      {
        status: 'cancelled',
        error_code: 'CONTENT_MIGRATED',
        error_retryable: false,
        completed: true,
      },
    ])
    expect(
      await sql`select status,completed_at is not null as completed from tts_jobs where id=${jobId}`,
    ).toEqual([{ status: 'cancelled', completed: true }])
    expect(await claimNextTtsJob('migration-retry-test', new Date(Date.now() + 60_000))).toBeNull()
  },
)

it.each([
  { jobStatus: 'pending', retryable: false, leftRunning: 0 },
  { jobStatus: 'running', retryable: true, leftRunning: 1 },
])(
  'preserves failed items when job=$jobStatus and retryable=$retryable',
  async ({ jobStatus, retryable, leftRunning }) => {
    await clearWordContent()
    await runImport(copyOf(textOnlySource.loaded))
    const target = await currentRevision()
    const { jobId, itemId } = await queueAudioSlot(target.id)
    await sql`update tts_job_items set status='failed',error_retryable=${retryable},
      error_code='ORIGINAL_FAILURE' where id=${itemId}`
    await sql`update tts_jobs set status=${jobStatus} where id=${jobId}`

    const report = await runImport(copyOf(source), { audioOnly: true })
    expect(report.audio.bound).toBe(1)
    expect(report.queuedAudio).toEqual({ cancelledItems: 0, closedJobs: 0, leftRunning })
    expect(
      await sql`select status,error_code,error_retryable from tts_job_items where id=${itemId}`,
    ).toEqual([{ status: 'failed', error_code: 'ORIGINAL_FAILURE', error_retryable: retryable }])
    expect(await sql`select status from tts_jobs where id=${jobId}`).toEqual([
      { status: jobStatus },
    ])
  },
)

it('refuses audio whose text no longer matches the target content', async () => {
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const changed = copyOf(source, (manifest) => {
    for (const entry of manifest.revisions)
      for (const audio of entry.audio) audio.binding.sourceTextHash = 'd'.repeat(64)
  })

  const report = await runImport(changed, { audioOnly: true })
  expect(report.audio).toMatchObject({ bound: 0, sourceChanged: 1 })
  expect(
    await sql`select count(*)::int as count from revision_audio_bindings b
      join word_revisions r on r.id=b.word_revision_id where r.word_id=${wordId}`,
  ).toEqual([{ count: 0 }])
})

/** Capture SQL statement shapes without logging credentials or payload parameters. */
async function measuredImport(loaded: LoadedPackage) {
  const queries: string[] = []
  const connection = postgres(process.env.DATABASE_URL ?? '', {
    max: 1,
    debug: (_connection, query) => queries.push(query),
  })
  try {
    const report = await importer.importContentMigrationPackage({
      database: drizzle(connection, { schema }),
      package: loaded,
      adminEmail: admin.email,
      storage,
    })
    return { report, queries }
  } finally {
    await connection.end()
  }
}

it('batches word and membership writes while preserving ID preference, archived rows and ordering', async () => {
  const suffix = randomUUID()
  const idPreferred = randomUUID()
  const naturalPreferred = randomUUID()
  const existingMemberId = randomUUID()
  const existingBookId = randomUUID()
  const packageBookId = randomUUID()
  const template = source.manifest.revisions[0]
  if (!template) throw new Error('Missing source revision')
  await sql`insert into words (id,lemma,normalized_lemma,created_by_admin_user_id,archived_at)
    values (${idPreferred},${`id-${suffix}`},${`id-${suffix}`},${admin.id},null),
      (${naturalPreferred},${`natural-${suffix}`},${`natural-${suffix}`},${admin.id},now())`
  await sql`insert into wordbooks (id,code,name,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
    values (${existingBookId},${suffix},'Existing book',${template.revision.purposeId},
      ${template.revision.themeId},'arch-book',${admin.id})`
  await sql`insert into wordbook_words
    (id,wordbook_id,word_id,position,archived_at,created_by_admin_user_id)
    values (${existingMemberId},${existingBookId},${naturalPreferred},1000,now(),${admin.id})`

  const loaded = copyOf(textOnlySource.loaded, (manifest) => {
    manifest.revisions = []
    manifest.words = Array.from({ length: 501 }, (_, index) => ({
      id: randomUUID(),
      lemma: `bulk-${suffix}-${index}`,
      normalizedLemma: `bulk-${suffix}-${index}`,
    }))
    // Both ID and lemma match different target rows: ID wins and neither row is updated.
    manifest.words.push({
      id: idPreferred,
      lemma: 'Ignored rename',
      normalizedLemma: `natural-${suffix}`,
    })
    const aliasId = randomUUID()
    manifest.words.push({ id: aliasId, normalizedLemma: `natural-${suffix}` })
    // A natural-key alias of a word inserted in this very import also resolves without a write.
    const first = manifest.words[0]
    if (!first) throw new Error('Missing first word')
    const duplicateId = randomUUID()
    manifest.words.push({ id: duplicateId, normalizedLemma: first.normalizedLemma })
    manifest.wordbooks = [
      {
        id: packageBookId,
        code: suffix,
        purposeId: template.revision.purposeId,
        themeId: template.revision.themeId,
      },
    ]
    manifest.wordbookWords = manifest.words.map((word, index) => ({
      id: index === 0 ? existingMemberId : randomUUID(),
      wordbookId: packageBookId,
      wordId: word.id,
      position: 1000,
    }))
    // An ID reused inside the package must be reassigned after the first new member takes it.
    if (manifest.wordbookWords[1] && manifest.wordbookWords[2])
      manifest.wordbookWords[2].id = manifest.wordbookWords[1].id
  })
  const { report, queries } = await measuredImport(loaded)
  expect(report.words).toEqual({ inserted: 501, matched: 3 })
  expect(report.wordbooks).toEqual({ inserted: 0, matched: 1 })
  expect(report.wordbookWords).toEqual({ inserted: 502, matched: 2 })
  expect(queries.filter((query) => query.startsWith('insert into "words"'))).toHaveLength(2)
  expect(queries.filter((query) => query.startsWith('insert into "wordbook_words"'))).toHaveLength(
    2,
  )
  expect(
    queries.filter((query) => query.startsWith('select') && query.includes('from "words"')),
  ).toHaveLength(2)
  expect(
    queries.filter(
      (query) => query.startsWith('select') && query.includes('from "wordbook_words"'),
    ),
  ).toHaveLength(3)
  const members = await sql`select id,word_id,position,archived_at is not null as archived
    from wordbook_words where wordbook_id=${existingBookId} order by position`
  expect(members).toHaveLength(503)
  expect(members[0]).toMatchObject({
    id: existingMemberId,
    word_id: naturalPreferred,
    position: 1000,
    archived: true,
  })
  expect(members.slice(1).map((row) => row.position)).toEqual(
    Array.from({ length: 502 }, (_, index) => 1001 + index),
  )
  expect(members[1]?.id).not.toBe(existingMemberId)
  expect(
    await sql`select lemma,archived_at is not null as archived from words where id=${idPreferred}`,
  ).toEqual([{ lemma: `id-${suffix}`, archived: false }])
  const again = await runImport(loaded)
  expect(again.words).toEqual({ inserted: 0, matched: 504 })
  expect(again.wordbookWords).toEqual({ inserted: 0, matched: 504 })
}, 30_000)

/** Distinct themes keep the same valid lexical content while exercising independent v1 lines. */
function multiThemePackage(count: number) {
  return copyOf(textOnlySource.loaded, (manifest) => {
    const entry = manifest.revisions[0]
    const theme = manifest.contentThemes[0]
    const scope = manifest.contentThemeScopeRevisions.find(
      (row) => row.id === entry?.revision.themeScopeRevisionId,
    )
    if (!entry || !theme || !scope) throw new Error('Missing source content ownership')
    manifest.wordbooks = []
    manifest.wordbookWords = []
    manifest.contentThemes = []
    manifest.contentThemeScopeRevisions = []
    manifest.revisions = []
    for (let index = 0; index < count; index += 1) {
      const themeId = randomUUID()
      const scopeId = randomUUID()
      manifest.contentThemes.push({ ...theme, id: themeId, name: themeId, normalizedName: themeId })
      manifest.contentThemeScopeRevisions.push({
        ...scope,
        id: scopeId,
        themeId,
        revisionNumber: 1,
      })
      const clone = structuredClone(entry)
      // The occupied source Revision ID exercises remapping every relational child ID.
      clone.revision.themeId = themeId
      clone.revision.themeScopeRevisionId = scopeId
      clone.revision.sourceRevisionId = entry.revision.id
      manifest.revisions.push(clone)
    }
  })
}

it('exports source-free themes as v5 and imports a missing theme and content line idempotently', async () => {
  const raw: LoadedPackage['manifest'] = JSON.parse(
    await readFile(join(directory, 'text-only', 'manifest.json'), 'utf8'),
  )
  expect(raw.schemaVersion).toBe('content-migration-package.v5')
  expect(raw).not.toHaveProperty('contentSources')
  for (const theme of raw.contentThemes) expect(theme).not.toHaveProperty('sourceId')
  const loaded = multiThemePackage(1)
  const theme = loaded.manifest.contentThemes[0]
  if (!theme) throw new Error('Missing source-free theme')
  expect(await sql`select id from content_themes where id=${theme.id}`).toEqual([])
  const { report, queries } = await measuredImport(loaded)
  expect(report.revisions.inserted).toBe(1)
  expect(report).not.toHaveProperty('contentSources')
  expect(queries.some((query) => query.includes('content_sources'))).toBe(false)
  expect(await sql`select name from content_themes where id=${theme.id}`).toEqual([
    { name: theme.name },
  ])
  const [audit] =
    await sql`select metadata from audit_logs where action='content.migration_imported'
    order by created_at desc limit 1`
  expect(audit?.metadata).not.toHaveProperty('contentSources')
  expect((await runImport(loaded)).revisions.matched).toBe(1)
})

it.each([randomUUID(), null, undefined])(
  'imports v2 content without migrating sourceId=%s',
  async (sourceId) => {
    const loaded = multiThemePackage(1)
    const legacy = {
      ...loaded.manifest,
      schemaVersion: 'content-migration-package.v2',
      contentSources: [{ id: sourceId ?? randomUUID(), name: `legacy-${randomUUID()}` }],
      contentThemes: loaded.manifest.contentThemes.map((theme) => ({ ...theme, sourceId })),
    }
    const path = join(directory, `legacy-${randomUUID()}`)
    // Use the legacy wire format rather than bypassing the package reader.
    await mkdir(path)
    await writeFile(join(path, 'manifest.json'), JSON.stringify(legacy))
    const pkg = await exchangePackage.loadContentMigrationPackage(path)
    const { report, queries } = await measuredImport(pkg)
    expect(report.revisions.inserted).toBe(1)
    expect(queries.some((query) => query.includes('content_sources'))).toBe(false)
    const theme = pkg.manifest.contentThemes[0]
    if (!theme) throw new Error('Missing legacy theme')
    expect(await sql`select id from content_themes where id=${theme.id}`).toEqual([
      { id: theme.id },
    ])
  },
)

it('matches a renamed target theme by id and keeps its name in every import mode', async () => {
  const loaded = multiThemePackage(1)
  await runImport(loaded)
  const theme = loaded.manifest.contentThemes[0]
  if (!theme) throw new Error('Missing theme')
  const renamed = `renamed-${randomUUID()}`
  await sql`update content_themes set name=${renamed},normalized_name=${renamed} where id=${theme.id}`
  for (const options of [
    { dryRun: true },
    {},
    { audioOnly: true },
    { audioOnly: true, dryRun: true },
  ]) {
    expect((await runImport(loaded, options)).revisions.matched).toBe(1)
    expect(await sql`select name,normalized_name from content_themes where id=${theme.id}`).toEqual(
      [{ name: renamed, normalized_name: renamed }],
    )
  }
})

it.each([false, true])(
  'preserves learning purpose dates or uses legacy defaults (legacy=%s)',
  async (legacy) => {
    const loaded = copyOf(textOnlySource.loaded, (manifest) => {
      manifest.contentThemes = []
      manifest.contentThemeScopeRevisions = []
      manifest.words = []
      manifest.wordbooks = []
      manifest.wordbookWords = []
      manifest.revisions = []
      const name = randomUUID()
      manifest.learningPurposes = [
        {
          id: randomUUID(),
          code: name,
          name,
          normalizedName: name,
          ...(legacy
            ? {}
            : {
                archivedAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-02-01T00:00:00.000Z',
              }),
        },
      ]
    })
    const purpose = loaded.manifest.learningPurposes[0]
    if (!purpose) throw new Error('Missing purpose fixture')
    expect((await runImport(loaded)).learningPurposes).toEqual({ inserted: 1, matched: 0 })
    // Compare instants in SQL: an earlier test in this file changes how the client parses dates.
    const [row] = await sql`
      select archived_at is null as "archivedNull",
        archived_at = '2026-01-01T00:00:00Z'::timestamptz as "archivedKept",
        updated_at = '2026-02-01T00:00:00Z'::timestamptz as "updatedKept",
        updated_at is not null as "updatedSet"
      from learning_purposes where id=${purpose.id}`
    expect(row).toEqual(
      legacy
        ? { archivedNull: true, archivedKept: null, updatedKept: false, updatedSet: true }
        : { archivedNull: false, archivedKept: true, updatedKept: true, updatedSet: true },
    )
  },
)

it('writes children and checks review across bounded batches without mixing theme ownership or failures', async () => {
  // Make sure the source ID is occupied so cloned children must receive fresh IDs.
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const loaded = multiThemePackage(101)
  const invalid = loaded.manifest.revisions[1]
  if (!invalid) throw new Error('Missing invalid neighbour')
  invalid.revision.contentHash = 'f'.repeat(64)
  const { report, queries } = await measuredImport(loaded)
  expect(report.revisions).toEqual({ inserted: 101, updated: 0, matched: 0, skippedChanged: 0 })
  expect(report.review).toEqual({
    inReview: 100,
    keptDraft: [expect.stringContaining('content_hash_mismatch')],
  })
  const themeIds = loaded.manifest.contentThemes.map((row) => row.id)
  const revisions = await sql`select id,theme_id,revision_number,status,source_revision_id,
    creation_method,approved_by_admin_user_id,generation_run_id,approved_generation_scheme_id
    from word_revisions where theme_id in ${sql(themeIds)}`
  expect(revisions).toHaveLength(101)
  for (const row of revisions) {
    expect(row).toMatchObject({
      revision_number: 1,
      creation_method: 'import',
      source_revision_id: loaded.manifest.revisions[0]?.revision.id,
      approved_by_admin_user_id: null,
      generation_run_id: null,
      approved_generation_scheme_id: null,
      status: row.theme_id === invalid.revision.themeId ? 'draft' : 'in_review',
    })
    expect(row.id).not.toBe(loaded.manifest.revisions[0]?.revision.id)
  }
  const questionCount = loaded.manifest.revisions[0]?.questions.length ?? 0
  expect(
    await sql`select count(*)::int as count from question_revisions q
    join word_revisions r on r.id=q.word_revision_id
    join word_revision_contexts c on c.id=q.context_id and c.word_revision_id=r.id
    where r.theme_id in ${sql(themeIds)} and q.status=r.status`,
  ).toEqual([{ count: 101 * questionCount }])
  expect(
    queries.filter((query) => query.startsWith('insert into "revision_content_modules"')),
  ).toHaveLength(
    Math.ceil((100 * (loaded.manifest.revisions[0]?.contentModules.length ?? 0)) / 500) +
      Math.ceil((loaded.manifest.revisions[0]?.contentModules.length ?? 0) / 500),
  )
  expect(
    queries.filter((query) => query.startsWith('insert into "question_revisions"')),
  ).toHaveLength(Math.ceil((100 * questionCount) / 500) + Math.ceil(questionCount / 500))
  // The shared readiness gate (owner + content standard check) runs once per Revision batch.
  expect(
    queries.filter(
      (query) =>
        query.startsWith('select') &&
        query.includes('inner join "content_themes"') &&
        query.includes('"content_standard_version"'),
    ),
  ).toHaveLength(2)
  const again = await runImport(loaded)
  expect(again.revisions).toEqual({ inserted: 0, updated: 0, matched: 101, skippedChanged: 0 })
  expect(again.review).toEqual({ inReview: 0, keptDraft: [] })
}, 60_000)

it('rejects a package theme whose name a different identity already holds in the target', async () => {
  await runImport(copyOf(textOnlySource.loaded))
  const loaded = copyOf(textOnlySource.loaded, (manifest) => {
    const [theme] = manifest.contentThemes
    if (!theme) throw new Error('Missing theme fixture')
    manifest.contentThemes = [{ ...theme, id: randomUUID() }]
    manifest.contentThemeScopeRevisions = []
    manifest.wordbooks = []
    manifest.wordbookWords = []
    manifest.revisions = []
  })
  for (const options of [
    { dryRun: true },
    {},
    { audioOnly: true },
    { audioOnly: true, dryRun: true },
  ]) {
    await expect(runImport(loaded, options)).rejects.toThrow(
      'Same-name theme has a different identity',
    )
  }
})

it('keeps sequential submission and source links when multiple entries share a content line', async () => {
  await clearWordContent()
  const loaded = copyOf(textOnlySource.loaded, (manifest) => {
    const entry = manifest.revisions[0]
    const scope = manifest.contentThemeScopeRevisions.find(
      (row) => row.id === entry?.revision.themeScopeRevisionId,
    )
    if (!entry || !scope) throw new Error('Missing source scope')
    const nextScope = { ...scope, id: randomUUID(), revisionNumber: scope.revisionNumber + 1 }
    manifest.contentThemeScopeRevisions.push(nextScope)
    const next = structuredClone(entry)
    next.revision.themeScopeRevisionId = nextScope.id
    next.revision.sourceRevisionId = entry.revision.id
    manifest.revisions.push(next, structuredClone(next))
  })
  const report = await runImport(loaded)
  expect(report.revisions).toEqual({ inserted: 1, updated: 1, matched: 1, skippedChanged: 0 })
  expect(report.review).toEqual({ inReview: 2, keptDraft: [] })
  expect(
    await sql`select revision_number,status,source_revision_id from word_revisions
    where word_id=${wordId} order by revision_number`,
  ).toEqual([
    { revision_number: 1, status: 'in_review', source_revision_id: null },
    {
      revision_number: 2,
      status: 'in_review',
      source_revision_id: loaded.manifest.revisions[0]?.revision.id,
    },
  ])
})

it('rolls back all batches and audit rows on dry run or a late child constraint failure', async () => {
  const loaded = multiThemePackage(101)
  const themeIds = loaded.manifest.contentThemes.map((row) => row.id)
  const [before] =
    await sql`select count(*)::int as count from audit_logs where action='content.migration_imported'`
  const put = vi.spyOn(storage, 'putImmutable')
  try {
    const report = await runImport(loaded, { dryRun: true })
    expect(report.revisions.inserted).toBe(101)
    expect(put).not.toHaveBeenCalled()
  } finally {
    put.mockRestore()
  }
  expect(
    await sql`select count(*)::int as count from content_themes where id in ${sql(themeIds)}`,
  ).toEqual([{ count: 0 }])
  const last = loaded.manifest.revisions.at(-1)
  if (!last?.options[0]) throw new Error('Missing late option fixture')
  last.options[0].position = 0
  await expect(runImport(loaded)).rejects.toThrow()
  expect(
    await sql`select count(*)::int as count from content_themes where id in ${sql(themeIds)}`,
  ).toEqual([{ count: 0 }])
  expect(
    await sql`select count(*)::int as count from word_revisions where theme_id in ${sql(themeIds)}`,
  ).toEqual([{ count: 0 }])
  expect(
    await sql`select count(*)::int as count from audit_logs where action='content.migration_imported'`,
  ).toEqual([before])
}, 60_000)

it('binds audio to the remapped revisions after their batched children are ready and records one audit', async () => {
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const loaded = multiThemePackage(2)
  loaded.readObject = source.readObject
  const audio = source.manifest.revisions[0]?.audio
  if (!audio) throw new Error('Missing source audio')
  for (const entry of loaded.manifest.revisions) {
    entry.audio = structuredClone(audio)
    for (const item of entry.audio) item.binding.id = randomUUID()
  }
  const report = await runImport(loaded)
  expect(report.review).toEqual({ inReview: 2, keptDraft: [] })
  expect(report.audio).toMatchObject({ bound: 2, sourceChanged: 0, assetsReused: 2 })
  expect(
    await sql`select item_count,succeeded_count from tts_import_jobs where id=${report.ttsImportJobId}`,
  ).toEqual([{ item_count: 2, succeeded_count: 2 }])
  const themeIds = loaded.manifest.contentThemes.map((row) => row.id)
  const bindings = await sql`select r.theme_id,b.word_revision_id,i.tts_import_job_id
    from revision_audio_bindings b join word_revisions r on r.id=b.word_revision_id
    join tts_import_items i on i.id=b.bound_by_tts_import_item_id
      and i.word_revision_id=b.word_revision_id where r.theme_id in ${sql(themeIds)}`
  expect(bindings).toHaveLength(2)
  for (const binding of bindings) {
    expect(binding.word_revision_id).not.toBe(loaded.manifest.revisions[0]?.revision.id)
    expect(binding.tts_import_job_id).toBe(report.ttsImportJobId)
  }
  const audits = await sql`select metadata from audit_logs where action='content.migration_imported'
    and metadata->>'ttsImportJobId'=${report.ttsImportJobId}`
  expect(audits).toHaveLength(1)
  expect(audits[0]?.metadata).toMatchObject({
    revisions: report.revisions,
    review: report.review,
    audio: report.audio,
    queuedAudio: report.queuedAudio,
  })
})

it('plans audio without object writes and rolls back revisions, bindings, jobs and audit on dry run', async () => {
  await clearWordContent()
  const [before] =
    await sql`select count(*)::int as count from audit_logs where action='content.migration_imported'`
  const put = vi.spyOn(storage, 'putImmutable')
  let report: Awaited<ReturnType<typeof runImport>>
  try {
    report = await runImport(copyOf(source), { dryRun: true })
    expect(report.revisions.inserted).toBe(1)
    expect(report.audio.bound).toBe(1)
    expect(put).not.toHaveBeenCalled()
  } finally {
    put.mockRestore()
  }
  expect(
    await sql`select count(*)::int as count from word_revisions where word_id=${wordId}`,
  ).toEqual([{ count: 0 }])
  expect(
    await sql`select count(*)::int as count from tts_import_jobs where id=${report.ttsImportJobId}`,
  ).toEqual([{ count: 0 }])
  expect(
    await sql`select count(*)::int as count from audit_logs where action='content.migration_imported'`,
  ).toEqual([before])
})

it('imports the public archive format through the same transaction and submission gate', async () => {
  await clearWordContent()
  const archive = join(directory, 'exported.ctxa')
  await writeContentMigrationArchive(join(directory, 'full'), archive)
  const report = await runImport(await loadContentMigrationArchive(archive), { dryRun: true })
  expect(report.revisions.inserted).toBe(1)
  expect(report.review.inReview).toBe(1)
  expect(report.audio.bound).toBe(1)
  expect(
    await sql`select count(*)::int as count from word_revisions where word_id=${wordId}`,
  ).toEqual([{ count: 0 }])
})

/** Approves the current latest revision, then creates, edits and submits the next one. */
async function nextVersion(note: string) {
  const content = await import('@/modules/content/service')
  const revisionContent = await import('@/modules/content/revision-content-service')
  const latest = await currentRevision()
  if (latest.status === 'draft') await content.submitWordRevision(latest.id, undefined, actor)
  if (latest.status !== 'approved') await content.approveWordRevision(latest.id, actor)
  const { revisionId } = await revisionContent.cloneLatestApprovedWordRevision(wordId, actor)
  const editable = await revisionContent.getRevisionEditableContent(revisionId, actor)
  if (!editable) throw new Error('Missing editable revision')
  const modules = structuredClone(editable.modules)
  const lexical = modules.find((module) => module.moduleType === 'lexical')
  const payload = lexical?.payload as { senses?: Array<{ usageNoteZh?: string }> } | undefined
  const sense = payload?.senses?.[0]
  if (!sense) throw new Error('Missing lexical sense fixture')
  sense.usageNoteZh = `${sense.usageNoteZh ?? ''}${note}`
  await revisionContent.updateDraftRevisionContent(revisionId, { modules }, actor)
  await content.submitWordRevision(revisionId, undefined, actor)
  return currentRevision()
}

function withWordbook(loaded: LoadedPackage, code: string) {
  return copyOf(loaded, (manifest) => {
    const revision = manifest.revisions[0]?.revision
    if (!revision) throw new Error('Missing exported revision')
    const wordbookId = randomUUID()
    manifest.wordbooks = [
      {
        id: wordbookId,
        code,
        name: code,
        purposeId: revision.purposeId,
        themeId: revision.themeId,
      },
    ]
    manifest.wordbookWords = [
      { id: randomUUID(), wordbookId, wordId: revision.wordId, position: 1 },
    ]
  })
}

it('fast-forwards an untouched target and skips a word the target changed until it is forced', async () => {
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const v1 = await currentRevision()
  const v2 = await nextVersion('（本地修订）')
  const code = `ff-${randomUUID()}`
  const ahead = withWordbook(
    (await exportPackage('ahead', { statuses: ['in_review'] })).loaded,
    code,
  )
  expect(ahead.manifest.revisions[0]?.lineage).toEqual({
    revisionIds: [v1.id, v2.id],
    contentHashes: [v1.content_hash],
  })

  // The target still holds the untouched v1.
  await clearWordContent([v2.id])
  const updated = await runImport(ahead)
  expect(updated).toMatchObject({
    matching: 'fast-forward',
    revisions: { inserted: 0, updated: 1, matched: 0, skippedChanged: 0 },
    review: { inReview: 1, keptDraft: [] },
    wordbookWords: { inserted: 1, matched: 0 },
    wordbookRevisions: [
      { wordbookCode: code, inserted: 0, updated: 1, matched: 0, skippedChanged: 0 },
    ],
    changedInTarget: [],
  })
  expect(await currentRevision()).toMatchObject({
    revision_number: 2,
    status: 'in_review',
    content_hash: v2.content_hash,
  })
  const again = await runImport(ahead)
  expect(again).toMatchObject({
    revisions: { inserted: 0, updated: 0, matched: 1, skippedChanged: 0 },
    wordbookWords: { inserted: 0, matched: 1 },
  })

  // The target edited its own v2 instead.
  await clearWordContent([v2.id])
  const edited = await nextVersion('（目标修订）')
  const skipped = await runImport(ahead)
  expect(skipped).toMatchObject({
    revisions: { inserted: 0, updated: 0, matched: 0, skippedChanged: 1 },
    wordbookRevisions: [
      { wordbookCode: code, inserted: 0, updated: 0, matched: 0, skippedChanged: 1 },
    ],
    changedInTarget: [
      { lemma, targetRevisionNumber: 2, sourceRevisionNumber: 2, action: 'skipped' },
    ],
    audio: { bound: 0 },
  })
  expect(await currentRevision()).toMatchObject({
    id: edited.id,
    content_hash: edited.content_hash,
  })

  await expect(runImport(ahead, { forceWords: ['not-in-package'] })).rejects.toThrow(
    'not-in-package',
  )
  const forced = await runImport(ahead, { forceWords: [lemma.toUpperCase()] })
  expect(forced).toMatchObject({
    revisions: { inserted: 0, updated: 1, matched: 0, skippedChanged: 0 },
    changedInTarget: [
      { lemma, targetRevisionNumber: 2, sourceRevisionNumber: 2, action: 'forced' },
    ],
  })
  expect(await currentRevision()).toMatchObject({
    revision_number: 3,
    status: 'in_review',
    content_hash: v2.content_hash,
  })
})

it('fast-forwards a revision edited in place at the source unless the target edited it too', async () => {
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const target = await currentRevision()
  const sourceId = textOnlySource.loaded.manifest.revisions[0]?.revision.id
  expect(target.id).toBe(sourceId)
  const editedAtSource = copyOf(textOnlySource.loaded, (manifest) => {
    for (const entry of manifest.revisions) {
      entry.revision.contentHash = 'b'.repeat(64)
      entry.lineage = { revisionIds: [entry.revision.id], contentHashes: [] }
    }
  })
  const behind = await runImport(editedAtSource, { dryRun: true })
  expect(behind.revisions).toEqual({ inserted: 0, updated: 1, matched: 0, skippedChanged: 0 })

  await sql`insert into audit_logs (actor_admin_user_id,action,target_type,target_id,metadata)
    values (${admin.id},'word_revision.content_updated','word_revision',${target.id},'{}'::jsonb)`
  const diverged = await runImport(editedAtSource)
  expect(diverged.revisions).toEqual({ inserted: 0, updated: 0, matched: 0, skippedChanged: 1 })
  expect(await currentRevision()).toMatchObject({ id: target.id })
})

it('keeps the previous matching for packages exported without lineage and says so', async () => {
  await clearWordContent()
  await runImport(copyOf(textOnlySource.loaded))
  const legacy = copyOf(textOnlySource.loaded, (manifest) => {
    for (const entry of manifest.revisions) {
      delete entry.lineage
      entry.revision.contentHash = 'c'.repeat(64)
    }
  })
  const report = await runImport(legacy, { dryRun: true })
  expect(report).toMatchObject({
    matching: 'legacy',
    revisions: { inserted: 0, updated: 1, matched: 0, skippedChanged: 0 },
    changedInTarget: [],
  })
})

it('backfills only the newest active pronunciation with the current lemma hash', async () => {
  const backfill = await readWordPronunciationUpgradeSql('pronunciation-backfill')
  await sql.begin(async (tx) => {
    const sourceRevision = source.manifest.revisions[0]?.revision
    const audio = source.manifest.revisions[0]?.audio[0]
    if (!sourceRevision || !audio) throw new Error('Missing source fixtures')
    const provenance = randomUUID()
    await tx`insert into tts_import_items
      (id, tts_import_job_id, manifest_item_id, slot_instance_key, source_text_hash, status)
      select ${provenance},id,${randomUUID()},'word.pronunciation.us',${stableGenerationHash(lemma)},'succeeded'
      from tts_import_jobs limit 1`
    const versions = [10001, 10002, 10003, 10004]
    const [first, latest, stale, wrong] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    const revisionIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    await tx`insert into word_revisions (id,word_id,purpose_id,theme_id,theme_scope_revision_id,
      revision_number,status,created_by_admin_user_id)
      select id,${wordId},${sourceRevision.purposeId},${sourceRevision.themeId},${sourceRevision.themeScopeRevisionId},
        revision_number,'approved',${admin.id} from unnest(${revisionIds}::uuid[],${versions}::int[]) as i(id,revision_number)`
    const hash = stableGenerationHash(lemma)
    await tx`insert into revision_audio_bindings
      (id,word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,
        bound_by_tts_import_item_id,status,created_at)
      values
      (${first},${revisionIds[0] ?? ''},'word.pronunciation.us','word.pronunciation.us',${hash},${audio.asset.id},${provenance},'active','2026-01-01'),
      (${latest},${revisionIds[1] ?? ''},'word.pronunciation.us','word.pronunciation.us',${hash},${audio.asset.id},${provenance},'active','2026-01-02'),
      (${stale},${revisionIds[2] ?? ''},'word.pronunciation.us','word.pronunciation.us',${hash},${audio.asset.id},${provenance},'stale','2026-01-03'),
      (${wrong},${revisionIds[3] ?? ''},'word.pronunciation.us','word.pronunciation.us',${'0'.repeat(64)},${audio.asset.id},${provenance},'active','2026-01-04')`
    const historical = () =>
      tx`select * from revision_audio_bindings where word_revision_id in ${sql(revisionIds)} order by id`
    const before = await historical()
    await tx.unsafe(backfill)
    expect(await historical()).toEqual(before)
    expect(
      await tx`select accent, source_text_hash, audio_asset_id, backfilled_from_revision_binding_id
      from word_pronunciation_bindings where word_id = ${wordId}`,
    ).toEqual([
      {
        accent: 'american',
        source_text_hash: hash,
        audio_asset_id: audio.asset.id,
        backfilled_from_revision_binding_id: latest,
      },
    ])
    await tx`delete from word_pronunciation_bindings where word_id=${wordId}`
    await tx`delete from revision_audio_bindings where word_revision_id in ${sql(revisionIds)}`
    await tx`delete from word_revisions where id in ${sql(revisionIds)}`
    await tx`delete from tts_import_items where id = ${provenance}`
  })
})

it('imports legacy pronunciation and round-trips two readings through the current archive', async () => {
  await clearWordContent()
  const audio = source.manifest.revisions[0]?.audio[0]
  if (!audio) throw new Error('Missing source audio')
  const legacy = copyOf(source, (manifest) => {
    const [entry] = manifest.revisions
    if (!entry) throw new Error('Missing source revision')
    entry.audio = [
      {
        asset: audio.asset,
        binding: {
          id: randomUUID(),
          slotKey: 'word.pronunciation.us',
          slotInstanceKey: 'word.pronunciation.us',
          sourceTextHash: stableGenerationHash(lemma),
          status: 'active',
          createdAt: '2026-01-01T00:00:00Z',
        },
      },
    ]
  })
  expect((await runImport(legacy)).audio.bound).toBe(1)
  const revision = await currentRevision()
  await (await import('@/modules/content/service')).approveWordRevision(revision.id, actor)
  const alternatePhonetic = '/ˈkɑːntent/'
  const withAlternate = copyOf(source, (manifest) => {
    for (const entry of manifest.revisions) entry.audio = []
    manifest.pronunciations = [
      {
        asset: audio.asset,
        binding: {
          id: randomUUID(),
          wordId,
          accent: 'american',
          phonetic: alternatePhonetic,
          sourceTextHash: stableGenerationHash(lemma),
        },
      },
    ]
  })
  expect((await runImport(withAlternate, { audioOnly: true })).audio.bound).toBe(1)
  const exported = await exportPackage('word-pronunciation')
  expect(exported.loaded.manifest.pronunciations).toHaveLength(2)
  expect(
    new Set(
      exported.loaded.manifest.pronunciations?.map(({ packageObjectKey }) => packageObjectKey),
    ).size,
  ).toBe(2)
  const exportedReading = exported.loaded.manifest.pronunciations?.find(
    ({ binding }) => binding.phonetic === alternatePhonetic,
  )
  expect(exportedReading?.binding).toMatchObject({
    wordId,
    accent: 'american',
    sourceTextHash: stableGenerationHash(lemma),
  })
  const path = join(directory, 'word-pronunciation.ctxa')
  await writeContentMigrationArchive(join(directory, 'word-pronunciation'), path)
  const roundTrip = await loadContentMigrationArchive(path)
  await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
  expect((await runImport(roundTrip, { audioOnly: true })).audio).toMatchObject({
    bound: 2,
    assetsReused: 2,
  })
  expect(
    await sql`select count(*)::int as count from word_pronunciation_bindings where word_id=${wordId}`,
  ).toEqual([{ count: 2 }])
  expect(
    await sql`select count(*)::int as count from revision_audio_bindings where word_revision_id=${revision.id}`,
  ).toEqual([{ count: 0 }])
})

it.each(['v2', 'v3', 'v4'] as const)(
  'imports %s TTS exchange pronunciation onto the base word',
  async (version) => {
    const { strFromU8, unzipSync, zipSync } = await import('fflate')
    const { buildTtsExportZip, parseTtsExportManifestJson } = await import(
      '@/modules/content/tts/export-contracts'
    )
    const { requestAudioPackageExport } = await import('@/modules/content/tts/export-service')
    const { processNextTtsImportJob } = await import('@/modules/content/tts/import-processor')
    await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
    await clearWordContent()
    await runImport(copyOf(textOnlySource.loaded))
    const revision = await currentRevision()
    const secret = process.env.BETTER_AUTH_SECRET ?? ''
    const draft = await requestAudioPackageExport(
      {
        scope: { kind: 'selection', wordIds: [wordId], revisionIds: [revision.id] },
        kinds: ['word.pronunciation.us'],
      },
      actor,
    )
    if (draft.kind !== 'download') throw new Error('Expected a direct pronunciation export')
    let files = unzipSync(draft.bytes)
    const rows = parseTtsExportManifestJson(strFromU8(files['manifest.json'] ?? new Uint8Array()))
    const row = rows.find((entry) => 'wordId' in entry && entry.wordId === wordId)
    if (!row || !('wordId' in row))
      throw new Error('Expected a word pronunciation in the v4 package')
    expect(row.audioFile).toMatch(/^audio\/[a-z0-9-]+\/pron\/us-[a-f0-9]{64}\.mp3$/u)
    let file = row.audioFile
    if (version === 'v2') {
      const { wordId: _wordId, phonetic: _phonetic, ...item } = row
      file = row.audioFile.replace(/\/pron\/us-[a-f0-9]{64}\.mp3$/u, '/v1/pron/us.mp3')
      files = unzipSync(
        buildTtsExportZip(
          [
            {
              ...item,
              revisionId: revision.id,
              revisionNumber: 1,
              audioFile: file,
            },
          ],
          secret,
        ),
      )
    } else if (version === 'v3') {
      const { phonetic: _phonetic, ...item } = row
      file = row.audioFile.replace(/us-[a-f0-9]{64}\.mp3$/u, 'us.mp3')
      files = unzipSync(buildTtsExportZip([{ ...item, audioFile: file }], secret))
    }
    const audio = source.manifest.revisions[0]?.audio[0]
    if (!audio) throw new Error('Expected source audio')
    const archive = zipSync({ ...files, [file]: await source.readObject(audio.asset.objectKey) })
    const jobId = randomUUID()
    const object = await storage.putImmutable({
      bucketRole: 'transfer',
      objectKey: `tts/imports/${jobId}.zip`,
      bytes: archive,
      mimeType: 'application/zip',
    })
    await sql`insert into tts_import_jobs
    (id,status,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,requested_by_admin_user_id,available_at,upload_completed_at)
    values (${jobId},'pending','fake','transfer',${object.objectKey},${object.sha256},'application/zip',
      ${archive.byteLength},${admin.id},now()-interval '1 second',now())`
    expect(await processNextTtsImportJob({ workerId: 'exchange-pronunciation', storage })).toEqual({
      status: 'succeeded',
      ttsImportJobId: jobId,
    })
    expect(
      await sql`select p.accent, p.phonetic, p.source_text_hash, i.word_revision_id
    from word_pronunciation_bindings p join tts_import_items i on i.id=p.bound_by_tts_import_item_id
    where p.word_id=${wordId} and i.tts_import_job_id=${jobId}`,
    ).toEqual([
      {
        accent: 'american',
        phonetic: row.phonetic,
        source_text_hash: stableGenerationHash(lemma),
        word_revision_id: null,
      },
    ])
  },
)

it('exports high-bitrate MP3 deterministically at 48 kbps without updating the source', async () => {
  const { Mp3Encoder } = await import('@_mehrad/lamejs')
  const { inspectMp3Media, readWavPcm } = await import('@/modules/content/tts/audio-validation')
  const original = source.manifest.revisions[0]?.audio[0]?.asset
  if (!original) throw new Error('Missing source asset')
  const wav = createDeterministicFakeWav('128 kbps export', 24_000)
  const pcm = readWavPcm(wav)
  const chunk = pcm.dataChunks[0]
  if (!chunk) throw new Error('Missing PCM fixture')
  const samples = new Int16Array(wav.buffer, wav.byteOffset + chunk.offset, chunk.byteLength / 2)
  const encoder = new Mp3Encoder(1, 24_000, 128)
  const bytes = Buffer.concat([
    Buffer.from(encoder.encodeBuffer(samples)),
    Buffer.from(encoder.flush()),
  ])
  expect(inspectMp3Media(bytes).maxBitrateKbps).toBe(128)
  const objectKey = `audio/test/${randomUUID()}.mp3`
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey,
    mimeType: 'audio/mpeg',
    bytes,
  })
  const durationMs = validateAudioMedia({ bytes, mimeType: 'audio/mpeg' }).durationMs
  // Restore the source's approved content and its active slot for both exports.
  await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
  await clearWordContent()
  await runImport(copyOf(source))
  const revision = await currentRevision()
  await (await import('@/modules/content/service')).approveWordRevision(revision.id, actor)
  await sql`update audio_assets set object_key=${objectKey},sha256=${stored.sha256},byte_size=${bytes.length},duration_ms=${durationMs} where id=${original.id}`
  try {
    const first = await exportPackage('high-bitrate-first', { audioFormat: 'mp3' })
    const second = await exportPackage('high-bitrate-second', { audioFormat: 'mp3' })
    const converted = first.loaded.manifest.revisions[0]?.audio[0]?.asset
    if (!converted) throw new Error('Expected converted audio')
    const encoded = await first.loaded.readObject(converted.objectKey)
    expect(encoded).toEqual(await second.loaded.readObject(converted.objectKey))
    expect(inspectMp3Media(encoded).maxBitrateKbps).toBe(48)
    expect(converted).toMatchObject({
      objectKey: `tts/import/${sha256Bytes(encoded)}.mp3`,
      sha256: sha256Bytes(encoded),
      byteSize: encoded.length,
      durationMs: validateAudioMedia({ bytes: encoded, mimeType: 'audio/mpeg' }).durationMs,
    })
    expect(first.summary.audioConversion).toEqual({
      transcoded: 1,
      copied: 0,
      bytesBefore: bytes.length,
      bytesAfter: encoded.length,
    })
    expect(await sql`select object_key,sha256 from audio_assets where id=${original.id}`).toEqual([
      { object_key: objectKey, sha256: stored.sha256 },
    ])
    expect((await storage.getObject(stored)).bytes).toEqual(new Uint8Array(bytes))
    const copied = await exportPackage('high-bitrate-original', { audioFormat: 'original' })
    expect(await copied.loaded.readObject(objectKey)).toEqual(new Uint8Array(bytes))
  } finally {
    await sql`update audio_assets set object_key=${original.objectKey},sha256=${original.sha256},byte_size=${original.byteSize},duration_ms=${Number(original.durationMs)} where id=${original.id}`
  }
})

it('commits each wordbook, excludes overlapping imports between commits, and retries the remaining books', async () => {
  const loaded = multiThemePackage(3)
  const baseAudio = source.manifest.revisions[0]?.audio[0]
  if (!baseAudio) throw new Error('Expected an audio fixture')
  loaded.manifest.wordbooks = loaded.manifest.revisions.map(({ revision }, index) => {
    const id = randomUUID()
    loaded.manifest.wordbookWords.push({ id: randomUUID(), wordbookId: id, wordId, position: 1 })
    const entry = loaded.manifest.revisions[index]
    if (!entry) throw new Error('Expected a revision fixture')
    entry.audio = [
      {
        binding: { ...baseAudio.binding, id: randomUUID() },
        asset: { ...baseAudio.asset, objectKey: `audio/test/transaction-${index}.mp3` },
      },
    ]
    return {
      id,
      code: `batch-${id}`,
      name: `Book ${index}`,
      purposeId: revision.purposeId,
      themeId: revision.themeId,
    }
  })
  const [first, second, third] = loaded.manifest.wordbooks
  if (!first || !second || !third) throw new Error('Expected three wordbooks')
  let reachSecond = () => {}
  let resumeSecond = () => {}
  const reachedSecond = new Promise<void>((resolve) => {
    reachSecond = resolve
  })
  const continueSecond = new Promise<void>((resolve) => {
    resumeSecond = resolve
  })
  let failing = true
  loaded.readObject = async (key) => {
    if (failing && key.endsWith('transaction-1.mp3')) {
      reachSecond()
      await continueSecond
      throw new Error('second wordbook failure')
    }
    return source.readObject(baseAudio.asset.objectKey)
  }
  const result = runImport(loaded).catch((error: unknown) => error)
  const visibleBooks = () =>
    sql`select id from wordbooks where id in ${sql([first.id, second.id, third.id])}`
  try {
    await Promise.race([
      reachedSecond,
      result.then((error) => {
        throw new Error('Import ended before the second wordbook', { cause: error })
      }),
    ])
    expect(await visibleBooks()).toEqual([{ id: first.id }])
    await expect(runImport(copyOf(textOnlySource.loaded))).rejects.toThrow(
      '目标环境已有导入正在运行',
    )
  } finally {
    resumeSecond()
    await result
  }
  expect(await result).toMatchObject({ message: 'second wordbook failure' })
  expect(await visibleBooks()).toEqual([{ id: first.id }])
  expect(
    await sql`select id from content_themes where id in ${sql([second.themeId, third.themeId])}`,
  ).toEqual([])
  expect(
    await sql`select id from word_revisions where theme_id in ${sql([second.themeId, third.themeId])}`,
  ).toEqual([])
  expect(
    await sql`
    select metadata->>'failedWordbook' as failed_book
    from audit_logs
    where action='content.migration_imported'
      and metadata->>'status'='failed'
      and metadata->>'failedWordbook'=${second.code}
  `,
  ).toEqual([{ failed_book: second.code }])

  failing = false
  const retry = await runImport(loaded)
  expect(await visibleBooks()).toHaveLength(3)
  expect(retry.wordbookRevisions).toMatchObject([
    { wordbookCode: first.code, matched: 1 },
    { wordbookCode: second.code, inserted: 1 },
    { wordbookCode: third.code, inserted: 1 },
  ])
  expect(retry.wordbookAudio).toMatchObject([
    { wordbookCode: first.code, unchanged: 1 },
    { wordbookCode: second.code, filled: 1 },
    { wordbookCode: third.code, filled: 1 },
  ])
})

it('reuses a revision shared by two books and writes unassigned content in its own group', async () => {
  const loaded = multiThemePackage(2)
  const firstLine = loaded.manifest.revisions[0]?.revision
  if (!firstLine) throw new Error('Missing content line')
  const bookCodes = [`shared-first-${randomUUID()}`, `shared-second-${randomUUID()}`]
  loaded.manifest.wordbooks = bookCodes.map((code) => {
    const id = randomUUID()
    loaded.manifest.wordbookWords.push({ id: randomUUID(), wordbookId: id, wordId, position: 1 })
    return { id, code, name: code, purposeId: firstLine.purposeId, themeId: firstLine.themeId }
  })
  const preview = await runImport(loaded, { dryRun: true })
  const report = await runImport(loaded)
  expect(report.wordbookRevisions).toEqual(preview.wordbookRevisions)
  expect(report.wordbookRevisions).toMatchObject([
    { wordbookCode: bookCodes[0], inserted: 1 },
    { wordbookCode: bookCodes[1], matched: 1 },
    { wordbookCode: null, inserted: 1 },
  ])
  expect(report.wordbookWords).toEqual({ inserted: 2, matched: 0 })
  expect(report.revisions).toMatchObject({ inserted: 2, matched: 0 })
})

it('reports shared revisions and pronunciation once in the import and under both wordbooks', async () => {
  await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
  await clearWordContent()
  const codes = [`shared-audio-first-${randomUUID()}`, `shared-audio-second-${randomUUID()}`]
  const loaded = copyOf(source, (manifest) => {
    const entry = manifest.revisions[0]
    const reading = entry?.audio[0]
    if (!entry || !reading) throw new Error('Expected shared content with reading audio')
    manifest.wordbooks = codes.map((code) => {
      const id = randomUUID()
      manifest.wordbookWords.push({ id: randomUUID(), wordbookId: id, wordId, position: 1 })
      return {
        id,
        code,
        name: code,
        purposeId: entry.revision.purposeId,
        themeId: entry.revision.themeId,
      }
    })
    manifest.pronunciations = [
      {
        asset: reading.asset,
        binding: {
          id: randomUUID(),
          wordId,
          accent: 'american',
          phonetic: null,
          sourceTextHash: stableGenerationHash(lemma),
        },
      },
    ]
    entry.audio.push({
      asset: reading.asset,
      binding: {
        id: randomUUID(),
        slotKey: 'question.context',
        slotInstanceKey: 'question.context:missing',
        sourceTextHash: 'd'.repeat(64),
      },
    })
  })
  const audio = {
    bound: 2,
    filled: 2,
    replaced: 0,
    unchanged: 0,
    sourceChanged: 1,
    assetsReused: 2,
    objectsWritten: 0,
  }
  const expected = {
    learningPurposes: { inserted: 0, matched: 1 },
    words: { inserted: 0, matched: 1 },
    revisions: { inserted: 1, matched: 0, updated: 0, skippedChanged: 0 },
    review: { inReview: 1, keptDraft: [] },
    audio,
    wordbookRevisions: [
      { wordbookCode: codes[0], inserted: 1, matched: 0 },
      { wordbookCode: codes[1], inserted: 0, matched: 1 },
    ],
    wordbookAudio: [
      { wordbookCode: codes[0], ...audio },
      { wordbookCode: codes[1], ...audio, bound: 0, filled: 0, unchanged: 2, assetsReused: 0 },
    ],
    conflicts: [expect.stringContaining('question.context:missing')],
  }
  const preview = await runImport(loaded, { dryRun: true })
  const result = await runImport(loaded)
  expect(preview).toMatchObject(expected)
  expect(result).toMatchObject(expected)
  expect(result.wordbookRevisions).toEqual(preview.wordbookRevisions)
  expect(result.wordbookAudio).toEqual(preview.wordbookAudio)
  const [audit] =
    await sql`select metadata from audit_logs where action='content.migration_imported'
    and metadata->>'ttsImportJobId'=${result.ttsImportJobId}`
  expect(audit?.metadata).toMatchObject(expected)

  await nextVersion('（共享词本中的目标修订）')
  const skipped = await runImport(loaded)
  expect(skipped.revisions).toMatchObject({ skippedChanged: 1 })
  expect(skipped.wordbookRevisions).toMatchObject(
    codes.map((wordbookCode) => ({ wordbookCode, skippedChanged: 1 })),
  )
  expect(skipped.changedInTarget).toEqual([expect.objectContaining({ lemma, action: 'skipped' })])
})

async function packageWithAllAudio(loaded: LoadedPackage, audioSeed: string) {
  const { loadRevisionContentPackage } = await import('@/modules/content/revision-content-service')
  const { extractTtsSourceInputs } = await import('@/modules/content/tts/source-inputs')
  const { expectedTtsCapability } = await import('@/modules/content/tts/batch-audio-selection')
  const { loadDefaultPronunciations, pronunciationReading } = await import(
    '@/modules/content/tts/word-pronunciation'
  )
  const target = await currentRevision()
  const content = await loadRevisionContentPackage(target.id)
  const original = source.manifest.revisions[0]?.audio[0]?.asset
  if (!content || !original) throw new Error('Expected revision with audio fixture')
  const extracted = extractTtsSourceInputs({
    capability: expectedTtsCapability({ british: false, questionContext: true }),
    packageValue: content.packageValue,
    lemma,
  })
  const question = extracted.find(({ slotKey }) => slotKey === 'question.context')
  if (!question) throw new Error('Expected a question audio slot')
  const bytes = encodeWavToMp3(createDeterministicFakeWav(audioSeed, 24_000))
  const sha256 = sha256Bytes(bytes)
  const asset = {
    ...original,
    id: randomUUID(),
    objectKey: `tts/import/${sha256}.mp3`,
    sha256,
    byteSize: bytes.byteLength,
    durationMs: validateAudioMedia({ bytes, mimeType: 'audio/mpeg' }).durationMs,
  }
  const pronunciation = pronunciationReading(
    (await loadDefaultPronunciations([wordId], await database())).get(wordId),
    'american',
  )
  const result = copyOf(loaded, (manifest) => {
    const [entry] = manifest.revisions
    if (!entry) throw new Error('Expected a source revision')
    entry.audio = [
      {
        asset,
        binding: {
          id: randomUUID(),
          slotKey,
          slotInstanceKey: slotKey,
          sourceTextHash: readingHash,
        },
      },
      {
        asset,
        binding: {
          id: randomUUID(),
          slotKey: question.slotKey,
          slotInstanceKey: question.slotInstanceKey,
          sourceTextHash: question.sourceTextHash,
          contentRef: question.contentRef,
        },
      },
    ]
    manifest.pronunciations = [
      {
        asset,
        binding: {
          id: randomUUID(),
          wordId,
          accent: 'american',
          phonetic: pronunciation.phonetic,
          sourceTextHash: stableGenerationHash(lemma),
        },
      },
    ]
  })
  return { loaded: { ...result, readObject: async () => bytes }, asset, bytes }
}

it.each([false, true])(
  'keeps target-edited text and its revision audio while replacing word audio (audioOnly=%s)',
  async (audioOnly) => {
    await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
    await clearWordContent()
    await runImport(copyOf(textOnlySource.loaded))
    const older = await currentRevision()
    const incoming = await packageWithAllAudio(source, `regenerated diverged ${audioOnly}`)
    await nextVersion('（目标环境编辑）')
    const current = await currentRevision()
    const editedText = await exportPackage(`target-edited-${audioOnly}`, {
      statuses: ['in_review'],
      skipAudio: true,
    })
    const targetAudio = await packageWithAllAudio(editedText.loaded, `target diverged ${audioOnly}`)
    await runImport(targetAudio.loaded, { audioOnly: true })
    const currentBindings = () => sql`select id,slot_instance_key,audio_asset_id,status
    from revision_audio_bindings where word_revision_id=${current.id} order by slot_instance_key`
    const before = await currentBindings()
    expect(before).toHaveLength(2)
    const report = await runImport(incoming.loaded, { audioOnly })
    expect(report.audio).toMatchObject({ filled: 0, replaced: 1, unchanged: 0 })
    expect(await currentRevision()).toEqual(current)
    expect(await currentBindings()).toEqual(before)
    expect(
      await sql`select id from revision_audio_bindings where word_revision_id=${older.id}`,
    ).toEqual([])
    expect(
      await sql`select a.sha256,b.status from word_pronunciation_bindings b join audio_assets a
    on b.audio_asset_id=a.id where b.word_id=${wordId} order by b.binding_version`,
    ).toEqual([
      { sha256: targetAudio.asset.sha256, status: 'superseded' },
      { sha256: incoming.asset.sha256, status: 'active' },
    ])
  },
)

it('replaces three current slots once, keeps the frozen Release and rejects a running replace job', async () => {
  await sql`delete from word_pronunciation_bindings where word_id=${wordId}`
  await clearWordContent()
  const book = withWordbook(textOnlySource.loaded, `with-release-${randomUUID()}`)
  const bookId = book.manifest.wordbooks[0]?.id
  if (!bookId) throw new Error('Expected a publishing fixture')
  await runImport(book)
  await sql`update wordbooks set title_en='Content transfer fixture' where id=${bookId}`
  const revision = await currentRevision()
  const original = await packageWithAllAudio(book, 'frozen before import')
  const replacement = await packageWithAllAudio(book, 'replace all three slots')
  expect((await runImport(original.loaded)).audio).toMatchObject({ filled: 3 })
  await (await import('@/modules/content/service')).approveWordRevision(revision.id, actor)
  const { publishWordbook } = await import('@/modules/content/release/wordbook-publishing')
  const { releaseId } = await publishWordbook(
    {
      wordbookId: bookId,
      expectedActiveReleaseId: null,
      expectedWordIds: [wordId],
      idempotencyKey: `content-transfer-${randomUUID()}`,
    },
    actor,
    storage,
  )
  const frozen =
    () => sql`select r.status,i.content_snapshot,i.snapshot_hash from wordbook_releases r
    join wordbook_release_items i on i.release_id=r.id where r.id=${releaseId}`
  const snapshot = await frozen()
  expect(snapshot).toMatchObject([
    {
      status: 'active',
      content_snapshot: {
        card: {
          reading: { audioAssetId: original.asset.id },
          pronunciation: { americanAudioAssetId: original.asset.id },
        },
        questions: expect.arrayContaining([
          expect.objectContaining({
            context: expect.objectContaining({ audioAssetId: original.asset.id }),
          }),
        ]),
      },
    },
  ])
  const question = original.loaded.manifest.revisions[0]?.audio.find(
    ({ binding }) => binding.slotKey === 'question.context',
  )
  if (!question) throw new Error('Expected question audio to queue')
  const { jobId, itemId } = await queueAudioSlot(revision.id, question.binding)
  const running = await queueAudioSlot(revision.id)
  const workerId = 'import-race-worker'
  // The Worker has captured the prior binding version before the import changes it.
  await sql`update tts_jobs set status='running',locked_by=${workerId},locked_at=now(),attempts=1 where id=${running.jobId}`
  await sql`update tts_job_items set status='running',binding_mode='replace',expected_binding_version=1 where id=${running.itemId}`
  const report = await runImport(replacement.loaded, { audioOnly: true })
  expect(report.audio).toMatchObject({ filled: 0, replaced: 3, unchanged: 0 })
  expect(report.wordbookAudio).toMatchObject([
    { wordbookCode: book.manifest.wordbooks[0]?.code, replaced: 3 },
  ])
  expect(report.queuedAudio).toEqual({ cancelledItems: 1, closedJobs: 1, leftRunning: 1 })
  expect(await sql`select status from tts_jobs where id=${jobId}`).toEqual([
    { status: 'cancelled' },
  ])
  expect(await sql`select status from tts_job_items where id=${itemId}`).toEqual([
    { status: 'cancelled' },
  ])
  const { persistTtsJobItemSuccess } = await import('@/modules/content/tts/repository')
  const capability = {
    schemaVersion: 'recipe-tts-capability.v1' as const,
    requiredSlots: [{ slotKey, language: 'en' as const, accent: 'american' as const }],
    autoGenerateByDefault: false,
  }
  const stored = await storage.getMetadata({
    bucketRole: 'media',
    objectKey: original.asset.objectKey,
  })
  await expect(
    persistTtsJobItemSuccess({
      claim: {
        jobId: running.jobId,
        workerId,
        attempt: 1,
        maxAttempts: 3,
        requestedByAdminUserId: admin.id,
        trigger: 'manual',
        execution: defaultFakeTtsExecutionSnapshot,
        items: [],
      },
      item: {
        id: running.itemId,
        revisionId: revision.id,
        capability,
        capabilityHash: stableGenerationHash(capability),
        slotKey,
        slotInstanceKey: slotKey,
        contentRef: null,
        sourceText: lemma,
        sourceTextHash: readingHash,
        language: 'en',
        accent: 'american',
        bindingMode: 'replace',
        expectedBindingVersion: 1,
      },
      stored: { ...stored, bucketRole: 'media', mimeType: 'audio/mpeg' },
      durationMs: original.asset.durationMs,
      voiceCode: 'fake',
    }),
  ).rejects.toThrow('TTS 音频槽位已经被其他任务更新')
  const history = () => sql`select b.status,b.binding_version,a.sha256 from (
      select status,binding_version,audio_asset_id from revision_audio_bindings where word_revision_id=${revision.id}
      union all
      select status,binding_version,audio_asset_id from word_pronunciation_bindings where word_id=${wordId}
    ) b join audio_assets a on a.id=b.audio_asset_id order by b.binding_version`
  const bindings = await history()
  expect(bindings).toEqual([
    ...Array.from({ length: 3 }, () => ({
      status: 'superseded',
      binding_version: 1,
      sha256: original.asset.sha256,
    })),
    ...Array.from({ length: 3 }, () => ({
      status: 'active',
      binding_version: 2,
      sha256: replacement.asset.sha256,
    })),
  ])
  expect((await storage.getObject(stored)).bytes).toEqual(new Uint8Array(original.bytes))
  expect(await frozen()).toEqual(snapshot)
  const repeated = await runImport(replacement.loaded)
  expect(repeated.audio).toMatchObject({ filled: 0, replaced: 0, unchanged: 3, objectsWritten: 0 })
  expect(repeated.ttsImportJobIds).toEqual([])
  expect(await history()).toEqual(bindings)
  expect(await frozen()).toEqual(snapshot)
})
