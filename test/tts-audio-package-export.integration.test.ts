import { randomUUID } from 'node:crypto'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { beforeAll, expect, it } from 'vitest'
import { db, sql } from '@/db/client'
import { businessDateRange } from '@/lib/business-calendar'
import { sealContentModule } from '@/modules/content/generation/content-modules/registry'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { listWords } from '@/modules/content/service'
import { planAudioPackage } from '@/modules/content/tts/audio-package-plan'
import type { AudioPackageScope } from '@/modules/content/tts/audio-package-scope'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { parseTtsExportManifestJson } from '@/modules/content/tts/export-contracts'
import {
  getTtsBulkExportPackageDownload,
  listRecentTtsBulkExportJobs,
  processNextTtsBulkExportJob,
  requestAudioPackageExport,
  summarizeAudioPackageExport,
} from '@/modules/content/tts/export-service'
import { processNextTtsImportJob } from '@/modules/content/tts/import-processor'
import {
  completeTtsImportUpload,
  prepareTtsImportUpload,
} from '@/modules/content/tts/import-service'
import { fingerprintTransferFile } from '@/modules/content-transfer/browser-upload'
import { FakeObjectStorageProvider } from '@/modules/object-storage'
import { runStorageCleanup } from '../scripts/storage/maintenance'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

const actor = { role: 'admin' as const, adminUserId: '' }
const storage = new FakeObjectStorageProvider()
const base = { kind: 'word_filter', archived: 'active' } as const
const active: Array<{ wordId: string; revisionId: string }> = []
let mainScope = base as Extract<AudioPackageScope, { kind: 'word_filter' }>
let alternateScope = mainScope

beforeAll(async () => {
  const [admin] = await sql<{ id: string }[]>`select id from admin_users limit 1`
  if (!admin) throw new Error('Missing test administrator')
  actor.adminUserId = admin.id
  const [purpose, alternatePurpose, theme, alternateTheme] = await Promise.all([
    ensureTestLearningPurpose(sql),
    ensureTestLearningPurpose(sql, '日常沟通'),
    createTestContentTheme(sql, admin.id),
    createTestContentTheme(sql, admin.id),
  ])
  mainScope = { ...base, purposeId: purpose.id, themeId: theme.themeId }
  alternateScope = { ...base, purposeId: alternatePurpose.id, themeId: alternateTheme.themeId }
  const generated = await runGenerationStages(
    validGenerationInput(),
    new MockAgentContentGenerationProvider(),
  )
  if (generated.status !== 'succeeded') throw new Error('Expected a generated content fixture')
  const modules = generated.package.modules.map((module) =>
    module.moduleType === 'practice-set'
      ? sealContentModule({
          moduleKey: module.moduleKey,
          moduleType: module.moduleType,
          schemaVersion: module.schemaVersion,
          position: module.position,
          payload: {
            ...module.payload,
            questions: module.payload.questions.map((question) => ({
              ...question,
              context: {
                ...question.context,
                text: {
                  ...question.context.text,
                  en: `${question.context.text.en} ${'A written example. '.repeat(140)}`.trim(),
                },
              },
            })),
          },
        })
      : module,
  )
  await sql.begin(async (tx) => {
    for (let i = 0; i < 53; i++) {
      const wordId = randomUUID()
      const revisionId = randomUUID()
      const lemma = `package-${i}`
      const archived = i === 51
      const alternate = i === 52
      if (i < 51) active.push({ wordId, revisionId })
      await tx`insert into words (id, lemma, normalized_lemma, created_by_admin_user_id, created_at, archived_at)
        values (${wordId}, ${lemma}, ${lemma}, ${actor.adminUserId},
          ${i === 0 ? '2026-09-14T15:59:59.999Z' : i === 2 ? '2026-09-15T16:00:00.000Z' : '2026-09-14T16:00:00.000Z'},
          ${archived ? '2026-09-16T00:00:00.000Z' : null})`
      await tx`insert into word_revisions (id, word_id, purpose_id, theme_id, theme_scope_revision_id, revision_number,
        created_by_admin_user_id, status, content_standard_key, content_standard_version, content_hash)
        values (${revisionId}, ${wordId}, ${alternate ? alternatePurpose.id : purpose.id},
          ${alternate ? alternateTheme.themeId : theme.themeId}, ${alternate ? alternateTheme.scopeId : theme.scopeId},
          1, ${actor.adminUserId}, ${i === 0 ? 'in_review' : 'draft'}, 'short-training', 'short-training.v2', ${'a'.repeat(64)})`
      for (const module of modules) {
        await tx`insert into revision_content_modules (word_revision_id,module_key,module_type,
          schema_version,position,payload,content_hash)
          values (${revisionId},${module.moduleKey},${module.moduleType},${module.schemaVersion},
            ${module.position},${JSON.stringify(module.payload)}::jsonb,${module.contentHash})`
      }
    }
  })
}, 60_000)

function manifest(bytes: Uint8Array) {
  const entry = unzipSync(bytes)['manifest.json']
  if (!entry) throw new Error('Expected a manifest')
  return parseTtsExportManifestJson(strFromU8(entry))
}

it('uses the rows and date boundaries of the word list across pages and exports all kinds on request', async () => {
  for (const scope of [
    mainScope,
    alternateScope,
    { ...mainScope, query: 'package-1, package-2' },
    { ...mainScope, contentStatus: 'in_review' as const },
    { ...mainScope, createdFrom: '2026-09-15', createdTo: '2026-09-15' },
    { ...mainScope, archived: 'all' as const },
  ]) {
    const filters = { ...scope, ...businessDateRange(scope.createdFrom, scope.createdTo) }
    const list = await listWords({ ...filters, pageSize: 20 }, actor)
    const expected = [...list.items]
    for (let page = 2; page <= Math.ceil(list.total / list.pageSize); page++)
      expected.push(...(await listWords({ ...filters, pageSize: 20, page }, actor)).items)
    const eligible = expected.filter((word) => !word.archivedAt)
    const plan = await planAudioPackage(scope, db)
    const selectedRevisions = new Set(
      eligible.flatMap((word) =>
        word.purposes.filter(({ hasContent }) => hasContent).map(({ revisionId }) => revisionId),
      ),
    )
    expect(plan.overview.words).toBe(eligible.length)
    expect(new Set(plan.positions.map(({ revision }) => revision.id))).toEqual(selectedRevisions)
    expect(plan.overview.counts['card.reading']).toBe(selectedRevisions.size)
  }
  const onlyArchived = { ...mainScope, archived: 'archived' as const }
  expect(await summarizeAudioPackageExport(onlyArchived, actor)).toMatchObject({
    words: 0,
    archivedOnly: true,
  })
  await expect(
    requestAudioPackageExport({ scope: onlyArchived, kinds: ['card.reading'] }, actor, storage),
  ).rejects.toThrow('已归档词条不参与导出')
  for (const scope of [
    { ...mainScope, contentStatus: 'typo' },
    { ...mainScope, createdFrom: '2026-02-30' },
    { ...mainScope, unrecognized: true },
  ])
    await expect(summarizeAudioPackageExport(scope, actor)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
  await expect(
    requestAudioPackageExport({ scope: mainScope, kinds: ['invalid'] }, actor, storage),
  ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

  const first = active[0]
  if (!first) throw new Error('Missing selection')
  const selected = {
    kind: 'selection' as const,
    wordIds: [first.wordId],
    revisionIds: [first.revisionId],
  }
  const overview = await summarizeAudioPackageExport(selected, actor)
  expect(overview.counts).toEqual({
    'word.pronunciation.us': 1,
    'word.pronunciation.uk': 1,
    'card.reading': 1,
    'question.context': 10,
  })
  const list = await listWords({ query: 'package-0' }, actor)
  expect(list.items[0]?.purposes[0]?.audioSlots.map(({ slotKey }) => slotKey)).toEqual([
    'word.pronunciation.us',
    'card.reading',
  ])
  const result = await requestAudioPackageExport(
    {
      scope: selected,
      kinds: ['word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context'],
    },
    actor,
    storage,
  )
  if (result.kind !== 'download') throw new Error('Expected a direct download')
  expect(manifest(result.bytes)).toHaveLength(13)
})

it('uses 500 and 501 positions to choose the method, splits and reimports an independently signed package', async () => {
  const selected = (entries: typeof active) => ({
    kind: 'selection' as const,
    wordIds: entries.map(({ wordId }) => wordId),
    revisionIds: entries.map(({ revisionId }) => revisionId),
  })
  const kinds = ['question.context']
  const direct = await requestAudioPackageExport(
    { scope: selected(active.slice(0, 50)), kinds },
    actor,
    storage,
  )
  expect(direct).toMatchObject({ kind: 'download', itemCount: 500 })
  expect(await sql`select id from tts_bulk_export_jobs`).toEqual([])

  const last = active[50]
  if (!last) throw new Error('Missing last fixture')
  const plan = await planAudioPackage(selected([last]), db)
  const queued = plan.positions
    .filter(({ item }) => item.slotKey === 'question.context')
    .slice(0, 9)
  const id = randomUUID()
  const capability = {
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [{ slotKey: 'question.context', language: 'en', accent: 'american' }],
    autoGenerateByDefault: false,
  }
  await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,requested_by_admin_user_id)
    values (${id},'manual','pending',${JSON.stringify(defaultFakeTtsExecutionSnapshot)}::jsonb,${actor.adminUserId})`
  for (const [{ item }, position] of queued.map((slot, index) => [slot, index + 1] as const)) {
    await sql`insert into tts_job_items (tts_job_id,word_revision_id,position,slot_key,slot_instance_key,source_text,
      source_text_hash,capability_hash,capability_snapshot,language,accent,status,content_ref)
      values (${id},${last.revisionId},${position},${item.slotKey},${item.slotInstanceKey},'fixture',
      ${item.sourceTextHash},${stableGenerationHash(capability)},${JSON.stringify(capability)}::jsonb,'en','american',
      ${position % 2 ? 'pending' : 'running'},${item.contentRef})`
  }
  expect((await summarizeAudioPackageExport(mainScope, actor)).counts['question.context']).toBe(501)
  const job = await requestAudioPackageExport({ scope: mainScope, kinds }, actor, storage)
  if (job.kind !== 'background') throw new Error('Expected a background export')
  await expect(
    processNextTtsBulkExportJob({ workerId: 'package-export-test', storage }),
  ).resolves.toEqual({
    status: 'succeeded',
    jobId: job.jobId,
  })
  const [record] = await listRecentTtsBulkExportJobs(actor)
  const packages = record?.packages ?? []
  expect(packages.length).toBeGreaterThan(1)
  expect(packages.reduce((sum, item) => sum + item.itemCount, 0)).toBe(501)
  const exported = []
  for (const pack of packages) {
    const file = await getTtsBulkExportPackageDownload(
      job.jobId,
      actor,
      storage,
      String(pack.number),
    )
    if (file.kind !== 'inline') throw new Error('Expected inline fixture bytes')
    exported.push({ ...file, rows: manifest(file.bytes) })
  }
  const revisions = exported.flatMap(({ rows }) => [
    ...new Set(rows.map((row) => ('revisionId' in row ? row.revisionId : ''))),
  ])
  expect(new Set(revisions).size).toBe(revisions.length)
  const all = exported.flatMap(({ rows }) => rows)
  expect(all).toHaveLength(501)
  expect(
    all.filter((row) => 'revisionId' in row && row.revisionId === last.revisionId),
  ).toHaveLength(1)
  const firstPackage = exported.find(({ rows }) =>
    rows.some((row) => 'revisionId' in row && row.revisionId !== last.revisionId),
  )
  const firstRow = firstPackage?.rows.find(
    (row) => 'revisionId' in row && row.revisionId !== last.revisionId,
  )
  if (!firstPackage || !firstRow) throw new Error('Missing package fixture')
  const frame = Buffer.alloc(417)
  frame.set([255, 251, 144, 0])
  const bytes = zipSync({
    ...unzipSync(firstPackage.bytes),
    [firstRow.audioFile]: Buffer.concat([frame, frame]),
  })
  const blob = new Blob([Uint8Array.from(bytes)])
  const { importJobId } = await prepareTtsImportUpload(
    {
      fileName: 'filled.zip',
      byteSize: bytes.length,
      fingerprint: await fingerprintTransferFile(blob),
    },
    actor,
    storage,
  )
  const [upload] = await sql<{ upload_id: string; object_key: string }[]>`
    select upload_id, object_key from tts_import_jobs where id = ${importJobId}
  `
  if (!upload) throw new Error('Missing upload fixture')
  await storage.multipartTransfer.putPart?.(
    { objectKey: upload.object_key, uploadId: upload.upload_id },
    1,
    bytes.length,
    blob.stream(),
  )
  await completeTtsImportUpload(importJobId, actor, storage)
  await expect(
    processNextTtsImportJob({ workerId: 'package-roundtrip', storage }),
  ).resolves.toEqual({ status: 'succeeded', ttsImportJobId: importJobId })
  expect(await sql`select succeeded_count from tts_import_jobs where id = ${importJobId}`).toEqual([
    { succeeded_count: 1 },
  ])
  const after = await listWords({ query: firstRow.word }, actor)
  expect(
    after.items.find((word) => word.lemma === firstRow.word)?.purposes[0]?.audioSlots,
  ).toContainEqual({ slotKey: 'question.context', accent: 'american' })
  await expect(
    requestAudioPackageExport(
      { scope: { ...mainScope, contentStatus: 'approved' }, kinds },
      actor,
      storage,
    ),
  ).rejects.toMatchObject({ code: 'INVALID_STATE' })
  expect(await sql`select id from tts_bulk_export_jobs`).toEqual([{ id: job.jobId }])
  await sql`update tts_bulk_export_jobs set created_at = now() - interval '8 days' where id = ${job.jobId}`
  expect((await runStorageCleanup({ storage })).transferPurged).toBe(packages.length)
  await expect(
    getTtsBulkExportPackageDownload(job.jobId, actor, storage, '1'),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' })
}, 60_000)
