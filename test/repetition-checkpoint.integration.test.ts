import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ContentActor } from '@/modules/content/service-contracts'
import { createTestContentTheme } from './fixtures/content-theme'

// Continuing reuses the operator retry, whose frozen-snapshot rules have their own tests; here
// it only has to leave a retry row behind, as the real one does.
vi.mock('@/modules/content/generation/batch-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/content/generation/batch-service')>()),
  retryGenerationRunByOperator: vi.fn(),
}))

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test') {
  throw new Error('Repetition checkpoint tests require contexta_test')
}
const sql = postgres(url, { max: 1 })
const prefix = `repetition-${randomUUID()}`
const ids = {
  source: randomUUID(),
  conversation: randomUUID(),
  objective: randomUUID(),
  proposal: randomUUID(),
  scheme: randomUUID(),
  snapshot: randomUUID(),
  batch: randomUUID(),
}
let adminId = ''
let themeId = ''
let scopeId = ''
let actor: ContentActor
let checkpoint: typeof import('@/modules/content/generation/repetition-checkpoint')
let output: typeof import('@/modules/content/generation/output-checkpoint')
let completedSeconds = 0

async function insert(table: string, row: Record<string, string | number | null>) {
  await sql`insert into ${sql(table)} ${sql(row)}`
}

beforeAll(async () => {
  checkpoint = await import('@/modules/content/generation/repetition-checkpoint')
  output = await import('@/modules/content/generation/output-checkpoint')
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Integration tests require an administrator')
  adminId = admin.id
  actor = { adminUserId: admin.id, role: 'admin' }
  const creator = { created_by_admin_user_id: adminId }
  await insert('content_sources', {
    id: ids.source,
    name: prefix,
    kind: 'manual',
    license_note: 'Test fixture',
    ...creator,
  })
  ;({ themeId, scopeId } = await createTestContentTheme(sql, adminId))
  await insert('agent_conversations', {
    id: ids.conversation,
    mode: 'content_operations',
    agent_configuration: '{}',
    agent_configuration_hash: prefix,
    ...creator,
  })
  await insert('agent_conversation_objectives', {
    id: ids.objective,
    conversation_id: ids.conversation,
    sequence: 1,
    ...creator,
  })
  await insert('agent_proposals', {
    id: ids.proposal,
    conversation_id: ids.conversation,
    objective_id: ids.objective,
    kind: 'scheme_draft',
    target_type: 'approved_generation_scheme',
    schema_version: 'test',
    input_summary: '{}',
    body: '{}',
    content_hash: prefix,
    ...creator,
  })
  await insert('approved_generation_schemes', {
    id: ids.scheme,
    schema_version: 'test',
    intent_key: 'content.generate',
    title: prefix,
    conversation_id: ids.conversation,
    objective_id: ids.objective,
    proposal_id: ids.proposal,
    approval_id: randomUUID(),
    configuration: '{}',
    confirmed_facts_hash: prefix,
    compiler_input_hash: prefix,
    scheme_hash: prefix,
    approved_by_admin_user_id: adminId,
    approved_at: new Date().toISOString(),
  })
  await insert('generation_selection_snapshots', {
    id: ids.snapshot,
    query: '{}',
    selection_hash: prefix,
    word_count: 0,
    ...creator,
  })
  await insert('generation_batches', {
    id: ids.batch,
    approved_generation_scheme_id: ids.scheme,
    selection_snapshot_id: ids.snapshot,
    proposal_id: ids.proposal,
    idempotency_key: ids.batch,
    scheme_hash: prefix,
    preflight: '{}',
    estimate: '{}',
    model_selection: '{}',
    model_selection_hash: prefix,
    requested_by_admin_user_id: adminId,
  })
}, 20_000)

// Rows live in this file's isolated schema, which teardown drops.
afterAll(async () => {
  await sql.end()
  const database = await import('@/db/client')
  await database.sql.end()
})

/** Another batch of the same scheme, for tests that act on a whole batch. */
async function createBatch() {
  const proposalId = randomUUID()
  const batchId = randomUUID()
  await insert('agent_proposals', {
    id: proposalId,
    conversation_id: ids.conversation,
    objective_id: ids.objective,
    kind: 'scheme_draft',
    target_type: 'approved_generation_scheme',
    schema_version: 'test',
    input_summary: '{}',
    body: '{}',
    content_hash: prefix,
    created_by_admin_user_id: adminId,
  })
  await insert('generation_batches', {
    id: batchId,
    approved_generation_scheme_id: ids.scheme,
    selection_snapshot_id: ids.snapshot,
    proposal_id: proposalId,
    idempotency_key: batchId,
    scheme_hash: prefix,
    preflight: '{}',
    estimate: '{}',
    model_selection: '{}',
    model_selection_hash: prefix,
    requested_by_admin_user_id: adminId,
  })
  return batchId
}

/** One purpose group of a batch, with its own purpose and wordbook. */
async function createGroup(batchId: string = ids.batch) {
  const purposeId = randomUUID()
  const wordbookId = randomUUID()
  const groupId = randomUUID()
  await insert('learning_purposes', {
    id: purposeId,
    code: purposeId,
    name: purposeId,
    normalized_name: purposeId,
  })
  await insert('wordbooks', {
    cover_preset_key: 'arch-book',
    theme_id: themeId,
    id: wordbookId,
    code: wordbookId,
    name: `${prefix}-${wordbookId}`,
    purpose_id: purposeId,
    created_by_admin_user_id: adminId,
  })
  await insert('generation_batch_purposes', {
    theme_id: themeId,
    theme_scope_revision_id: scopeId,
    id: groupId,
    generation_batch_id: batchId,
    purpose_id: purposeId,
    wordbook_id: wordbookId,
    selection_snapshot_id: ids.snapshot,
  })
  return { groupId, purposeId, batchId }
}

async function createWord() {
  const id = randomUUID()
  await insert('words', {
    id,
    lemma: `${prefix}-${id}`,
    normalized_lemma: `${prefix}-${id}`,
    created_by_admin_user_id: adminId,
  })
  return id
}

async function createRun(
  group: { groupId: string; batchId: string },
  wordId: string,
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  options: {
    retryOf?: string
    revisionId?: string
    lastError?: Record<string, unknown>
    /** Seconds from now; the default puts finished runs in the past, one second apart. */
    finishedIn?: number
  } = {},
) {
  const id = randomUUID()
  completedSeconds += 1
  const finishedAt = new Date(
    options.finishedIn === undefined
      ? Date.UTC(2026, 0, 1, 0, 0, completedSeconds)
      : Date.now() + options.finishedIn * 1000,
  ).toISOString()
  await insert('generation_runs', {
    id,
    word_id: wordId,
    batch_purpose_id: group.groupId,
    generation_batch_id: options.retryOf ? null : group.batchId,
    origin_generation_batch_id: group.batchId,
    retry_of_generation_run_id: options.retryOf ?? null,
    approved_generation_scheme_id: ids.scheme,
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
    requested_by_admin_user_id: adminId,
    word_revision_id: options.revisionId ?? null,
    last_error: options.lastError ? JSON.stringify(options.lastError) : null,
    started_at: status === 'pending' ? null : finishedAt,
    completed_at: status === 'pending' || status === 'running' ? null : finishedAt,
  })
  await insert('background_jobs', {
    id: randomUUID(),
    type: 'content_generation',
    generation_run_id: id,
    status: status === 'succeeded' ? 'succeeded' : status,
    payload: '{}',
    available_at: new Date(0).toISOString(),
  })
  return id
}

/** A succeeded run whose draft holds the given reading opening and question contexts. */
async function succeed(
  group: { groupId: string; purposeId: string; batchId: string },
  reading: string,
  questions: string[],
  finishedIn?: number,
) {
  const wordId = await createWord()
  const revisionId = randomUUID()
  await insert('word_revisions', {
    id: revisionId,
    word_id: wordId,
    purpose_id: group.purposeId,
    theme_id: themeId,
    theme_scope_revision_id: scopeId,
    revision_number: 1,
    status: 'draft',
    creation_method: 'agent',
    created_by_admin_user_id: adminId,
  })
  const modules = [
    { type: 'anchor-reading', payload: { paragraphs: [{ textEn: reading }] } },
    {
      type: 'practice-set',
      payload: { questions: questions.map((en) => ({ context: { text: { en } } })) },
    },
  ]
  for (const [position, module] of modules.entries()) {
    await insert('revision_content_modules', {
      id: randomUUID(),
      word_revision_id: revisionId,
      module_key: module.type,
      module_type: module.type,
      schema_version: 'test',
      position: position + 1,
      payload: JSON.stringify(module.payload),
      content_hash: randomUUID(),
    })
  }
  return createRun(group, wordId, 'succeeded', { revisionId, finishedIn })
}

async function recordCall(runId: string, operation: string, reasoningTokens: number | null) {
  await insert('generation_provider_calls', {
    id: randomUUID(),
    generation_run_id: runId,
    operation,
    provider: 'test',
    model: 'test',
    system_policy_version: 'test',
    prompt_version_id: 'test',
    prompt_bundle_version_id: 'test',
    rendered_prompt_hash: 'test',
    expected_schema_version: 'test',
    reasoning_tokens: reasoningTokens,
  })
}

async function recordGrade(runId: string, grade: string, createdAt: string) {
  await sql`insert into content_quality_reports
    (word_revision_id, content_hash, ruleset_version, grade, action,
     blocker_count, major_count, minor_count, hint_count, findings, created_at)
    select word_revision_id, ${randomUUID()}, 'test', ${grade}, 'none', 0, 0, 0, 0, '[]', ${createdAt}
    from generation_runs where id = ${runId}`
}

const REJECTED = { code: 'OUTPUT_NOT_JSON', errors: [{ code: 'OUTPUT_NOT_JSON' }] }

const DISTINCT_OPENINGS = [
  'the bus left early because',
  'after lunch the committee reviewed',
  'a small leak in the',
  'every spring our neighbours plant',
  'several readers wrote in asking',
  'during the storm two volunteers',
  'nobody expected the quiet library',
  'once the market opened its',
  'last winter the river froze',
  'with only ten minutes remaining',
  'before the final exam students',
  'most travellers never notice the',
  'under the new policy staff',
  'at the end of the',
  'three weeks into the project',
  'because the printer was broken',
]

async function succeedRepeating(
  group: { groupId: string; purposeId: string; batchId: string },
  index: number,
) {
  return succeed(group, `On a rainy Monday morning the office was quiet (${index}).`, [
    `Read the notice about item ${index}.`,
    `Look at the chart for item ${index}.`,
  ])
}

async function succeedDistinct(
  group: { groupId: string; purposeId: string; batchId: string },
  index: number,
) {
  return succeed(group, `${DISTINCT_OPENINGS[index]} something changed.`, [
    `Question ${index} part one asks about the reading.`,
    `Question ${index} part two asks about the word.`,
  ])
}

async function runStatus(id: string) {
  const [row] = await sql<
    Array<{ status: string; code: string | null; job: string }>
  >`select r.status, r.last_error->>'code' as code, j.status as job
    from generation_runs r join background_jobs j on j.generation_run_id = r.id where r.id = ${id}`
  return row
}

async function mockRetry() {
  const batchService = await import('@/modules/content/generation/batch-service')
  vi.mocked(batchService.retryGenerationRunByOperator).mockImplementation(async (input) => {
    const { sourceRunId } = input as { sourceRunId: string }
    const [source] = await sql<
      Array<{ word_id: string; batch_purpose_id: string; batch_id: string }>
    >`select word_id, batch_purpose_id, origin_generation_batch_id as batch_id
      from generation_runs where id = ${sourceRunId}`
    if (!source) throw new Error('Missing source run')
    const runId = await createRun(
      { groupId: source.batch_purpose_id, batchId: source.batch_id },
      source.word_id,
      'pending',
      { retryOf: sourceRunId },
    )
    return { runId } as Awaited<ReturnType<typeof batchService.retryGenerationRunByOperator>>
  })
}

describe('repetition checkpoint', () => {
  it('stops only the repeating group of a batch, at its eighth success, keeping operator retries', async () => {
    const repeating = await createGroup()
    const healthy = await createGroup()
    const repeatingRuns: string[] = []
    const healthyRuns: string[] = []
    for (let index = 0; index < 8; index++) {
      repeatingRuns.push(await succeedRepeating(repeating, index))
      healthyRuns.push(await succeedDistinct(healthy, index))
    }
    // A ninth success finished before its checkpoint ran: rank, not arrival, decides who checks.
    repeatingRuns.push(await succeedRepeating(repeating, 8))
    const queued = [
      await createRun(repeating, await createWord(), 'pending'),
      await createRun(repeating, await createWord(), 'pending'),
    ]
    const failedWord = await createWord()
    const failed = await createRun(repeating, failedWord, 'failed')
    const operatorRetry = await createRun(repeating, failedWord, 'pending', { retryOf: failed })
    const healthyQueued = await createRun(healthy, await createWord(), 'pending')

    expect(await checkpoint.runRepetitionCheckpoint(repeatingRuns[6] ?? '')).toEqual({
      status: 'skipped',
    })
    expect(await checkpoint.runRepetitionCheckpoint(repeatingRuns[8] ?? '')).toEqual({
      status: 'skipped',
    })
    expect(await checkpoint.runRepetitionCheckpoint(healthyRuns[7] ?? '')).toEqual({
      status: 'passed',
      checkpoint: 8,
    })
    const outcome = await checkpoint.runRepetitionCheckpoint(repeatingRuns[7] ?? '')
    expect(outcome).toMatchObject({
      status: 'stopped',
      checkpoint: 8,
      stop: { signal: 'reading-openings', value: 1 },
    })
    expect(outcome.status === 'stopped' && [...outcome.cancelledRunIds].sort()).toEqual(
      [...queued].sort(),
    )
    for (const id of queued) {
      expect(await runStatus(id)).toEqual({
        status: 'cancelled',
        code: 'REPETITION_GUARD_STOPPED',
        job: 'cancelled',
      })
    }
    expect((await runStatus(operatorRetry))?.status).toBe('pending')
    expect((await runStatus(healthyQueued))?.status).toBe('pending')
    const audits = await sql<Array<{ actor: string | null; metadata: Record<string, unknown> }>>`
      select actor_admin_user_id as actor, metadata from audit_logs
      where action = 'generation_batch.repetition_stopped' and target_id = ${ids.batch}`
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      actor: null,
      metadata: { batchPurposeId: repeating.groupId, checkpoint: 8, cancelledRunCount: 2 },
    })
    // The same checkpoint arriving twice finds nothing left to cancel.
    expect(await checkpoint.runRepetitionCheckpoint(repeatingRuns[7] ?? '')).toEqual({
      status: 'passed',
      checkpoint: 8,
    })
  })

  it('does not judge a group before its eighth success', async () => {
    const group = await createGroup()
    const runs: string[] = []
    for (let index = 0; index < 7; index++) runs.push(await succeedRepeating(group, index))
    const queued = await createRun(group, await createWord(), 'pending')
    for (const id of runs) {
      expect(await checkpoint.runRepetitionCheckpoint(id)).toEqual({ status: 'skipped' })
    }
    expect((await runStatus(queued))?.status).toBe('pending')
  })

  it('continues every stopped group of a batch and never stops those groups again', async () => {
    await mockRetry()
    const batchId = await createBatch()
    const groups = [await createGroup(batchId), await createGroup(batchId)]
    const runs = new Map<string, string[]>()
    const queued: string[] = []
    for (const group of groups) {
      const groupRuns: string[] = []
      for (let index = 0; index < 8; index++) groupRuns.push(await succeedRepeating(group, index))
      runs.set(group.groupId, groupRuns)
      queued.push(await createRun(group, await createWord(), 'pending'))
      queued.push(await createRun(group, await createWord(), 'pending'))
    }
    const [first, second] = groups
    if (!first || !second) throw new Error('Missing groups')
    const operatorCancelled = await createRun(first, await createWord(), 'cancelled', {
      lastError: { code: 'OPERATOR_CANCELLED', message: 'Cancelled by an administrator' },
    })
    for (const group of groups) {
      expect(
        (await checkpoint.runRepetitionCheckpoint(runs.get(group.groupId)?.[7] ?? '')).status,
      ).toBe('stopped')
    }

    const items = await checkpoint.continueStoppedGenerationRuns(
      { batchId, idempotencyKey: randomUUID() },
      actor,
    )
    expect(items.map((item) => item.sourceRunId).sort()).toEqual([...queued].sort())
    expect(items.every((item) => item.runId)).toBe(true)
    expect(
      await sql`select id from generation_runs where retry_of_generation_run_id = ${operatorCancelled}`,
    ).toHaveLength(0)
    const audits = await sql<Array<{ actor: string; metadata: Record<string, unknown> }>>`
      select actor_admin_user_id as actor, metadata from audit_logs
      where action = 'generation_batch.repetition_continued' and target_id = ${batchId}
      order by metadata->>'batchPurposeId'`
    expect(audits).toHaveLength(2)
    for (const audit of audits) {
      expect(audit).toMatchObject({ actor: adminId, metadata: { requeuedRunCount: 2 } })
    }
    await expect(
      checkpoint.continueStoppedGenerationRuns({ batchId, idempotencyKey: randomUUID() }, actor),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' })

    // The operator has judged this group: the sixteenth success does not stop it again.
    const firstRuns = runs.get(first.groupId) ?? []
    for (let index = 8; index < 16; index++) firstRuns.push(await succeedRepeating(first, index))
    const laterQueued = await createRun(first, await createWord(), 'pending')
    expect(await checkpoint.runRepetitionCheckpoint(firstRuns[15] ?? '')).toEqual({
      status: 'skipped',
    })
    expect((await runStatus(laterQueued))?.status).toBe('pending')
  })

  it("pauses a batch's queued tasks, continues them, and keeps checking the continued group", async () => {
    await mockRetry()
    const batchId = await createBatch()
    const group = await createGroup(batchId)
    const succeeded: string[] = []
    for (let index = 0; index < 4; index++) succeeded.push(await succeedRepeating(group, index))
    const running = await createRun(group, await createWord(), 'running')
    const queued = [
      await createRun(group, await createWord(), 'pending'),
      await createRun(group, await createWord(), 'pending'),
    ]
    const failedWord = await createWord()
    const failed = await createRun(group, failedWord, 'failed')
    const operatorRetry = await createRun(group, failedWord, 'pending', { retryOf: failed })

    expect(await checkpoint.pauseGenerationBatch({ batchId }, actor)).toEqual({ pausedRunCount: 2 })
    for (const id of queued) {
      expect(await runStatus(id)).toEqual({
        status: 'cancelled',
        code: 'OPERATOR_PAUSED',
        job: 'cancelled',
      })
    }
    expect((await runStatus(running))?.status).toBe('running')
    expect((await runStatus(operatorRetry))?.status).toBe('pending')
    const paused = await sql<Array<{ actor: string; metadata: Record<string, unknown> }>>`
      select actor_admin_user_id as actor, metadata from audit_logs
      where action = 'generation_batch.operator_paused' and target_id = ${batchId}`
    expect(paused).toEqual([
      expect.objectContaining({
        actor: adminId,
        metadata: expect.objectContaining({ pausedRunCount: 2 }),
      }),
    ])
    await expect(checkpoint.pauseGenerationBatch({ batchId }, actor)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    })

    const items = await checkpoint.continueStoppedGenerationRuns(
      { batchId, idempotencyKey: randomUUID() },
      actor,
    )
    expect(items.map((item) => item.sourceRunId).sort()).toEqual([...queued].sort())
    expect(
      await sql`select id from audit_logs
        where action = 'generation_batch.operator_continued' and target_id = ${batchId}`,
    ).toHaveLength(1)

    // Continuing a pause is not a judgement on repetition: the eighth success still stops the
    // group, including the retries that continued the pause.
    for (let index = 4; index < 8; index++) succeeded.push(await succeedRepeating(group, index))
    const outcome = await checkpoint.runRepetitionCheckpoint(succeeded[7] ?? '')
    expect(outcome.status).toBe('stopped')
    const continued = items.flatMap((item) => (item.runId ? [item.runId] : []))
    expect(outcome.status === 'stopped' && [...outcome.cancelledRunIds].sort()).toEqual(
      [...continued].sort(),
    )
    expect((await runStatus(operatorRetry))?.status).toBe('pending')
  })

  it('stops a group at the fourth bad output of its latest words and judges it afresh once continued', async () => {
    await mockRetry()
    const batchId = await createBatch()
    const group = await createGroup(batchId)
    const other = await createGroup(batchId)
    const good = async (index: number, finishedIn?: number) =>
      succeed(group, `${DISTINCT_OPENINGS[index]} something changed.`, [`Q ${index}`], finishedIn)
    const rejected = async (finishedIn?: number) =>
      createRun(group, await createWord(), 'failed', { lastError: REJECTED, finishedIn })
    const queued = [
      await createRun(group, await createWord(), 'pending'),
      await createRun(group, await createWord(), 'pending'),
    ]
    const otherQueued = await createRun(other, await createWord(), 'pending')

    // Rejected, repaired and low-graded words count; an outage says nothing about the output.
    await rejected()
    const repaired = await good(0)
    await recordCall(repaired, 'content_generation', 40)
    await recordCall(repaired, 'content_repair', 60)
    const lowGrade = await good(1)
    await recordGrade(lowGrade, 'D', '2026-01-01T00:00:00Z')
    await recordGrade(lowGrade, 'A', '2026-01-02T00:00:00Z')
    const outage = await createRun(group, await createWord(), 'failed', {
      lastError: { code: 'PROVIDER_TIMEOUT', message: 'timeout' },
    })
    expect(await output.runOutputCheckpoint(outage)).toEqual({ status: 'passed' })
    const clean = await good(2)
    expect(await output.runOutputCheckpoint(clean)).toEqual({ status: 'passed' })

    const stopped = await output.runOutputCheckpoint(await rejected())
    expect(stopped).toMatchObject({
      status: 'stopped',
      stop: { badCount: 4, sampleCount: 5, averageReasoningTokens: 50 },
    })
    expect(stopped.status === 'stopped' && [...stopped.cancelledRunIds].sort()).toEqual(
      [...queued].sort(),
    )
    for (const id of queued) {
      expect(await runStatus(id)).toEqual({
        status: 'cancelled',
        code: 'OUTPUT_GUARD_STOPPED',
        job: 'cancelled',
      })
    }
    expect((await runStatus(otherQueued))?.status).toBe('pending')

    // A word retried by hand while the model is still bad belongs to the time before continuing.
    await rejected(0)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const items = await checkpoint.continueStoppedGenerationRuns(
      { batchId, idempotencyKey: randomUUID() },
      actor,
    )
    expect(items.map((item) => item.sourceRunId).sort()).toEqual([...queued].sort())
    const audits = await sql<Array<{ action: string }>>`
      select action from audit_logs where target_id = ${batchId} order by action`
    expect(audits.map((audit) => audit.action)).toEqual([
      'generation_batch.output_continued',
      'generation_batch.output_stopped',
    ])

    // The words before continuing no longer count, but the group can be stopped again.
    for (let index = 0; index < 3; index++) {
      expect(await output.runOutputCheckpoint(await rejected(60 + index))).toEqual({
        status: 'passed',
      })
    }
    const again = await output.runOutputCheckpoint(await rejected(70))
    expect(again).toMatchObject({ status: 'stopped', stop: { badCount: 4, sampleCount: 4 } })
    expect(again.status === 'stopped' && [...again.cancelledRunIds].sort()).toEqual(
      items.flatMap((item) => item.runId ?? []).sort(),
    )
  })

  it('keeps a group running while bad outputs stay spread out', async () => {
    const group = await createGroup()
    const queued = await createRun(group, await createWord(), 'pending')
    // Three bad words leave the ten-word window before the next three arrive.
    for (let index = 0; index < 23; index++) {
      const runId =
        index % 10 < 3
          ? await createRun(group, await createWord(), 'failed', { lastError: REJECTED })
          : await succeed(group, `Reading ${index}`, [`Q ${index}`])
      expect(await output.runOutputCheckpoint(runId)).toEqual({ status: 'passed' })
    }
    expect((await runStatus(queued))?.status).toBe('pending')
  })

  it('refuses pausing or continuing without write permission', async () => {
    await expect(
      checkpoint.pauseGenerationBatch({ batchId: randomUUID() }, { ...actor, role: 'editor' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(
      checkpoint.continueStoppedGenerationRuns(
        { batchId: randomUUID(), idempotencyKey: randomUUID() },
        { ...actor, role: 'editor' },
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
  })
})
