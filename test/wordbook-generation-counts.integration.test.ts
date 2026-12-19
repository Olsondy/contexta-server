import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createWordbookGenerationHandoff,
  getWordbookGenerationPreview,
} from '@/modules/content/generation/wordbook-generation-service'
import type { ContentActor } from '@/modules/content/service-contracts'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { createTestContentTheme } from './fixtures/content-theme'

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test') {
  throw new Error('Wordbook statistics tests require contexta_test')
}
const sql = postgres(url, { max: 1 })
const prefix = `wordbook-counts-${randomUUID()}`
const sourceId = randomUUID()
const conversationId = randomUUID()
const objectiveId = randomUUID()
const proposalId = randomUUID()
const schemeId = randomUUID()
const snapshotId = randomUUID()
const batchId = randomUUID()
const otherBatchId = randomUUID()
const otherProposalId = randomUUID()
const purposeId = randomUUID()
const otherPurposeId = randomUUID()
const bookId = randomUUID()
const otherBookId = randomUUID()
const sharedBookId = randomUUID()
const emptyBookId = randomUUID()
const groupId = randomUUID()
const otherGroupId = randomUUID()
const parallelGroupId = randomUUID()
const wordIds = Array.from({ length: 6 }, () => randomUUID())
const ttsJobId = randomUUID()
let themeId: string
let scopeId: string
let actor: ContentActor
let service: typeof import('@/modules/content/generation/wordbook-service')

async function insert(table: string, row: Record<string, string | number | null>) {
  await sql`insert into ${sql(table)} ${sql(row)}`
}

beforeAll(async () => {
  service = await import('@/modules/content/generation/wordbook-service')
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Integration tests require an administrator')
  actor = { adminUserId: admin.id, role: 'editor' }
  const creator = { created_by_admin_user_id: admin.id }
  await insert('content_sources', {
    id: sourceId,
    name: prefix,
    kind: 'manual',
    license_note: 'Test fixture',
    ...creator,
  })
  ;({ themeId, scopeId } = await createTestContentTheme(sql, admin.id))
  for (const id of [purposeId, otherPurposeId]) {
    await insert('learning_purposes', { id, code: id, name: id, normalized_name: id })
  }
  for (const id of [bookId, otherBookId, sharedBookId, emptyBookId]) {
    await insert('wordbooks', {
      cover_preset_key: 'arch-book',
      theme_id: themeId,
      id,
      code: id,
      name: `${prefix}-${id}`,
      purpose_id: id === otherBookId ? otherPurposeId : purposeId,
      ...creator,
    })
  }
  for (const [index, id] of wordIds.entries()) {
    await insert('words', {
      id,
      lemma: `${prefix}-${index}`,
      normalized_lemma: `${prefix}-${index}`,
      ...creator,
    })
    for (const wordbookId of [bookId, otherBookId, sharedBookId]) {
      await insert('wordbook_words', {
        id: randomUUID(),
        wordbook_id: wordbookId,
        word_id: id,
        position: index + 1,
        ...creator,
      })
    }
    // Every member already has approved content; generation must not erase these counts.
    await insert('word_revisions', {
      theme_id: themeId,
      theme_scope_revision_id: scopeId,
      id: randomUUID(),
      word_id: id,
      purpose_id: purposeId,
      revision_number: 1,
      status: 'approved',
      ...creator,
    })
  }
  await insert('agent_conversations', {
    id: conversationId,
    mode: 'content_operations',
    agent_configuration: '{}',
    agent_configuration_hash: prefix,
    ...creator,
  })
  await insert('agent_conversation_objectives', {
    id: objectiveId,
    conversation_id: conversationId,
    sequence: 1,
    ...creator,
  })
  for (const id of [proposalId, otherProposalId]) {
    await insert('agent_proposals', {
      id,
      conversation_id: conversationId,
      objective_id: objectiveId,
      kind: 'scheme_draft',
      target_type: 'approved_generation_scheme',
      schema_version: 'test',
      input_summary: '{}',
      body: '{}',
      content_hash: prefix,
      ...creator,
    })
  }
  await insert('approved_generation_schemes', {
    id: schemeId,
    schema_version: 'test',
    intent_key: 'content.generate',
    title: prefix,
    conversation_id: conversationId,
    objective_id: objectiveId,
    proposal_id: proposalId,
    approval_id: randomUUID(),
    configuration: '{}',
    confirmed_facts_hash: prefix,
    compiler_input_hash: prefix,
    scheme_hash: prefix,
    approved_by_admin_user_id: admin.id,
    approved_at: new Date().toISOString(),
  })
  await insert('generation_selection_snapshots', {
    id: snapshotId,
    query: '{}',
    selection_hash: prefix,
    word_count: wordIds.length,
    ...creator,
  })
  for (const id of [batchId, otherBatchId]) {
    await insert('generation_batches', {
      id,
      approved_generation_scheme_id: schemeId,
      selection_snapshot_id: snapshotId,
      proposal_id: id === batchId ? proposalId : otherProposalId,
      idempotency_key: id,
      scheme_hash: prefix,
      preflight: '{}',
      estimate: '{}',
      model_selection: '{}',
      model_selection_hash: prefix,
      requested_by_admin_user_id: admin.id,
    })
  }
  for (const id of [groupId, otherGroupId, parallelGroupId]) {
    await insert('generation_batch_purposes', {
      theme_id: themeId,
      theme_scope_revision_id: scopeId,
      id,
      generation_batch_id: id === parallelGroupId ? otherBatchId : batchId,
      purpose_id: id === otherGroupId ? otherPurposeId : purposeId,
      wordbook_id: id === otherGroupId ? otherBookId : bookId,
      selection_snapshot_id: snapshotId,
    })
  }
}, 20_000)

afterAll(async () => {
  await sql`delete from generation_runs where approved_generation_scheme_id = ${schemeId}`
  await sql`delete from generation_batch_purposes where generation_batch_id in (${batchId}, ${otherBatchId})`
  await sql`delete from generation_batches where id in (${batchId}, ${otherBatchId})`
  await sql`delete from generation_selection_snapshots where id = ${snapshotId}`
  await sql`delete from approved_generation_schemes where id = ${schemeId}`
  await sql`delete from agent_proposals where objective_id = ${objectiveId}`
  await sql`delete from agent_conversation_objectives where id = ${objectiveId}`
  await sql`delete from agent_conversations where id = ${conversationId}`
  await sql`delete from tts_job_items where tts_job_id = ${ttsJobId}`
  await sql`delete from tts_jobs where id = ${ttsJobId}`
  await sql`delete from word_revisions where word_id in ${sql(wordIds)}`
  await sql`delete from wordbook_words where word_id in ${sql(wordIds)}`
  await sql`delete from wordbooks where id in (${bookId}, ${otherBookId}, ${sharedBookId}, ${emptyBookId})`
  await sql`delete from words where id in ${sql(wordIds)}`
  // Owned theme history is removed by isolated schema teardown.
  await sql`delete from learning_purposes where id in (${purposeId}, ${otherPurposeId})`
  await sql.end()
  const database = await import('@/db/client')
  await database.sql.end()
})

async function run(
  index: number,
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  options: { group?: string; retryOf?: string; day?: number } = {},
) {
  const wordId = wordIds[index]
  if (!wordId) throw new Error('Unknown fixture word')
  const id = randomUUID()
  await insert('generation_runs', {
    id,
    word_id: wordId,
    batch_purpose_id: options.group ?? groupId,
    generation_batch_id: options.retryOf
      ? null
      : options.group === parallelGroupId
        ? otherBatchId
        : batchId,
    origin_generation_batch_id: options.group === parallelGroupId ? otherBatchId : batchId,
    retry_of_generation_run_id: options.retryOf ?? null,
    approved_generation_scheme_id: schemeId,
    scheme_hash: prefix,
    idempotency_key: id,
    regeneration_key: id,
    status,
    input_schema_version: 'generation-input.v1',
    input_hash: id,
    input_snapshot: '{}',
    system_policy_version: 'test',
    prompt_bundle_version_id: 'test',
    routing_policy_version_id: 'test',
    requested_by_admin_user_id: actor.adminUserId,
    created_at: new Date(Date.UTC(2026, 0, options.day ?? 1)).toISOString(),
  })
  return id
}

async function counts(id: string = bookId) {
  const result = await service.listWordbooks({ query: `${prefix}-${id}` }, actor)
  expect(result.total).toBe(1)
  const book = result.items[0]
  if (!book) throw new Error('Missing fixture wordbook')
  return book.statusCounts
}

describe('task center activity', () => {
  it('separates text retries from audio and clears activity when all executions settle', async () => {
    const { getGenerationTaskActivity, getGenerationTaskCenter } = await import(
      '@/modules/content/generation/task-center-service'
    )
    const audioId = randomUUID()
    const runIds: string[] = []
    try {
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: null, audio: null })
      const original = await run(5, 'failed')
      runIds.push(original)
      const retry = await run(5, 'pending', { retryOf: original, day: 2 })
      runIds.push(retry)
      await sql`insert into tts_jobs (id,trigger,status,execution_snapshot,requested_by_admin_user_id)
        values (${audioId},'manual','running',${sql.json(defaultFakeTtsExecutionSnapshot)},${actor.adminUserId})`
      // The activity summary is independent of a list whose filters exclude every batch.
      const empty = await getGenerationTaskCenter(actor, { page: 999, search: 'no-matching-task' })
      expect(empty.batches).toHaveLength(0)
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: 'pending', audio: 'running' })
      const running = await run(4, 'running')
      runIds.push(running)
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: 'running', audio: 'running' })
      await sql`update generation_runs set status = 'failed' where id = ${running}`
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: 'pending', audio: 'running' })
      await sql`update generation_runs set status = 'succeeded' where id = ${retry}`
      await sql`update tts_jobs set status = 'pending' where id = ${audioId}`
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: null, audio: 'pending' })
      await sql`update tts_jobs set status = 'cancelled' where id = ${audioId}`
      expect(await getGenerationTaskActivity(actor)).toEqual({ text: null, audio: null })
    } finally {
      await sql`delete from tts_jobs where id = ${audioId}`
      if (runIds.length) {
        await sql`delete from generation_runs where retry_of_generation_run_id in ${sql(runIds)}`
        await sql`delete from generation_runs where id in ${sql(runIds)}`
      }
    }
  })
})

describe('wordbook generation statistics', () => {
  it('counts active and latest failed attempts per member and purpose, independently of review', async () => {
    const failed = await run(0, 'failed')
    const retry = await run(0, 'pending', { retryOf: failed, day: 2 })
    const running = await run(1, 'running')
    await run(2, 'failed')
    const recovered = await run(3, 'failed')
    await run(3, 'succeeded', { retryOf: recovered, day: 2 })
    const cancelled = await run(4, 'failed')
    await run(4, 'cancelled', { retryOf: cancelled, day: 2 })
    // Other-purpose failure on a word which has no run in the first purpose.
    await run(5, 'failed', { group: otherGroupId })
    expect(await counts()).toEqual({
      notStarted: 0,
      draft: 0,
      inReview: 0,
      approved: 6,
      running: 2,
      failed: 1,
    })
    expect(await counts(sharedBookId)).toEqual(await counts())
    // The page's preview + audio-only path must equal the existing public reader.
    for (const id of [bookId, sharedBookId, otherBookId, emptyBookId]) {
      const preview = await getWordbookGenerationPreview(id, actor)
      const audio = await service.hasActiveWordbookMemberAudioWork(id, actor)
      expect(preview.generatingWordIds.length > 0 || audio).toBe(
        await service.hasActiveWordbookMemberWork(id, actor),
      )
    }

    expect(await counts(otherBookId)).toEqual({
      notStarted: 6,
      draft: 0,
      inReview: 0,
      approved: 0,
      running: 0,
      failed: 1,
    })
    expect(await counts(emptyBookId)).toEqual({
      notStarted: 0,
      draft: 0,
      inReview: 0,
      approved: 0,
      running: 0,
      failed: 0,
    })

    // A later terminal attempt in another batch cannot hide a still active run.
    await run(1, 'failed', { group: parallelGroupId, day: 3 })
    expect(await counts()).toMatchObject({ running: 2, failed: 1 })
    await sql`update generation_runs set status = 'succeeded' where id = ${retry}`
    expect(await counts()).toMatchObject({ running: 1, failed: 1, approved: 6 })
    await sql`update generation_runs set status = 'cancelled' where id = ${running}`
    expect(await counts()).toMatchObject({ running: 0, failed: 2 })

    // A newer success replaces previous failure across batches too.
    await run(1, 'succeeded', { retryOf: running, day: 4 })
    expect(await counts()).toMatchObject({ running: 0, failed: 1 })
    await sql`update wordbook_words set archived_at = now() where wordbook_id = ${bookId} and word_id = ${wordIds[2] ?? ''}`
    expect(await counts()).toMatchObject({ failed: 0, approved: 5 })
    expect(await counts(sharedBookId)).toMatchObject({ failed: 1, approved: 6 })

    const page = await service.listWordbooks({ query: prefix, page: 2, pageSize: 1 }, actor)
    expect(page.items).toHaveLength(1)
    expect(page.total).toBe(4)
    expect(page.items[0]?.statusCounts).toEqual(await counts(page.items[0]?.id))

    await sql`update wordbooks set access_tier = 'paid' where id = ${sharedBookId}`
    const paid = await service.listWordbooks({ query: prefix, access: 'paid' }, actor)
    expect(paid.items.map((item) => [item.id, item.accessTier])).toEqual([[sharedBookId, 'paid']])
    const free = await service.listWordbooks({ query: prefix, access: 'free' }, actor)
    expect(free.total).toBe(3)

    for (const [id, createdAt] of [
      [bookId, '2026-01-01T00:00:00Z'],
      [emptyBookId, '2026-02-01T00:00:00Z'],
      [sharedBookId, '2026-03-01T00:00:00Z'],
      [otherBookId, '2026-04-01T00:00:00Z'],
    ] as const) {
      await sql`update wordbooks set created_at = ${createdAt}::timestamptz where id = ${id}`
    }
    const all = await service.listWordbooks({ query: prefix, all: true, pageSize: 1 }, actor)
    expect(all).toMatchObject({ total: 4, page: 1, pageSize: 4 })
    // The purpose with the newest wordbook leads; newest first inside each purpose.
    expect(all.items.map((item) => item.id)).toEqual([
      otherBookId,
      sharedBookId,
      emptyBookId,
      bookId,
    ])
    await sql`update wordbooks set created_at = '2026-05-01T00:00:00Z' where id = ${emptyBookId}`
    const reordered = await service.listWordbooks({ query: prefix, all: true }, actor)
    expect(reordered.items.map((item) => item.id)).toEqual([
      emptyBookId,
      sharedBookId,
      bookId,
      otherBookId,
    ])
  })
  it('overview counts unique base words, all versions and current failures without counting memberships or jobs', async () => {
    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const repository = createOverviewRepository(sql)
    const before = await repository.stock('local', false)
    const wordId = wordIds[0]
    if (!wordId) throw new Error('Missing word')
    for (const [number, status] of [
      [2, 'draft'],
      [3, 'draft'],
      [4, 'in_review'],
      [5, 'in_review'],
    ] as const) {
      await insert('word_revisions', {
        theme_id: themeId,
        theme_scope_revision_id: scopeId,
        id: randomUUID(),
        word_id: wordId,
        purpose_id: purposeId,
        revision_number: number,
        status,
        created_by_admin_user_id: actor.adminUserId,
      })
    }
    const stock = await repository.stock('local', false)
    expect(stock.words).toBe(before.words)
    expect(stock.drafts).toBe(before.drafts + 2)
    expect(stock.review).toBe(before.review + 2)
    expect(stock).not.toHaveProperty('accounts')
    const task = await repository.tasks()
    const fixtureItems = task.items.filter((item) => item.title === prefix)
    expect(fixtureItems.reduce((n, item) => n + item.failed, 0)).toBe(2)
    expect(fixtureItems.every((item) => item.pending === 0 && item.running === 0)).toBe(true)
    const totals = await repository.totals(false)
    expect(totals).not.toHaveProperty('modelVersions')
    expect(totals.tasks).toBeGreaterThanOrEqual(11)
  })
  it('model overview keeps unknown usage distinct and costs separated by currency and source', async () => {
    const { createOverviewRepository } = await import('@/modules/operational-overview/repository')
    const { overviewRange } = await import('@/modules/operational-overview/range')
    const entries = [
      {
        status: 'succeeded',
        input_tokens: 10,
        output_tokens: 20,
        cost_micros: 100,
        cost_currency: 'USD',
        cost_source: 'estimated',
      },
      {
        status: 'failed',
        input_tokens: null,
        output_tokens: null,
        cost_micros: null,
        cost_currency: null,
        cost_source: 'unknown',
      },
      {
        status: 'unknown',
        input_tokens: 1,
        output_tokens: 2,
        cost_micros: 200,
        cost_currency: 'CNY',
        cost_source: 'provider_reported',
      },
      {
        status: 'cancelled',
        input_tokens: 0,
        output_tokens: 0,
        cost_micros: 0,
        cost_currency: 'USD',
        cost_source: 'provider_reported',
      },
    ]
    const ids: string[] = []
    try {
      for (const values of entries) {
        const id = randomUUID()
        ids.push(id)
        await insert('generation_provider_calls', {
          id,
          source_type: 'scheme_turn',
          source_id: id,
          conversation_id: conversationId,
          turn_id: id,
          operation: 'scheme',
          provider: 'mock',
          model: 'test',
          system_policy_version: 'test',
          prompt_version_id: 'test',
          prompt_bundle_version_id: 'test',
          rendered_prompt_hash: 'test',
          expected_schema_version: 'test',
          started_at: '2040-01-01T12:00:00Z',
          ...values,
        })
      }
      const row = await createOverviewRepository(sql).models(
        overviewRange(
          { from: '2040-01-01', to: '2040-01-01' },
          new Date('2040-01-02T00:00Z'),
          'UTC',
        ),
      )
      expect(row).toMatchObject({
        calls: 4,
        succeeded: 1,
        failed: 1,
        unknown: 1,
        cancelled: 1,
        inputTokens: 11,
        outputTokens: 22,
        missingTokens: 1,
        missingCost: 1,
      })
      expect(row.costs).toEqual([
        { currency: 'CNY', source: 'provider_reported', micros: 200, calls: 1 },
        { currency: 'USD', source: 'estimated', micros: 100, calls: 1 },
        { currency: 'USD', source: 'provider_reported', micros: 0, calls: 1 },
      ])
      expect(row.points).toEqual([{ date: '2040-01-01', versions: 0 }])
    } finally {
      await sql`delete from generation_provider_calls where id in ${sql(ids)}`
    }
  })

  it('word library resolves first generation, purpose scope, retries and concurrent batches', async () => {
    const { listWordGenerationProgress } = await import('@/modules/content/word-generation-query')
    const wordId = wordIds[5]
    const approvedWordId = wordIds[0]
    if (!wordId || !approvedWordId) throw new Error('Missing fixture word')
    // First generation has no revision; the other purpose already has a failed run.
    await sql`delete from word_revisions where word_id = ${wordId}`
    const queued = await run(5, 'pending', { day: 10 })
    const current = () => listWordGenerationProgress([wordId], purposeId, actor)
    expect((await current())[wordId]).toEqual([
      expect.objectContaining({
        purposeId,
        purposeName: purposeId,
        themeId,
        batchId,
        runId: queued,
        status: 'pending',
      }),
    ])
    const all = await listWordGenerationProgress([wordId], undefined, actor)
    expect(Object.keys(all)).toEqual([wordId])
    expect(all[wordId]).toHaveLength(2)
    expect(all[wordId]).toContainEqual(
      expect.objectContaining({ purposeId: otherPurposeId, status: 'failed' }),
    )
    expect(await listWordGenerationProgress([], undefined, actor)).toEqual({})
    expect(await listWordGenerationProgress([wordId], randomUUID(), actor)).toEqual({})
    await sql`update generation_runs set status = 'running' where id = ${queued}`
    // Newer completed work in another batch must not hide a still running task.
    await run(5, 'failed', { group: parallelGroupId, day: 11 })
    expect((await current())[wordId]?.[0]?.status).toBe('running')
    await sql`update generation_runs set status = 'failed' where id = ${queued}`
    expect((await current())[wordId]?.[0]?.status).toBe('failed')
    const retry = await run(5, 'pending', { retryOf: queued, day: 12 })
    expect((await current())[wordId]?.[0]).toMatchObject({ batchId, status: 'pending' })
    await sql`update generation_runs set status = 'succeeded' where id = ${retry}`
    expect((await current())[wordId]?.[0]?.status).toBe('succeeded')
    await run(5, 'cancelled', { retryOf: retry, day: 13 })
    expect((await current())[wordId]?.[0]?.status).toBe('cancelled')
    // Existing approved content does not suppress generation progress.
    await run(0, 'running', { group: parallelGroupId, day: 14 })
    expect(
      (await listWordGenerationProgress([approvedWordId], purposeId, actor))[approvedWordId]?.[0]
        ?.status,
    ).toBe('running')
  })

  it('reports member work only while runs or audio in the wordbook scope are queued or running', async () => {
    const active = async (id: string = bookId) => {
      const original = await service.hasActiveWordbookMemberWork(id, actor)
      const preview = await getWordbookGenerationPreview(id, actor)
      const audio = await service.hasActiveWordbookMemberAudioWork(id, actor)
      expect(preview.generatingWordIds.length > 0 || audio).toBe(original)
      return original
    }
    // A word gets one first run per batch purpose; later runs are retries of the latest one.
    const attempt = async (index: number, status: 'pending' | 'running', group = groupId) => {
      const [latest] = await sql<{ id: string }[]>`
        select id from generation_runs
        where word_id = ${wordIds[index] ?? ''} and batch_purpose_id = ${group}
        order by created_at desc limit 1
      `
      return run(index, status, { group, retryOf: latest?.id, day: 20 })
    }
    await sql`update generation_runs set status = 'cancelled' where approved_generation_scheme_id = ${schemeId} and status in ('pending', 'running')`
    await sql`update wordbook_words set archived_at = now() where wordbook_id = ${bookId} and word_id = ${wordIds[2] ?? ''}`
    expect(await active()).toBe(false)

    // Another purpose's run belongs to the other wordbook; a removed member no longer counts.
    const otherPurpose = await attempt(1, 'running', otherGroupId)
    const removedMember = await attempt(2, 'running')
    expect(await active()).toBe(false)
    expect(await active(otherBookId)).toBe(true)
    await sql`update generation_runs set status = 'cancelled' where id in (${otherPurpose}, ${removedMember})`

    const queued = await attempt(1, 'pending')
    expect(await active()).toBe(true)
    await sql`update generation_runs set status = 'succeeded' where id = ${queued}`
    expect(await active()).toBe(false)

    const [revision] = await sql<{ id: string }[]>`
      select id from word_revisions where word_id = ${wordIds[1] ?? ''} and purpose_id = ${purposeId}
    `
    if (!revision) throw new Error('Missing fixture revision')
    await insert('tts_jobs', {
      id: ttsJobId,
      trigger: 'manual',
      execution_snapshot: '{}',
      status: 'running',
      requested_by_admin_user_id: actor.adminUserId,
    })
    await insert('tts_job_items', {
      id: randomUUID(),
      tts_job_id: ttsJobId,
      word_revision_id: revision.id,
      position: 1,
      slot_key: 'word.pronunciation.us',
      slot_instance_key: 'word.pronunciation.us',
      source_text: 'fixture',
      source_text_hash: 'a'.repeat(64),
      capability_hash: 'a'.repeat(64),
      capability_snapshot: '{}',
      language: 'en',
      accent: 'american',
      status: 'running',
    })
    expect(await active()).toBe(true)
    expect(await active(otherBookId)).toBe(false)
    await sql`update tts_jobs set status = 'succeeded' where id = ${ttsJobId}`
    expect(await active()).toBe(false)
  })
})

// This suite shares the real generation fixture above and uses only contexta_test's isolated schema.
describe('unready wordbook members and assistant handoff', () => {
  const handoffBookId = randomUUID()
  const handoffWordIds: string[] = Array.from({ length: 110 }, () => randomUUID())
  const createdConversations: string[] = []
  let otherThemeId: string
  let otherScopeId: string

  function handoffWord(index: number) {
    const id = handoffWordIds[index]
    if (!id) throw new Error('Unknown handoff fixture word')
    return id
  }

  async function revision(index: number, purpose = purposeId, theme = themeId, scope = scopeId) {
    await insert('word_revisions', {
      id: randomUUID(),
      word_id: handoffWord(index),
      purpose_id: purpose,
      theme_id: theme,
      theme_scope_revision_id: scope,
      revision_number: 1,
      status: 'draft',
      created_by_admin_user_id: actor.adminUserId,
    })
  }

  async function generating(index: number, group = groupId, retryOf?: string) {
    const id = randomUUID()
    await insert('generation_runs', {
      id,
      word_id: handoffWord(index),
      batch_purpose_id: group,
      generation_batch_id: retryOf ? null : batchId,
      origin_generation_batch_id: batchId,
      retry_of_generation_run_id: retryOf ?? null,
      approved_generation_scheme_id: schemeId,
      scheme_hash: prefix,
      idempotency_key: id,
      regeneration_key: id,
      status: 'pending',
      input_schema_version: 'generation-input.v1',
      input_hash: id,
      input_snapshot: '{}',
      system_policy_version: 'test',
      prompt_bundle_version_id: 'test',
      routing_policy_version_id: 'test',
      requested_by_admin_user_id: actor.adminUserId,
    })
    return id
  }

  beforeAll(async () => {
    await insert('wordbooks', {
      cover_preset_key: 'arch-book',
      id: handoffBookId,
      code: handoffBookId,
      name: '手动词本',
      purpose_id: purposeId,
      theme_id: themeId,
      created_by_admin_user_id: actor.adminUserId,
    })
    const creator = actor.adminUserId
    await sql`insert into words ${sql(
      handoffWordIds.map((id, index) => ({
        id,
        lemma: `handoff-${index}`,
        normalized_lemma: `handoff-${index}`,
        created_by_admin_user_id: creator,
      })),
    )}`
    await sql`insert into wordbook_words ${sql(
      handoffWordIds.map((id, index) => ({
        wordbook_id: handoffBookId,
        word_id: id,
        position: index + 1,
        created_by_admin_user_id: creator,
      })),
    )}`
    ;({ themeId: otherThemeId, scopeId: otherScopeId } = await createTestContentTheme(sql, creator))
    await revision(0)
    await sql`update words set archived_at = now() where id = ${handoffWord(1)}`
    const failed = await generating(2)
    await sql`update generation_runs set status = 'failed' where id = ${failed}`
    await generating(2, groupId, failed) // A pending retry has no generation_batch_id.
    await generating(3, otherGroupId) // Another purpose must not block this word.
    await revision(4, otherPurposeId)
    await revision(5, purposeId, otherThemeId, otherScopeId)
    await sql`update wordbook_words set archived_at = now() where wordbook_id = ${handoffBookId} and word_id = ${handoffWord(6)}`
  }, 20_000)

  afterAll(async () => {
    await sql`delete from generation_runs where word_id in ${sql(handoffWordIds)}`
    await sql`delete from word_revisions where word_id in ${sql(handoffWordIds)}`
    await sql`delete from wordbook_words where wordbook_id = ${handoffBookId}`
    await sql`delete from wordbooks where id = ${handoffBookId}`
    await sql`delete from words where id in ${sql(handoffWordIds)}`
    if (createdConversations.length) {
      await sql`delete from agent_conversations where id in ${sql(createdConversations)}`
    }
  })

  it('finds every unready member across pages, skips archived and pending retries, and preserves member order', async () => {
    const preview = await getWordbookGenerationPreview(handoffBookId, actor)
    expect(preview.unreadyWordIds).toHaveLength(108)
    expect(preview.eligibleCount).toBe(106)
    expect(preview.words).toHaveLength(100)
    expect(preview.words.slice(0, 3).map((word) => word.wordId)).toEqual(handoffWordIds.slice(3, 6))
    expect(preview.generatingWordIds).toEqual([handoffWordIds[2]])
    expect(preview.words.at(-1)?.wordId).toBe(handoffWordIds[103])
    expect(preview.words.some((word) => word.wordId === handoffWordIds[6])).toBe(false)
    const detail = await service.getWordbookDetail(
      handoffBookId,
      {
        memberArchived: 'active',
        memberWordIds: preview.unreadyWordIds,
        memberPage: 2,
      },
      actor,
    )
    expect(detail?.memberTotal).toBe(108)
    expect(detail?.memberPage).toBe(2)
    expect(detail?.members.every((member) => !member.latestRevision)).toBe(true)
  })

  it('hands off a full list without creating messages, objectives, proposals, batches or calls', async () => {
    const before = await sql`select (select count(*) from generation_batches)::int as batches,
      (select count(*) from generation_runs)::int as runs,
      (select count(*) from generation_provider_calls)::int as calls,
      (select count(*) from agent_proposals)::int as proposals`
    const preview = await getWordbookGenerationPreview(handoffBookId, actor)
    const result = await createWordbookGenerationHandoff(
      {
        wordbookId: handoffBookId,
        wordIds: preview.words.map((word) => word.wordId),
      },
      actor,
    )
    createdConversations.push(result.conversationId)
    expect(result.prefill).toContain('加入已有词本「手动词本」，不要新建词本')
    expect(result.prefill).toContain('测试语境')
    expect(result.prefill).toContain(preview.words.map((word) => word.lemma).join('\n'))
    const [conversation] =
      await sql`select mode, created_by_admin_user_id from agent_conversations where id = ${result.conversationId}`
    expect(conversation).toMatchObject({
      mode: 'content_operations',
      created_by_admin_user_id: actor.adminUserId,
    })
    expect(
      await sql`select id from agent_messages where conversation_id = ${result.conversationId}`,
    ).toHaveLength(0)
    expect(
      await sql`select id from agent_conversation_objectives where conversation_id = ${result.conversationId}`,
    ).toHaveLength(0)
    const after = await sql`select (select count(*) from generation_batches)::int as batches,
      (select count(*) from generation_runs)::int as runs,
      (select count(*) from generation_provider_calls)::int as calls,
      (select count(*) from agent_proposals)::int as proposals`
    expect(after).toEqual(before)
  })

  it.each([0, 1, 2, 6])(
    'rejects changed or unavailable member %s before creating a conversation',
    async (index) => {
      const before = await sql`select count(*)::int as n from agent_conversations`
      await expect(
        createWordbookGenerationHandoff(
          { wordbookId: handoffBookId, wordIds: [handoffWordIds[index]] },
          actor,
        ),
      ).rejects.toMatchObject({ code: 'INVALID_STATE' })
      expect(await sql`select count(*)::int as n from agent_conversations`).toEqual(before)
    },
  )

  it('rechecks fresh content and running work after the preview', async () => {
    const preview = await getWordbookGenerationPreview(handoffBookId, actor)
    const [first, second] = preview.words
    if (!first || !second) throw new Error('Expected eligible words')
    await revision(handoffWordIds.indexOf(first.wordId))
    await expect(
      createWordbookGenerationHandoff(
        { wordbookId: handoffBookId, wordIds: [first.wordId] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await generating(handoffWordIds.indexOf(second.wordId))
    await expect(
      createWordbookGenerationHandoff(
        { wordbookId: handoffBookId, wordIds: [second.wordId] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('rejects foreign members, duplicate IDs, more than 100 words, and missing write permissions', async () => {
    await expect(
      createWordbookGenerationHandoff({ wordbookId: handoffBookId, wordIds: [wordIds[0]] }, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    await expect(
      createWordbookGenerationHandoff(
        { wordbookId: handoffBookId, wordIds: [handoffWordIds[8], handoffWordIds[8]] },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      createWordbookGenerationHandoff(
        { wordbookId: handoffBookId, wordIds: handoffWordIds.slice(0, 101) },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      createWordbookGenerationHandoff(
        { wordbookId: handoffBookId, wordIds: [handoffWordIds[8]] },
        {
          ...actor,
          role: 'unknown' as ContentActor['role'],
        },
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await sql`update wordbooks set archived_at = now() where id = ${handoffBookId}`
    try {
      expect((await getWordbookGenerationPreview(handoffBookId, actor)).eligibleCount).toBe(0)
      await expect(
        createWordbookGenerationHandoff(
          { wordbookId: handoffBookId, wordIds: [handoffWordIds[8]] },
          actor,
        ),
      ).rejects.toMatchObject({ code: 'INVALID_STATE' })
    } finally {
      await sql`update wordbooks set archived_at = null where id = ${handoffBookId}`
    }
  })
})
