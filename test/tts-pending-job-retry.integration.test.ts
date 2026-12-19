import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { createDefaultVocabularyTrainingTtsCapability } from '@/modules/content/generation/tts-capabilities'
import * as content from '@/modules/content/revision-content-service'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { retryFailedTtsJobs } from '@/modules/content/tts/service'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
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
  throw new Error('Retry tests require contexta_test')
const sql = postgres(url, { max: 1 })
const sourceId = randomUUID()
const purposeId = randomUUID()
const wordId = randomUUID()
const revisionId = randomUUID()
const jobId = randomUUID()
let themeId: string
let scopeId: string
let adminId: string

beforeAll(async () => {
  const [admin] = await sql`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Missing test administrator')
  adminId = admin.id
  await sql`insert into content_sources (id,name,kind,license_note,created_by_admin_user_id)
    values (${sourceId},${sourceId},'manual','test',${adminId})`
  ;({ themeId, scopeId } = await createTestContentTheme(sql, adminId))
  await sql`insert into learning_purposes (id,code,name,normalized_name)
    values (${purposeId},${purposeId},${purposeId},${purposeId})`
  await sql`insert into words (id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${wordId},'ubiquitous',${wordId},${adminId})`
  await sql`insert into word_revisions (id,word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id)
    values (${revisionId},${wordId},${purposeId},${themeId},${scopeId},1,${adminId})`
})

afterAll(async () => {
  vi.restoreAllMocks()
  await sql`delete from tts_job_items where word_revision_id=${revisionId}`
  await sql`delete from tts_job_items where tts_job_id in (select id from tts_jobs where retry_of_tts_job_id=${jobId})`
  await sql`delete from tts_jobs where retry_of_tts_job_id=${jobId}`
  await sql`delete from tts_jobs where id=${jobId}`
  await sql`delete from word_revisions where id=${revisionId}`
  await sql`delete from words where id=${wordId}`
  await sql`delete from learning_purposes where id=${purposeId}`
  // Owned theme history is removed by isolated schema teardown.
  await sql.end()
  await (await import('@/db/client')).sql.end()
})

it('retries only the selected failed slot while its source job waits for the provider', async () => {
  const input = validGenerationInput()
  const generated = await runGenerationStages(input, new MockAgentContentGenerationProvider())
  if (generated.status !== 'succeeded') throw new Error('Expected generated package fixture')
  const capability = createDefaultVocabularyTrainingTtsCapability()
  vi.spyOn(content, 'loadRevisionContentPackage').mockResolvedValue({
    revision: {
      id: revisionId,
      wordId,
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
  })
  const inputs = extractTtsSourceInputs({
    capability,
    packageValue: generated.package,
    lemma: input.word.lemma,
  })
  const failedId = randomUUID()
  const waitingId = randomUUID()
  await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,last_error,requested_by_admin_user_id)
    values (${jobId},'automatic','pending',${sql.json(defaultFakeTtsExecutionSnapshot)},
      '等待语音服务恢复',${adminId})`
  for (const [position, id, status] of [
    [1, failedId, 'failed'],
    [2, waitingId, 'pending'],
  ] as const) {
    const source = inputs[position - 1]
    if (!source) throw new Error('Missing audio slot fixture')
    await sql`insert into tts_job_items
      (id,tts_job_id,word_revision_id,position,slot_key,slot_instance_key,content_ref,
        source_text,source_text_hash,capability_hash,capability_snapshot,language,accent,status)
      values (${id},${jobId},${revisionId},${position},${source.slotKey},${source.slotInstanceKey},
        ${source.contentRef},${source.sourceText},${source.sourceTextHash},${'a'.repeat(64)},
        ${sql.json(capability)},${source.language},${source.accent},${status})`
  }
  const actor = { adminUserId: adminId, role: 'admin' as const, requestId: randomUUID() }
  const retry = () => retryFailedTtsJobs([jobId], actor, [revisionId], [failedId])
  expect(await retryFailedTtsJobs([jobId], actor, [revisionId], [waitingId])).toMatchObject({
    created: 0,
    errors: ['所选任务没有可重试的失败音频'],
  })
  expect(await retry()).toEqual({ created: 1, skipped: 0, errors: [] })
  expect(
    await sql`select i.slot_instance_key from tts_job_items i join tts_jobs j on j.id=i.tts_job_id
      where j.retry_of_tts_job_id=${jobId}`,
  ).toEqual([{ slot_instance_key: inputs[0]?.slotInstanceKey }])
  expect(await sql`select status from tts_job_items where id=${waitingId}`).toEqual([
    { status: 'pending' },
  ])
  expect(await sql`select status,last_error from tts_jobs where id=${jobId}`).toEqual([
    { status: 'pending', last_error: '等待语音服务恢复' },
  ])
  expect((await retry()).created).toBe(0)
})
