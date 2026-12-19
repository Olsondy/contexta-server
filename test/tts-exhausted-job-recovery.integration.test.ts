import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WORKER_LOST_EXHAUSTED_MESSAGE } from '@/lib/job-lock-renewal'
import { getTtsJobDetail, listRecentTtsJobs } from '@/modules/content/tts/admin-query'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { processNextTtsBulkExportJob } from '@/modules/content/tts/export-service'
import { processNextTtsImportJob } from '@/modules/content/tts/import-processor'
import {
  claimNextTtsJob,
  deferUnavailableTtsJob,
  failTtsProviderCall,
  startTtsProviderCall,
} from '@/modules/content/tts/repository'
import { FakeObjectStorageProvider } from '@/modules/object-storage/fake-provider'
import { expectAudioTaskListMatchesFullScan } from './fixtures/audio-task-equivalence'
import { createTestContentTheme } from './fixtures/content-theme'

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test')
  throw new Error('Recovery tests require contexta_test')
const sql = postgres(url, { max: 1 })

// A fixed clock far in the past keeps the claims away from rows left by other suites.
const lockedAt = new Date('2000-01-01T00:00:00.000Z')
const now = new Date('2000-01-01T00:10:00.000Z')
const hash = 'a'.repeat(64)
const ids = {
  source: randomUUID(),
  purpose: randomUUID(),
  word: randomUUID(),
  revision: randomUUID(),
  ttsJob: randomUUID(),
  ttsItem: randomUUID(),
  ttsCall: randomUUID(),
  retryJob: randomUUID(),
  concurrentJob: randomUUID(),
  outageJob: randomUUID(),
  outageItem: randomUUID(),
  exportJob: randomUUID(),
  importJob: randomUUID(),
  importItem: randomUUID(),
}
let themeId: string
let scopeId: string
let adminId: string
const pageJobs = Array.from({ length: 22 }, () => randomUUID())
const pageRevisions: string[] = pageJobs.map(() => randomUUID())

async function insert(table: string, row: Record<string, unknown>) {
  await sql`insert into ${sql(table)} ${sql(row as Record<string, string>)}`
}

function stale(attempts: number) {
  return {
    status: 'running',
    attempts,
    max_attempts: 3,
    available_at: lockedAt,
    locked_at: lockedAt,
    locked_by: 'lost-worker',
    requested_by_admin_user_id: adminId,
  }
}

const ttsItem = (id: string, jobId: string, status: string) => ({
  id,
  tts_job_id: jobId,
  word_revision_id: ids.revision,
  position: 1,
  slot_key: 'word.pronunciation.us',
  slot_instance_key: 'word.pronunciation.us',
  source_text: 'ubiquitous',
  source_text_hash: hash,
  capability_hash: hash,
  capability_snapshot: sql.json({}),
  language: 'en',
  accent: 'american',
  status,
})

beforeAll(async () => {
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Test administrator is missing')
  adminId = admin.id
  await insert('content_sources', {
    id: ids.source,
    name: ids.source,
    kind: 'manual',
    license_note: 'test',
    created_by_admin_user_id: adminId,
  })
  ;({ themeId, scopeId } = await createTestContentTheme(sql, adminId))
  await insert('learning_purposes', {
    id: ids.purpose,
    code: `purpose-${ids.purpose.replaceAll('-', '').slice(0, 24)}`,
    name: ids.purpose,
    normalized_name: ids.purpose,
  })
  await insert('words', {
    id: ids.word,
    lemma: `audio-${ids.word}`,
    normalized_lemma: ids.word,
    created_by_admin_user_id: adminId,
  })
  await insert('word_revisions', {
    theme_id: themeId,
    theme_scope_revision_id: scopeId,
    id: ids.revision,
    word_id: ids.word,
    purpose_id: ids.purpose,
    revision_number: 1,
    created_by_admin_user_id: adminId,
  })
  await insert('tts_jobs', {
    id: ids.ttsJob,
    trigger: 'manual',
    execution_snapshot: sql.json({}),
    ...stale(3),
  })
  await insert('tts_job_items', ttsItem(ids.ttsItem, ids.ttsJob, 'running'))
  await insert('tts_provider_calls', {
    id: ids.ttsCall,
    tts_job_id: ids.ttsJob,
    tts_job_item_id: ids.ttsItem,
    attempt: 3,
    adapter_key: 'fake',
    provider_code: 'fake',
    voice_code: 'fake',
    supplier_voice_id: 'fake',
    source_text_hash: hash,
  })
  await insert('tts_bulk_export_jobs', {
    id: ids.exportJob,
    scope_snapshot: sql.json({}),
    ...stale(3),
  })
  await insert('tts_import_jobs', {
    id: ids.importJob,
    storage_backend: 'fake',
    object_key: `tts/imports/${ids.importJob}.zip`,
    sha256: hash,
    byte_size: 1,
    upload_completed_at: lockedAt,
    ...stale(3),
  })
  await insert('tts_import_items', {
    id: ids.importItem,
    tts_import_job_id: ids.importJob,
    manifest_item_id: randomUUID(),
    word_revision_id: ids.revision,
    slot_instance_key: 'word.pronunciation.us',
    source_text_hash: hash,
    status: 'running',
  })
})

afterAll(async () => {
  await sql`delete from tts_import_items where tts_import_job_id = ${ids.importJob}`
  await sql`delete from tts_import_jobs where id = ${ids.importJob}`
  await sql`delete from tts_bulk_export_jobs where id = ${ids.exportJob}`
  await sql`delete from tts_job_items where word_revision_id in ${sql([ids.revision, ...pageRevisions])}`
  await sql`delete from tts_jobs where id in ${sql(pageJobs)}`
  await sql`delete from tts_jobs where id in ${sql([ids.ttsJob, ids.retryJob, ids.concurrentJob, ids.outageJob])}`
  await sql`delete from word_revisions where id in ${sql([ids.revision, ...pageRevisions])}`
  await sql`delete from words where id = ${ids.word}`
  await sql`delete from learning_purposes where id = ${ids.purpose}`
  // Owned theme history is removed by isolated schema teardown.
  await sql.end()
})

describe('abandoned jobs without attempts left', () => {
  it('fails the TTS job and frees its audio slots for new jobs', async () => {
    await expect(claimNextTtsJob('recovering-worker', now)).resolves.toBeNull()

    const [job] = await sql`
      select status, last_error, locked_by, completed_at from tts_jobs where id = ${ids.ttsJob}
    `
    expect(job).toMatchObject({
      status: 'failed',
      last_error: WORKER_LOST_EXHAUSTED_MESSAGE,
      locked_by: null,
    })
    expect(job?.completed_at).toEqual(now)
    const [item] = await sql`
      select status, error_code, error_retryable from tts_job_items where id = ${ids.ttsItem}
    `
    expect(item).toEqual({ status: 'failed', error_code: 'WORKER_LOST', error_retryable: false })
    const [call] = await sql`select status from tts_provider_calls where id = ${ids.ttsCall}`
    expect(call?.status).toBe('unknown')

    await insert('tts_jobs', {
      id: ids.retryJob,
      trigger: 'manual',
      execution_snapshot: sql.json({}),
      requested_by_admin_user_id: adminId,
    })
    await expect(
      insert('tts_job_items', ttsItem(randomUUID(), ids.retryJob, 'pending')),
    ).resolves.toBeUndefined()
  })

  it('allows only one TTS job to be claimed across concurrent workers', async () => {
    await sql`update tts_jobs set execution_snapshot = ${sql.json(defaultFakeTtsExecutionSnapshot)}, available_at = ${lockedAt} where id = ${ids.retryJob}`
    await insert('tts_jobs', {
      id: ids.concurrentJob,
      trigger: 'manual',
      execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
      available_at: lockedAt,
      requested_by_admin_user_id: adminId,
    })
    const claims = await Promise.all([
      claimNextTtsJob('worker-one', now),
      claimNextTtsJob('worker-two', now),
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    const claimed = claims.find((entry) => entry !== null)
    if (!claimed) throw new Error('Expected one claim')
    expect(await deferUnavailableTtsJob(claimed)).toBe(true)
    const [deferred] =
      await sql`select status, attempts, locked_by, last_error, available_at from tts_jobs where id = ${claimed.jobId}`
    expect(deferred).toMatchObject({
      status: 'pending',
      attempts: 0,
      locked_by: null,
      last_error: '等待语音服务恢复',
    })
    expect(deferred?.available_at.getTime()).toBeGreaterThan(Date.now())
    const running =
      await sql`select id from tts_job_items where tts_job_id = ${claimed.jobId} and status = 'running'`
    expect(running).toHaveLength(0)
    await sql`update tts_jobs set status = 'failed', locked_at = null, locked_by = null where id in ${sql([ids.retryJob, ids.concurrentJob])}`
  })

  it('records each provider call after an outage without reusing the refunded job attempt', async () => {
    await insert('tts_jobs', {
      id: ids.outageJob,
      trigger: 'manual',
      execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
      available_at: lockedAt,
      requested_by_admin_user_id: adminId,
    })
    await insert('tts_job_items', {
      ...ttsItem(ids.outageItem, ids.outageJob, 'pending'),
      slot_instance_key: 'word.pronunciation.us:outage',
    })
    for (const expectedAttempt of [1, 2]) {
      const claimed = await claimNextTtsJob('outage-worker', now)
      expect(claimed?.jobId).toBe(ids.outageJob)
      expect(claimed?.attempt).toBe(1)
      const item = claimed?.items[0]
      if (!claimed || !item) throw new Error('Expected the outage item')
      const call = await startTtsProviderCall({
        claim: claimed,
        item,
        voiceCode: 'fixture',
        voiceVersionId: null,
        supplierVoiceId: 'fixture',
      })
      await failTtsProviderCall(call.id, {
        code: 'TTS_PROVIDER_UNREACHABLE',
        message: '无法连接本地语音服务',
        retryable: true,
      })
      expect(await deferUnavailableTtsJob(claimed)).toBe(true)
      const [record] = await sql`select attempt from tts_provider_calls where id = ${call.id}`
      expect(record?.attempt).toBe(expectedAttempt)
      await sql`update tts_jobs set available_at = ${lockedAt} where id = ${ids.outageJob}`
    }
    const calls = await sql`
      select attempt, status from tts_provider_calls where tts_job_id = ${ids.outageJob} order by attempt
    `
    expect(calls).toEqual([
      { attempt: 1, status: 'failed' },
      { attempt: 2, status: 'failed' },
    ])
    await sql`update tts_jobs set status = 'failed' where id = ${ids.outageJob}`
  })

  it('fails the bulk export job', async () => {
    await expect(
      processNextTtsBulkExportJob({
        workerId: 'recovering-worker',
        storage: new FakeObjectStorageProvider(),
        now,
      }),
    ).resolves.toEqual({ status: 'idle' })
    const [job] = await sql`
      select status, last_error, locked_by from tts_bulk_export_jobs where id = ${ids.exportJob}
    `
    expect(job).toEqual({
      status: 'failed',
      last_error: WORKER_LOST_EXHAUSTED_MESSAGE,
      locked_by: null,
    })
  })

  it('paginates and filters audio jobs before loading their details', async () => {
    for (const [index, id] of pageJobs.entries()) {
      await insert('word_revisions', {
        theme_id: themeId,
        theme_scope_revision_id: scopeId,
        id: pageRevisions[index],
        word_id: ids.word,
        purpose_id: ids.purpose,
        revision_number: index + 2,
        created_by_admin_user_id: adminId,
      })
      await insert('tts_jobs', {
        id,
        trigger: 'manual',
        status: 'succeeded',
        execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
        requested_by_admin_user_id: adminId,
      })
      await insert('tts_job_items', {
        ...ttsItem(randomUUID(), id, 'succeeded'),
        word_revision_id: pageRevisions[index],
      })
    }
    const actor = { adminUserId: adminId, role: 'admin' as const }
    const options = {
      page: 1,
      search: `audio-${ids.word}`,
      status: 'succeeded' as const,
      trigger: 'manual' as const,
    }
    const first = await listRecentTtsJobs(actor, options)
    const last = await listRecentTtsJobs(actor, { ...options, page: 99 })
    expect(first.total).toBe(22)
    expect(first.items).toHaveLength(20)
    expect(last.page).toBe(2)
    expect(last.items).toHaveLength(2)
    expect(new Set([...first.items, ...last.items].map((job) => job.id)).size).toBe(22)
    expect(
      (await listRecentTtsJobs(actor, { ...options, search: `${options.search}%` })).total,
    ).toBe(0)
    expect((await listRecentTtsJobs(actor, { ...options, trigger: 'automatic' })).total).toBe(0)
  })

  it('loads real item-state counts and orders latest activity before pagination', async () => {
    const actor = { adminUserId: adminId, role: 'admin' as const }
    const revisionIds = [randomUUID(), randomUUID()]
    const jobIds = [randomUUID(), randomUUID()]
    try {
      for (const [index, revisionId] of revisionIds.entries()) {
        const jobId = jobIds[index]
        if (!jobId) throw new Error('Missing audio task fixture')
        await insert('word_revisions', {
          theme_id: themeId,
          theme_scope_revision_id: scopeId,
          id: revisionId,
          word_id: ids.word,
          purpose_id: ids.purpose,
          revision_number: 200 + index,
          created_by_admin_user_id: adminId,
        })
        await insert('tts_jobs', {
          id: jobId,
          trigger: 'manual',
          status: 'running',
          execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
          requested_by_admin_user_id: adminId,
          created_at: index === 0 ? '2000-01-01T00:00:00Z' : '2001-01-01T00:00:00Z',
          updated_at: index === 0 ? '2099-01-01T00:00:00Z' : '2098-01-01T00:00:00Z',
        })
        for (const [position, status] of [
          'succeeded',
          'failed',
          'running',
          'pending',
          'cancelled',
        ].entries()) {
          await insert('tts_job_items', {
            ...ttsItem(randomUUID(), jobId, status),
            word_revision_id: revisionId,
            position: position + 1,
            slot_instance_key: `slot-${position}`,
          })
        }
      }
      const result = await listRecentTtsJobs(actor, {
        page: 1,
        search: `audio-${ids.word}`,
        status: 'all',
        trigger: 'manual',
      })
      expect(result.items.slice(0, 2).map((job) => job.id)).toEqual(jobIds)
      expect(result.items[0]).toMatchObject({
        itemCount: 5,
        succeededCount: 1,
        failedCount: 1,
        runningCount: 1,
        pendingCount: 1,
        cancelledCount: 1,
        status: 'running',
        activityDay: 'today',
        attempts: [
          expect.objectContaining({
            itemCount: 5,
            succeededCount: 1,
            failedCount: 1,
            pendingCount: 1,
            runningCount: 1,
            cancelledCount: 1,
            providerName: '模拟语音服务',
            trigger: 'manual',
            retryOfJobId: null,
          }),
        ],
      })
    } finally {
      await sql`delete from tts_job_items where tts_job_id in ${sql(jobIds)}`
      await sql`delete from tts_jobs where id in ${sql(jobIds)}`
      await sql`delete from word_revisions where id in ${sql(revisionIds)}`
    }
  })

  it('groups unlinked retries by exact revision, preserving history and checking every slot', async () => {
    const revisionId = randomUUID()
    const failedJobId = randomUUID()
    const completedJobId = randomUUID()
    const failedItemId = randomUUID()
    const completedItemId = randomUUID()
    const assetId = randomUUID()
    const bindingId = randomUUID()
    const extraItemId = randomUUID()
    const actor = { adminUserId: adminId, role: 'admin' as const }
    const options = {
      page: 1,
      search: `audio-${ids.word}`,
      status: 'failed' as const,
      trigger: 'manual' as const,
    }
    const hasFailure = async () =>
      (await listRecentTtsJobs(actor, options)).items.some(
        (job) => job.taskRevisionId === revisionId,
      )
    try {
      await insert('word_revisions', {
        theme_id: themeId,
        theme_scope_revision_id: scopeId,
        id: revisionId,
        word_id: ids.word,
        purpose_id: ids.purpose,
        revision_number: 100,
        created_by_admin_user_id: adminId,
      })
      await insert('tts_jobs', {
        id: failedJobId,
        trigger: 'manual',
        status: 'failed',
        execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
        requested_by_admin_user_id: adminId,
        created_at: lockedAt,
      })
      await insert('tts_job_items', {
        ...ttsItem(failedItemId, failedJobId, 'failed'),
        word_revision_id: revisionId,
      })
      expect(await hasFailure()).toBe(true)
      // Old tasks have no retry_of relation. They must still collapse into one row.
      await insert('tts_jobs', {
        id: completedJobId,
        trigger: 'manual',
        status: 'succeeded',
        execution_snapshot: sql.json(defaultFakeTtsExecutionSnapshot),
        requested_by_admin_user_id: adminId,
      })
      await insert('tts_job_items', {
        ...ttsItem(completedItemId, completedJobId, 'succeeded'),
        word_revision_id: revisionId,
      })
      await insert('audio_assets', {
        id: assetId,
        storage_backend: 'fake',
        bucket_role: 'media',
        object_key: `repaired/${assetId}`,
        sha256: hash,
        mime_type: 'audio/wav',
        byte_size: 100,
        duration_ms: 100,
        source_type: 'tts_generation',
        source_ref_id: completedItemId,
      })
      await sql`update tts_job_items set audio_asset_id=${assetId} where id=${completedItemId}`
      await insert('revision_audio_bindings', {
        id: bindingId,
        word_revision_id: revisionId,
        slot_key: 'word.pronunciation.us',
        slot_instance_key: 'word.pronunciation.us',
        source_text_hash: hash,
        binding_version: 1,
        status: 'active',
        audio_asset_id: assetId,
        bound_by_tts_job_item_id: completedItemId,
      })
      const completed = await getTtsJobDetail(actor, failedJobId, revisionId)
      expect(completed?.job).toMatchObject({
        status: 'succeeded',
        attemptCount: 2,
        succeededCount: 1,
      })
      expect(completed?.job.attempts?.map((attempt) => [attempt.id, attempt.status])).toEqual([
        [completedJobId, 'succeeded'],
        [failedJobId, 'failed'],
      ])
      expect(completed?.job.attempts?.[0]?.createdAt).toBeInstanceOf(Date)
      expect(completed?.job.attempts?.[0]).not.toHaveProperty('items')
      expect(completed?.job.attempts?.[0]).not.toHaveProperty('execution')
      expect(completed?.attempts?.map((attempt) => [attempt.job.id, attempt.job.status])).toEqual([
        [completedJobId, 'succeeded'],
        [failedJobId, 'failed'],
      ])
      expect(await hasFailure()).toBe(false)
      const allRows = []
      for (const page of [1, 2])
        allRows.push(...(await listRecentTtsJobs(actor, { ...options, status: 'all', page })).items)
      expect(allRows.filter((job) => job.taskRevisionId === revisionId)).toHaveLength(1)
      expect(
        allRows.filter((job) => pageRevisions.includes(job.taskRevisionId ?? '')),
      ).toHaveLength(22)
      // A partly repaired job must remain actionable, even when another job succeeded.
      await insert('tts_job_items', {
        ...ttsItem(extraItemId, failedJobId, 'failed'),
        word_revision_id: revisionId,
        position: 2,
        slot_instance_key: 'card.reading',
        slot_key: 'card.reading',
      })
      expect((await getTtsJobDetail(actor, failedJobId, revisionId))?.job).toMatchObject({
        status: 'failed',
        succeededCount: 1,
        failedCount: 1,
        retryJobIds: [failedJobId],
      })
      expect(await hasFailure()).toBe(true)
      await sql`delete from tts_job_items where id=${extraItemId}`
      // Audio for other text bound before the failed attempt cannot settle it.
      await sql`update revision_audio_bindings set source_text_hash=${'b'.repeat(64)},
        created_at=now() - interval '1 day' where id=${bindingId}`
      expect(await hasFailure()).toBe(true)
      await sql`update revision_audio_bindings set source_text_hash=${hash}, status='stale' where id=${bindingId}`
      expect(await hasFailure()).toBe(true)
      await sql`update revision_audio_bindings set status='active' where id=${bindingId}`
      await sql`update audio_assets set object_deleted_at=now() where id=${assetId}`
      expect(await hasFailure()).toBe(true)
      await expectAudioTaskListMatchesFullScan(actor)
    } finally {
      await sql`delete from revision_audio_bindings where id=${bindingId}`
      await sql`delete from tts_job_items where word_revision_id=${revisionId}`
      await sql`delete from audio_assets where id=${assetId}`
      await sql`delete from tts_jobs where id in ${sql([failedJobId, completedJobId])}`
      await sql`delete from word_revisions where id=${revisionId}`
    }
  })

  it('fails the import job and its unfinished items', async () => {
    await expect(
      processNextTtsImportJob({
        workerId: 'recovering-worker',
        storage: new FakeObjectStorageProvider(),
        now,
      }),
    ).resolves.toEqual({ status: 'idle' })
    const [job] = await sql`
      select status, last_error, locked_by from tts_import_jobs where id = ${ids.importJob}
    `
    expect(job).toEqual({
      status: 'failed',
      last_error: WORKER_LOST_EXHAUSTED_MESSAGE,
      locked_by: null,
    })
    const [item] = await sql`
      select status, outcome, result_code from tts_import_items where id = ${ids.importItem}
    `
    expect(item).toEqual({ status: 'failed', outcome: 'failed', result_code: 'WORKER_LOST' })
  })
})
