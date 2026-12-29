import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { createDefaultVocabularyTrainingTtsCapability } from '@/modules/content/generation/tts-capabilities'
import * as content from '@/modules/content/revision-content-service'
import {
  getTtsBatch,
  getTtsJobDetail,
  listRecentTtsJobs,
  listTtsBatchVersions,
} from '@/modules/content/tts/admin-query'
import { createTtsJobBatch } from '@/modules/content/tts/batch-service'
import { ContextaTtsProvider } from '@/modules/content/tts/contexta-tts-provider'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { processNextTtsJob } from '@/modules/content/tts/processor'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import type { TtsProvider } from '@/modules/content/tts/providers'
import { createManualTtsJob, retryFailedTtsJobs } from '@/modules/content/tts/service'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import { loadAudioTaskGroups, loadAudioTaskIndex } from '@/modules/content/tts/task-groups'
import { FakeObjectStorageProvider } from '@/modules/object-storage/fake-provider'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'

vi.mock('@/modules/object-storage/runtime', async () => {
  const { FakeObjectStorageProvider } = await import('@/modules/object-storage/fake-provider')
  return {
    getObjectStorageProvider: () => new FakeObjectStorageProvider(),
    getResourceStorageProvider: async () => new FakeObjectStorageProvider(),
  }
})

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test')
  throw new Error('Batch tests require contexta_test')
const sql = postgres(url, { max: 1 })
const tag = randomUUID().slice(0, 8)
const sourceId = randomUUID()
const purposeId = randomUUID()
const lemmas = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((name) => `batch${name}${tag}`)
const wordIds: string[] = lemmas.map(() => randomUUID())
const revisionIds: string[] = lemmas.map(() => randomUUID())
const [first, second, third, fourth, fifth] = revisionIds as [
  string,
  string,
  string,
  string,
  string,
]
const batchId: string = randomUUID()
const splitJobId = randomUUID()
const lastJobId = randomUUID()
const ownJobId = randomUUID()
let adminId: string
const actor = () => ({ adminUserId: adminId, role: 'admin' as const, requestId: randomUUID() })

const capability = createDefaultVocabularyTrainingTtsCapability()
let inputs: ReturnType<typeof extractTtsSourceInputs>

async function insertJob(id: string, status: string, batch: string | null) {
  await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,batch_id,requested_by_admin_user_id)
    values (${id},'manual',${status},${sql.json(defaultFakeTtsExecutionSnapshot)},${batch},${adminId})`
}

async function insertItem(jobId: string, revisionId: string, position: number, status: string) {
  const source = inputs[(position - 1) % inputs.length]
  if (!source) throw new Error('Missing audio slot fixture')
  await sql`insert into tts_job_items
    (tts_job_id,word_revision_id,position,slot_key,slot_instance_key,content_ref,source_text,
      source_text_hash,capability_hash,capability_snapshot,language,accent,binding_mode,status)
    values (${jobId},${revisionId},${position},${source.slotKey},${source.slotInstanceKey},
      ${source.contentRef},${source.sourceText},${source.sourceTextHash},${'a'.repeat(64)},
      ${sql.json(capability)},${source.language},${source.accent},'replace',${status})`
}

beforeAll(async () => {
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test administrator')
  adminId = admin.id
  await sql`insert into content_sources (id,name,kind,license_note,created_by_admin_user_id)
    values (${sourceId},${sourceId},'manual','test',${adminId})`
  const { themeId, scopeId } = await createTestContentTheme(sql, adminId)
  await sql`insert into learning_purposes (id,code,name,normalized_name)
    values (${purposeId},${purposeId},${purposeId},${purposeId})`
  for (const [index, lemma] of lemmas.entries()) {
    await sql`insert into words (id,lemma,normalized_lemma,created_by_admin_user_id)
      values (${wordIds[index] ?? ''},${lemma},${wordIds[index] ?? ''},${adminId})`
    await sql`insert into word_revisions (id,word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id)
      values (${revisionIds[index] ?? ''},${wordIds[index] ?? ''},${purposeId},${themeId},${scopeId},1,${adminId})`
  }

  const input = validGenerationInput()
  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Expected generated package fixture')
  inputs = extractTtsSourceInputs({
    capability,
    packageValue: generated.package,
    lemma: input.word.lemma,
  })
  vi.spyOn(content, 'loadRevisionContentPackage').mockImplementation(async (id) => ({
    revision: {
      id,
      wordId: wordIds[revisionIds.indexOf(id)] ?? '',
      lemma: input.word.lemma,
      status: 'draft',
      creationMethod: 'manual',
      generationRunId: null,
      sourceRevisionId: null,
      approvedGenerationSchemeId: null,
      contentStandardKey: null,
      contentStandardVersion: null,
      contentHash: null,
    },
    packageValue: generated.package,
  }))

  // One bulk replacement split into two jobs: the first word is done, the second has a failed
  // slot, the third is still running. The first word also has a failed job of its own.
  await sql`insert into tts_job_batches (id,scope,mode,slot_keys,revision_count,requested_by_admin_user_id)
    values (${batchId},'selection','replace',${['word.pronunciation.us']},3,${adminId})`
  await insertJob(splitJobId, 'failed', batchId)
  await insertItem(splitJobId, first, 1, 'succeeded')
  await insertItem(splitJobId, first, 2, 'succeeded')
  await insertItem(splitJobId, second, 3, 'succeeded')
  await insertItem(splitJobId, second, 4, 'failed')
  await insertJob(lastJobId, 'running', batchId)
  await insertItem(lastJobId, third, 1, 'running')
  await insertJob(ownJobId, 'failed', null)
  await insertItem(ownJobId, first, 1, 'failed')
})

afterAll(async () => {
  vi.restoreAllMocks()
  const jobs = (
    await sql<Array<{ id: string }>>`
      select distinct tts_job_id as id from tts_job_items where word_revision_id in ${sql(revisionIds)}`
  ).map((job) => job.id)
  const batches = (
    await sql<Array<{ id: string }>>`
      select distinct batch_id as id from tts_jobs where id in ${sql(jobs)} and batch_id is not null`
  ).map((batch) => batch.id)
  const assets = (
    await sql<Array<{ id: string }>>`
      select audio_asset_id as id from revision_audio_bindings where word_revision_id in ${sql(revisionIds)}`
  ).map((asset) => asset.id)
  await sql`delete from revision_audio_bindings where word_revision_id in ${sql(revisionIds)}`
  await sql`update tts_job_items set audio_asset_id = null where tts_job_id in ${sql(jobs)}`
  if (assets.length) await sql`delete from audio_assets where id in ${sql(assets)}`
  await sql`delete from tts_provider_calls where tts_job_id in ${sql(jobs)}`
  await sql`delete from tts_job_items where tts_job_id in ${sql(jobs)}`
  // Retries point at their source job, so they go first.
  await sql`delete from tts_jobs where id in ${sql(jobs)} and retry_of_tts_job_id is not null`
  await sql`delete from tts_jobs where id in ${sql(jobs)}`
  await sql`delete from tts_job_batches where id in ${sql([batchId, ...batches])}`
  await sql`delete from word_revisions where id in ${sql(revisionIds)}`
  await sql`delete from words where id in ${sql(wordIds)}`
  await sql`delete from learning_purposes where id=${purposeId}`
  // Owned theme history is removed by isolated schema teardown.
  await sql.end()
  await (await import('@/db/client')).sql.end()
})

describe('bulk audio batches in the task center', () => {
  it('sends the latest approved or populated draft phonetics for local word requests only', async () => {
    const revisionValues = [
      [first, 2, 'approved', '/previous-us/', '/previous-uk/'],
      [first, 3, 'approved', '/pɚˈmɪt/', '/pəˈmɪt/'],
      [first, 4, 'draft', '/different-us/', '/different-uk/'],
      [second, 2, 'draft', '/older-us/', '/older-uk/'],
      [second, 3, 'draft', '/kənˈtɛnt/', '/kənˈtent/'],
      [second, 4, 'draft', null, null],
    ] as const
    const revisionFixtures = revisionValues.map(([base, number, status, us, uk]) => ({
      id: randomUUID(),
      base,
      number,
      status,
      us,
      uk,
    }))
    const wordFixtures = [
      { text: 'permit', slot: 'word.pronunciation.us', word: wordIds[0], accent: 'american' },
      { text: 'permit', slot: 'word.pronunciation.uk', revision: first, accent: 'british' },
      { text: 'content', slot: 'word.pronunciation.us', word: wordIds[1], accent: 'american' },
      { text: 'unseeded', slot: 'word.pronunciation.us', word: wordIds[2], accent: 'american' },
      { text: 'reading', slot: 'card.reading', revision: first, accent: 'american' },
      { text: 'question', slot: 'question.context', revision: first, accent: 'american' },
    ]
    const availableAt = new Date('2000-01-01T00:00:00Z')
    const bodies: Array<{ text: string; phonetic?: string }> = []
    const local = new ContextaTtsProvider({
      providerCode: 'fixture-local-speech',
      baseUrl: 'http://127.0.0.1:8808',
      credentials: 'fixture'.repeat(5),
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)))
        return Response.json({ code: 'INVALID_REQUEST' }, { status: 422 })
      },
    })
    const fake = {
      adapterKey: 'fake',
      providerCode: defaultFakeTtsExecutionSnapshot.provider.providerCode,
      synthesize: vi.fn<TtsProvider['synthesize']>().mockRejectedValue(
        new TtsProviderError({
          message: 'Fixture stops after the request',
          code: 'TTS_PROVIDER_INVALID_REQUEST',
          category: 'invalid_request',
          retryable: false,
        }),
      ),
    }
    const jobs = [
      { id: randomUUID(), provider: local, fixtures: wordFixtures },
      { id: randomUUID(), provider: fake, fixtures: wordFixtures.slice(0, 1) },
    ]
    const jobIds = jobs.map((job) => job.id)
    try {
      for (const { id, base, number, status, us, uk } of revisionFixtures) {
        const createdAt = new Date(Date.UTC(2025, 0, number))
        await sql`insert into word_revisions
          (id,word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,status,created_by_admin_user_id,created_at)
          select ${id},word_id,purpose_id,theme_id,theme_scope_revision_id,${number},${status},${adminId},${createdAt}
          from word_revisions where id = ${base}`
        if (us && uk) {
          await sql`insert into revision_content_modules
            (word_revision_id,module_key,module_type,schema_version,position,payload,content_hash)
            values (${id},'pronunciation-main','pronunciation','pronunciation.v1',1,${sql.json({ ipa: us, us, uk })},${'b'.repeat(64)})`
        }
      }

      for (const { id: jobId, provider, fixtures } of jobs) {
        const snapshot = {
          ...defaultFakeTtsExecutionSnapshot,
          provider: {
            adapterKey: provider.adapterKey,
            providerCode: provider.providerCode,
            voiceCode: 'reader',
          },
        }
        await sql`insert into tts_jobs (id,trigger,execution_snapshot,available_at,requested_by_admin_user_id)
          values (${jobId},'manual',${sql.json(snapshot)},${availableAt},${adminId})`
        for (const [position, fixture] of fixtures.entries()) {
          await sql`insert into tts_job_items
            (tts_job_id,word_id,word_revision_id,position,slot_key,slot_instance_key,source_text,
              source_text_hash,capability_hash,capability_snapshot,language,accent)
            values (${jobId},${fixture.word ?? null},${fixture.revision ?? null},${position + 1},${fixture.slot},
              ${fixture.slot},${fixture.text},${'c'.repeat(64)},${'b'.repeat(64)},${sql.json(capability)},'en',${fixture.accent})`
        }
        await expect(
          processNextTtsJob({
            workerId: 'phonetic-integration',
            now: availableAt,
            provider,
            storage: new FakeObjectStorageProvider(),
          }),
        ).resolves.toMatchObject({ ttsJobId: jobId, status: 'failed' })
      }

      expect(bodies.map(({ text, phonetic }) => [text, phonetic])).toEqual([
        ['permit', '/pɚˈmɪt/'],
        ['permit', '/pəˈmɪt/'],
        ['content', '/kənˈtɛnt/'],
        ['unseeded', undefined],
        ['reading', undefined],
        ['question', undefined],
      ])
      expect(fake.synthesize).toHaveBeenCalledTimes(1)
      expect(fake.synthesize.mock.calls[0]?.[0]).not.toHaveProperty('phonetic')
    } finally {
      await sql`delete from tts_provider_calls where tts_job_id in ${sql(jobIds)}`
      await sql`delete from tts_job_items where tts_job_id in ${sql(jobIds)}`
      await sql`delete from tts_jobs where id in ${sql(jobIds)}`
      await sql`delete from word_revisions where id in ${sql(revisionFixtures.map((revision) => revision.id))}`
    }
  })

  it('shows a batch as one task, counted per audio item and per word', async () => {
    const [batch] = await loadAudioTaskGroups(undefined, { taskKeys: [`batch:${batchId}`] })
    expect(batch).toMatchObject({
      key: `batch:${batchId}`,
      batchId,
      revisionId: null,
      status: 'running',
      itemCount: 5,
      succeededCount: 3,
      failedCount: 1,
      runningCount: 1,
      retryJobIds: [splitJobId],
      retryBlockedReason: null,
      wordCounts: { total: 3, succeeded: 1, failed: 1, running: 1, pending: 0, cancelled: 0 },
    })
    expect(new Set(batch?.jobIds)).toEqual(new Set([splitJobId, lastJobId]))
    expect(batch?.attempts).toHaveLength(2)

    // The first word's own job stays a per-version task beside the batch.
    const [own] = await loadAudioTaskGroups(undefined, { taskKeys: [`revision:${first}:replace`] })
    expect(own).toMatchObject({ batchId: null, jobIds: [ownJobId], itemCount: 1, failedCount: 1 })

    const row = await getTtsBatch(actor(), batchId)
    expect(row).toMatchObject({
      taskKey: `batch:${batchId}`,
      wordCount: 3,
      batch: {
        id: batchId,
        scope: 'selection',
        wordbookId: null,
        mode: 'replace',
        slotKeys: ['word.pronunciation.us'],
      },
    })
    expect(row?.words.map((word) => word.lemma)).toEqual(lemmas.slice(0, 3))
  })

  it('finds a batch by any of its words and lists the words inside it', async () => {
    const found = await loadAudioTaskIndex({
      status: 'all',
      trigger: 'all',
      search: lemmas[2] ?? '',
    })
    expect(found).toEqual([`batch:${batchId}`])
    // Several entries match whole words only, in the list and inside the batch.
    const several = `${lemmas[1]?.toUpperCase()}，${lemmas[2]}、batchalpha`
    expect(await loadAudioTaskIndex({ status: 'all', trigger: 'all', search: several })).toEqual([
      `batch:${batchId}`,
    ])
    const inside = await listTtsBatchVersions(actor(), batchId, {
      page: 1,
      search: several,
      status: 'all',
    })
    expect(inside.items.flatMap((item) => item.words.map((word) => word.lemma)).sort()).toEqual(
      [lemmas[1], lemmas[2]].sort(),
    )
    // The first word's own failed job is filtered out; the running batch is found by its words.
    const running = await loadAudioTaskIndex({ status: 'running', trigger: 'all', search: tag })
    expect(running).toEqual([`batch:${batchId}`])

    const versions = await listTtsBatchVersions(actor(), batchId, {
      page: 1,
      search: '',
      status: 'all',
    })
    expect(versions.total).toBe(3)
    expect(
      Object.fromEntries(versions.items.map((item) => [item.taskRevisionId, item.status])),
    ).toEqual({ [first]: 'succeeded', [second]: 'failed', [third]: 'running' })
    // Inside the batch a word counts only the batch's jobs, not its own job.
    expect(versions.items.find((item) => item.taskRevisionId === first)).toMatchObject({
      itemCount: 2,
      failedCount: 0,
      attemptCount: 1,
    })
    const onlyFailed = await listTtsBatchVersions(actor(), batchId, {
      page: 1,
      search: '',
      status: 'failed',
    })
    expect(onlyFailed.items.map((item) => item.taskRevisionId)).toEqual([second])

    // The batch row describes the word executed last: the one still generating.
    const listed = await listRecentTtsJobs(actor(), {
      page: 1,
      search: tag,
      status: 'all',
      trigger: 'all',
    })
    const lastWord = listed.items.find((item) => item.batch?.id === batchId)?.batch?.lastWord
    expect(lastWord).toMatchObject({ taskRevisionId: third, status: 'running' })
    expect(lastWord?.words[0]?.lemma).toBe(lemmas[2])

    // A word's failing audio is named for the drawer.
    expect(versions.items.find((item) => item.taskRevisionId === second)?.currentFailure).toEqual({
      label: expect.any(String),
      message: null,
    })

    // Inside a batch a word's elapsed time is its own provider calls, not the whole job's.
    const [firstItem, secondItem] = await sql<Array<{ id: string; hash: string }>>`
      select id, source_text_hash as hash from tts_job_items
      where tts_job_id = ${splitJobId} and word_revision_id = ${first} order by position`
    if (!firstItem || !secondItem) throw new Error('Expected the first word items')
    for (const [item, start, end] of [
      [firstItem, '2026-12-11T01:00:00Z', '2026-12-11T01:00:02Z'],
      [secondItem, '2026-12-11T01:00:02Z', '2026-12-11T01:00:05Z'],
    ] as const) {
      await sql`insert into tts_provider_calls
        (tts_job_id, tts_job_item_id, attempt, status, adapter_key, provider_code, voice_code,
          source_text_hash, started_at, completed_at)
        values (${splitJobId}, ${item.id}, 1, 'succeeded', 'fake', 'fake', 'fake', ${item.hash},
          ${start}, ${end})`
    }
    const [timed] = await loadAudioTaskGroups(undefined, {
      batchId,
      taskKeys: [`revision:${first}`],
    })
    expect(timed?.attempts[0]).toMatchObject({
      startedAt: new Date('2026-12-11T01:00:00Z'),
      completedAt: new Date('2026-12-11T01:00:05Z'),
      itemLabels: [expect.any(String), expect.any(String)],
    })

    const detail = await getTtsJobDetail(actor(), splitJobId, second)
    expect(detail?.job).toMatchObject({ taskRevisionId: second, itemCount: 2, failedCount: 1 })
    expect(detail?.items.map((item) => item.status).sort()).toEqual(['failed', 'succeeded'])
  })

  it('keeps retries of a batch inside the batch', async () => {
    const result = await retryFailedTtsJobs([splitJobId], actor())
    expect(result).toMatchObject({ created: 1, errors: [] })
    const children = await sql<Array<{ batch_id: string }>>`
      select batch_id from tts_jobs where retry_of_tts_job_id = ${splitJobId}`
    expect(children).toEqual([{ batch_id: batchId }])
    const [batch] = await loadAudioTaskGroups(undefined, { taskKeys: [`batch:${batchId}`] })
    expect(batch).toMatchObject({
      status: 'running',
      failedCount: 0,
      pendingCount: 1,
      retryJobIds: [],
      wordCounts: { total: 3, succeeded: 1, failed: 0, pending: 1, running: 1 },
    })
    expect(batch?.jobIds).toHaveLength(3)
  })

  it('settles a batch word whose audio was outdated by an edit and voiced again elsewhere', async () => {
    const source = inputs[0]
    if (!source) throw new Error('Missing audio slot fixture')
    const outdatedBatch = randomUUID()
    const batchJob = randomUUID()
    const laterJob = randomUUID()
    await sql`insert into tts_job_batches (id,scope,mode,slot_keys,revision_count,requested_by_admin_user_id)
      values (${outdatedBatch},'selection','replace',${[source.slotKey]},1,${adminId})`
    await insertJob(batchJob, 'succeeded', outdatedBatch)
    await insertJob(laterJob, 'succeeded', null)
    // The batch voiced the old text; an edit changed the text and a later job voiced it again.
    const voice = async (jobId: string, textHash: string, version: number, status: string) => {
      const assetId = randomUUID()
      await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
        values (${assetId},'fake','media',${`audio/batch/${assetId}.mp3`},${assetId.replaceAll('-', '').padEnd(64, '0')},'audio/mpeg',1,800,'tts_generation',${jobId})`
      const [item] = await sql<Array<{ id: string }>>`insert into tts_job_items
        (tts_job_id,word_revision_id,position,slot_key,slot_instance_key,content_ref,source_text,
          source_text_hash,capability_hash,capability_snapshot,language,accent,binding_mode,status,audio_asset_id)
        values (${jobId},${fifth},1,${source.slotKey},${source.slotInstanceKey},${source.contentRef},
          ${source.sourceText},${textHash},${'a'.repeat(64)},${sql.json(capability)},${source.language},
          ${source.accent},'replace','succeeded',${assetId}) returning id`
      await sql`insert into revision_audio_bindings(word_revision_id,slot_key,slot_instance_key,source_text_hash,audio_asset_id,bound_by_tts_job_item_id,binding_version,status)
        values (${fifth},${source.slotKey},${source.slotInstanceKey},${textHash},${assetId},${item?.id ?? ''},${version},${status})`
    }
    await voice(batchJob, 'c'.repeat(64), 1, 'superseded')
    await voice(laterJob, 'd'.repeat(64), 2, 'stale')
    const load = async () =>
      (await loadAudioTaskGroups(undefined, { taskKeys: [`batch:${outdatedBatch}`] }))[0]

    // Newer text without valid audio still needs handling.
    expect(await load()).toMatchObject({ status: 'failed', failedCount: 1 })

    await sql`update revision_audio_bindings set status = 'active'
      where word_revision_id = ${fifth} and binding_version = 2`
    expect(await load()).toMatchObject({
      status: 'succeeded',
      succeededCount: 1,
      failedCount: 0,
      retryJobIds: [],
      wordCounts: { total: 1, succeeded: 1, failed: 0 },
    })
  })

  it('settles an old pronunciation replacement once the word is voiced again', async () => {
    const source = inputs.find((input) => input.slotKey === 'word.pronunciation.us')
    if (!source) throw new Error('Missing pronunciation fixture')
    const wordId = wordIds[2] ?? ''
    const oldBatch = randomUUID()
    const oldJob = randomUUID()
    const newJob = randomUUID()
    await sql`insert into tts_job_batches (id,scope,mode,slot_keys,revision_count,requested_by_admin_user_id)
      values (${oldBatch},'selection','replace',${[source.slotKey]},1,${adminId})`
    await insertJob(oldJob, 'failed', oldBatch)
    await insertJob(newJob, 'succeeded', null)
    const assets: string[] = []
    // Pronunciation items named a revision before ADR 0117; now they name the word.
    const insertPronunciation = async (jobId: string, wordLevel: boolean) => {
      const [item] = await sql<Array<{ id: string }>>`insert into tts_job_items
        (tts_job_id,word_revision_id,word_id,position,slot_key,slot_instance_key,source_text,
          source_text_hash,capability_hash,capability_snapshot,language,accent,binding_mode,status,created_at)
        values (${jobId},${wordLevel ? null : third},${wordLevel ? wordId : null},1,${source.slotKey},
          ${source.slotInstanceKey},${source.sourceText},${source.sourceTextHash},${'a'.repeat(64)},
          ${sql.json(capability)},${source.language},${source.accent},'replace',
          ${wordLevel ? 'succeeded' : 'failed'},now() - ${wordLevel ? '1 hour' : '1 day'}::interval) returning id`
      return item?.id ?? ''
    }
    const bind = async (itemId: string, version: number, age: string) => {
      const assetId = randomUUID()
      assets.push(assetId)
      await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
        values (${assetId},'fake','media',${`audio/batch/${assetId}.mp3`},${assetId.replaceAll('-', '').padEnd(64, '0')},'audio/mpeg',1,800,'tts_generation',${newJob})`
      await sql`update word_pronunciation_bindings set status = 'superseded' where word_id = ${wordId}`
      await sql`insert into word_pronunciation_bindings(word_id,accent,source_text_hash,audio_asset_id,bound_by_tts_job_item_id,binding_version,created_at)
        values (${wordId},'american',${source.sourceTextHash},${assetId},${itemId},${version},now() - ${age}::interval)`
    }
    const load = async () =>
      (await loadAudioTaskGroups(undefined, { taskKeys: [`batch:${oldBatch}`] }))[0]
    await insertPronunciation(oldJob, false)
    const newItem = await insertPronunciation(newJob, true)

    // The audio it was meant to replace does not settle it; audio voiced afterwards does.
    await bind(newItem, 1, '2 days')
    expect(await load()).toMatchObject({ status: 'failed', failedCount: 1 })
    await bind(newItem, 2, '1 hour')
    expect(await load()).toMatchObject({ status: 'succeeded', failedCount: 0, retryJobIds: [] })

    await sql`delete from word_pronunciation_bindings where word_id = ${wordId}`
    await sql`delete from audio_assets where id in ${sql(assets)}`
    await sql`delete from tts_job_items where tts_job_id = ${newJob}`
    await sql`delete from tts_jobs where id = ${newJob}`
  })

  it('creates one batch per bulk operation and none when nothing was created', async () => {
    const created = await createTtsJobBatch(
      { revisionIds: [fourth], mode: 'fill_missing', scope: 'selection' },
      actor(),
    )
    expect(created).toMatchObject({ jobCount: 1, revisionCount: 1, errors: [] })
    expect(created.batchId).toEqual(expect.any(String))
    const [stored] = await sql<Array<{ revision_count: number; jobs: number }>>`
      select b.revision_count, (select count(*)::int from tts_jobs j where j.batch_id = b.id) as jobs
      from tts_job_batches b where b.id = ${created.batchId}`
    expect(stored).toEqual({ revision_count: 1, jobs: 1 })

    // The same words are already being processed: no job, and no empty batch is left behind.
    const [before] = await sql<Array<{ count: number }>>`
      select count(*)::int from tts_job_batches where requested_by_admin_user_id = ${adminId}`
    const repeated = await createTtsJobBatch(
      { revisionIds: [fourth], mode: 'fill_missing', scope: 'selection' },
      actor(),
    )
    expect(repeated).toMatchObject({ batchId: null, jobCount: 0 })
    const [after] = await sql<Array<{ count: number }>>`
      select count(*)::int from tts_job_batches where requested_by_admin_user_id = ${adminId}`
    expect(after?.count).toBe(before?.count)
  })

  it('fills audio that is stale or whose file is gone, even when its text is unchanged', async () => {
    const source = inputs.find((input) => input.slotKey === 'card.reading')
    if (!source) throw new Error('Missing reading audio fixture')
    const bind = async (revisionId: string, status: string, fileDeleted = false) => {
      const assetId = randomUUID()
      await sql`insert into audio_assets(id,storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id,object_deleted_at)
        values (${assetId},'fake','media',${`audio/batch/${assetId}.mp3`},${assetId.replaceAll('-', '').padEnd(64, '0')},'audio/mpeg',1,800,'tts_generation',${ownJobId},${fileDeleted ? new Date() : null})`
      await sql`insert into revision_audio_bindings
        (word_revision_id,slot_key,slot_instance_key,content_ref,source_text_hash,audio_asset_id,status,bound_by_tts_job_item_id)
        select ${revisionId},${source.slotKey},${source.slotInstanceKey},${source.contentRef},
          ${source.sourceTextHash},${assetId},${status},id
        from tts_job_items where tts_job_id = ${ownJobId} limit 1`
    }
    // The usable reading must not vouch for the other two.
    await bind(third, 'active')
    await bind(second, 'stale')
    await bind(fifth, 'active', true)

    const { jobId } = await createManualTtsJob(
      { revisionIds: [second, third, fifth], mode: 'fill_missing', slotKeys: ['card.reading'] },
      actor(),
    )
    const items = await sql<Array<{ revision: string }>>`
      select word_revision_id as revision from tts_job_items where tts_job_id = ${jobId}`
    expect(items.map((item) => item.revision).sort()).toEqual([second, fifth].sort())
  })
})
