import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import type { GenerationInput } from '@/modules/content/generation/contracts'
import { GenerationJobLeaseLostError } from '@/modules/content/generation/job-lease'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { processNextContentGenerationJob } from '@/modules/content/generation/processor'
import * as repository from '@/modules/content/generation/repository'
import {
  runGenerationStages,
  stableGenerationCallId,
} from '@/modules/content/generation/stage-runner'
import { createTestContentTheme } from './fixtures/content-theme'
import { validGenerationInput } from './fixtures/generation-input'

const url = process.env.DATABASE_URL
if (!url || new URL(url).pathname !== '/contexta_test')
  throw new Error('Recovery tests require contexta_test')
const sql = postgres(url, { max: 1 })
const ids = Object.fromEntries(
  [
    'source',
    'purpose',
    'book',
    'conversation',
    'objective',
    'proposal',
    'scheme',
    'selection',
    'batch',
    'group',
    'provider',
    'model',
  ].map((key) => [key, randomUUID()]),
) as Record<
  | 'source'
  | 'purpose'
  | 'book'
  | 'conversation'
  | 'objective'
  | 'proposal'
  | 'scheme'
  | 'selection'
  | 'batch'
  | 'group'
  | 'provider'
  | 'model',
  string
>
const purposeCode = `purpose-${ids.purpose.replaceAll('-', '').slice(0, 24)}`
const runIds: string[] = []
const wordIds: string[] = []
let themeId: string
let scopeId: string
let adminId: string
const mock = new MockAgentContentGenerationProvider()
async function insert(table: string, row: Record<string, string | number | null>) {
  await sql`insert into ${sql(table)} ${sql(row)}`
}
beforeAll(async () => {
  const [admin] = await sql<
    { id: string }[]
  >`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Test administrator is missing')
  adminId = admin.id
  const creator = { created_by_admin_user_id: adminId }
  await insert('content_sources', {
    id: ids.source,
    name: ids.source,
    kind: 'manual',
    license_note: 'test',
    ...creator,
  })
  ;({ themeId, scopeId } = await createTestContentTheme(sql, adminId))
  await insert('learning_purposes', {
    id: ids.purpose,
    code: purposeCode,
    name: ids.purpose,
    normalized_name: ids.purpose,
  })
  await insert('wordbooks', {
    cover_preset_key: 'arch-book',
    theme_id: themeId,
    id: ids.book,
    code: ids.book,
    name: ids.book,
    purpose_id: ids.purpose,
    ...creator,
  })
  await insert('agent_conversations', {
    id: ids.conversation,
    mode: 'content_operations',
    agent_configuration: '{}',
    agent_configuration_hash: ids.conversation,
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
    content_hash: ids.proposal,
    ...creator,
  })
  await insert('approved_generation_schemes', {
    id: ids.scheme,
    schema_version: 'test',
    intent_key: 'content.generate',
    title: ids.scheme,
    conversation_id: ids.conversation,
    objective_id: ids.objective,
    proposal_id: ids.proposal,
    approval_id: randomUUID(),
    configuration: '{}',
    confirmed_facts_hash: ids.scheme,
    compiler_input_hash: ids.scheme,
    scheme_hash: ids.scheme,
    approved_by_admin_user_id: adminId,
    approved_at: new Date().toISOString(),
  })
  await insert('generation_selection_snapshots', {
    id: ids.selection,
    query: '{}',
    selection_hash: ids.selection,
    word_count: 0,
    ...creator,
  })
  await insert('generation_batches', {
    id: ids.batch,
    approved_generation_scheme_id: ids.scheme,
    selection_snapshot_id: ids.selection,
    proposal_id: ids.proposal,
    idempotency_key: ids.batch,
    scheme_hash: ids.scheme,
    preflight: '{}',
    estimate: '{}',
    model_selection: '{}',
    model_selection_hash: ids.batch,
    requested_by_admin_user_id: adminId,
  })
  await insert('generation_batch_purposes', {
    theme_id: themeId,
    theme_scope_revision_id: scopeId,
    id: ids.group,
    generation_batch_id: ids.batch,
    purpose_id: ids.purpose,
    wordbook_id: ids.book,
    selection_snapshot_id: ids.selection,
  })
  await insert('generation_provider_versions', {
    id: ids.provider,
    code: ids.provider,
    version: 1,
    display_name: 'Recovery mock',
    protocol: 'mock',
    base_url: 'https://invalid.example',
    allowed_environments: '["local"]',
    capabilities: '{}',
    encrypted_api_key: 'test-unused',
    api_key_hint: 'test',
    ...creator,
  })
  await insert('generation_model_versions', {
    id: ids.model,
    provider_code: ids.provider,
    model_code: ids.model,
    version: 1,
    provider_version_id: ids.provider,
    supplier_model_id: 'mock',
    display_name: 'Recovery mock',
    context_window_tokens: 100000,
    max_output_tokens: 8000,
    capabilities: '{}',
    allowed_operations: '[]',
    allowed_environments: '["local"]',
    ...creator,
  })
}, 20_000)

afterAll(async () => {
  if (runIds.length) {
    await sql`update generation_runs set word_revision_id = null where id in ${sql(runIds)}`
    await sql`delete from word_revisions where word_id in ${sql(wordIds)}`
    await sql`delete from background_jobs where generation_run_id in ${sql(runIds)}`
    await sql`delete from generation_runs where id in ${sql(runIds)}`
  }
  await sql`delete from generation_batch_purposes where generation_batch_id = ${ids.batch}`
  await sql`delete from generation_batches where id = ${ids.batch}`
  await sql`delete from generation_selection_snapshots where id = ${ids.selection}`
  await sql`delete from approved_generation_schemes where id = ${ids.scheme}`
  await sql`delete from agent_proposals where id = ${ids.proposal}`
  await sql`delete from agent_conversation_objectives where id = ${ids.objective}`
  await sql`delete from agent_conversations where id = ${ids.conversation}`
  await sql`delete from wordbooks where id = ${ids.book}`
  await sql`delete from words where id in ${sql(wordIds)}`
  // Owned theme history is removed by isolated schema teardown.
  await sql`delete from learning_purposes where id = ${ids.purpose}`
  await sql`delete from generation_model_versions where id = ${ids.model}`
  await sql`delete from generation_provider_versions where id = ${ids.provider}`
  await sql.end()
  await (await import('@/db/client')).sql.end()
})

async function createRun(maxAttempts = 3, configure?: (input: GenerationInput) => void) {
  const runId = randomUUID()
  const wordId = randomUUID()
  runIds.push(runId)
  wordIds.push(wordId)
  const input = validGenerationInput()
  input.word.wordId = wordId
  input.source.sourceId = ids.source
  input.scheme.theme = {
    themeId,
    themeScopeRevisionId: scopeId,
    sourceId: ids.source,
    sourceName: ids.source,
    name: 'Recovery theme',
    scenes: ['测试语境'],
  }
  input.scheme.approvedGenerationSchemeId = ids.scheme
  input.scheme.targetPurposes = [purposeCode]
  input.batch = {
    generationBatchId: ids.batch,
    purposeGroupId: ids.group,
    selectionSnapshotId: ids.selection,
  }
  input.execution.providerVersionId = ids.provider
  input.execution.modelVersionId = ids.model
  input.execution.selectionSnapshotId = ids.selection
  input.execution.selectionWordIds = [wordId]
  input.routingSnapshot.content.provider = ids.provider
  input.requestedBy.adminUserId = adminId
  configure?.(input)
  await insert('words', {
    id: wordId,
    lemma: 'ubiquitous',
    normalized_lemma: wordId,
    created_by_admin_user_id: adminId,
  })
  await insert('generation_runs', {
    id: runId,
    word_id: wordId,
    generation_batch_id: ids.batch,
    origin_generation_batch_id: ids.batch,
    batch_purpose_id: ids.group,
    approved_generation_scheme_id: ids.scheme,
    scheme_hash: input.scheme.schemeHash,
    idempotency_key: runId,
    regeneration_key: runId,
    input_schema_version: input.schemaVersion,
    input_hash: input.inputHash,
    input_snapshot: JSON.stringify(input),
    system_policy_version: input.promptSnapshot.systemPolicyVersion,
    prompt_bundle_version_id: input.promptSnapshot.promptBundleVersionId,
    routing_policy_version_id: input.routingSnapshot.routingPolicyVersionId,
    requested_by_admin_user_id: adminId,
  })
  await insert('generation_run_stages', {
    id: randomUUID(),
    generation_run_id: runId,
    stage: 'content',
  })
  await insert('background_jobs', {
    id: randomUUID(),
    type: 'content_generation',
    generation_run_id: runId,
    payload: '{}',
    max_attempts: maxAttempts,
    available_at: new Date(0).toISOString(),
  })
  return runId
}
const provider = {
  async generate(...args: Parameters<typeof mock.generate>) {
    return { ...(await mock.generate(...args)), provider: ids.provider }
  },
}
async function claim(runId: string, workerId = 'old-worker') {
  const result = await repository.claimNextGenerationJob(workerId, new Date(), 300_000, runId)
  if (!result) throw new Error('Expected a claim')
  return result
}
async function expire(runId: string) {
  await sql`update background_jobs set locked_at = now() - interval '6 minutes' where generation_run_id = ${runId}`
}
async function run(runId: string) {
  return processNextContentGenerationJob({
    workerId: 'new-worker',
    provider,
    generationRunId: runId,
  })
}
async function executeWithoutDraft(claimed: repository.ClaimedGenerationRun) {
  return runGenerationStages(claimed.input, provider, {
    callbacks: repository.createGenerationPersistenceCallbacks(claimed),
    createCallId: (operation) =>
      stableGenerationCallId({ runId: claimed.runId, attempt: claimed.attempt, operation }),
  })
}

function gate() {
  let open = () => {}
  const wait = new Promise<void>((resolve) => {
    open = resolve
  })
  return { wait, open }
}

async function occupyCapacity() {
  const id = await createRun()
  const entered = gate()
  const release = gate()
  const completion = processNextContentGenerationJob({
    workerId: `occupied-${id}`,
    generationRunId: id,
    provider: {
      async generate(...args) {
        entered.open()
        await release.wait
        return provider.generate(...args)
      },
    },
  })
  await entered.wait
  return { release: release.open, completion }
}

async function limitProviderCalls(limit: number) {
  await sql`update generation_provider_versions set max_concurrent_calls = ${limit} where id = ${ids.provider}`
}

describe('Generation capacity admission through PostgreSQL', () => {
  afterEach(() => limitProviderCalls(4))

  it('applies a changed Provider limit to a Run that is already waiting', async () => {
    await limitProviderCalls(1)
    const occupied = await occupyCapacity()
    const id = await createRun(1)
    let finished = false
    const waiting = run(id).then((result) => {
      finished = true
      return result
    })
    try {
      await delay(1_200)
      expect(finished).toBe(false)
      await limitProviderCalls(2)
      expect((await waiting).status).toBe('succeeded')
    } finally {
      occupied.release()
      await occupied.completion
    }
  })

  it.each(['provider', 'scheme'])(
    'waits for %s capacity on the final attempt without calls, retries or duplicate Drafts',
    async (scope) => {
      await limitProviderCalls(scope === 'provider' ? 1 : 8)
      const occupied = await occupyCapacity()
      const id = await createRun(1, (input) => {
        input.routingSnapshot.executionPolicy.maxConcurrentSchemeCalls = scope === 'scheme' ? 1 : 8
      })
      let finished = false
      const waiting = run(id).then((result) => {
        finished = true
        return result
      })
      try {
        await delay(1_200)
        const [state] = await sql`
          select j.status, j.attempts,
            (select count(*)::int from generation_provider_calls where generation_run_id = ${id}) as calls
          from background_jobs j where generation_run_id = ${id}
        `
        expect(finished).toBe(false)
        expect(state).toMatchObject({ status: 'running', attempts: 1, calls: 0 })
      } finally {
        occupied.release()
        await occupied.completion
      }
      expect((await waiting).status).toBe('succeeded')
      const [counts] = await sql`
        select j.attempts,
          (select count(*)::int from generation_provider_calls where generation_run_id = ${id}) as calls,
          (select count(*)::int from word_revisions where generation_run_id = ${id}) as drafts
        from background_jobs j where generation_run_id = ${id}
      `
      expect(counts).toMatchObject({ attempts: 1, calls: 1, drafts: 1 })
    },
  )

  it.each(['cancel', 'shutdown'])(
    'honors %s while waiting without a Provider call',
    async (mode) => {
      await limitProviderCalls(1)
      const occupied = await occupyCapacity()
      const id = await createRun(3)
      const shutdown = new AbortController()
      const waiting = processNextContentGenerationJob({
        workerId: `waiting-${id}`,
        generationRunId: id,
        provider,
        shutdownSignal: shutdown.signal,
      })
      try {
        await vi.waitFor(async () => {
          const [job] =
            await sql`select status from background_jobs where generation_run_id = ${id}`
          expect(job?.status).toBe('running')
        })
        if (mode === 'cancel') {
          const { cancelGenerationRunByOperator } = await import(
            '@/modules/content/generation/batch-service'
          )
          await cancelGenerationRunByOperator(id, { adminUserId: adminId, role: 'admin' })
        } else {
          shutdown.abort()
        }
        expect((await waiting).status).toBe(mode === 'cancel' ? 'superseded' : 'rescheduled')
        const [state] = await sql`
          select j.status,
            (select count(*)::int from generation_provider_calls where generation_run_id = ${id}) as calls
          from background_jobs j where generation_run_id = ${id}
        `
        expect(state).toMatchObject({
          status: mode === 'cancel' ? 'cancelled' : 'pending',
          calls: 0,
        })
      } finally {
        occupied.release()
        await occupied.completion
      }
      if (mode === 'shutdown')
        await sql`update background_jobs set available_at = now() - interval '1 second' where generation_run_id = ${id}`
      expect((await run(id)).status).toBe(mode === 'cancel' ? 'idle' : 'succeeded')
    },
  )

  it('retains the rejected candidate while waiting to reserve its single Repair call', async () => {
    await limitProviderCalls(1)
    const id = await createRun(1)
    const claimed = await claim(id)
    const callbacks = repository.createGenerationPersistenceCallbacks(claimed)
    const repairWaiting = gate()
    let occupied: Awaited<ReturnType<typeof occupyCapacity>> | undefined
    const operations: string[] = []
    const execution = runGenerationStages(
      claimed.input,
      {
        async generate(request, options) {
          operations.push(request.operation)
          const result = await provider.generate(request, options)
          if (request.operation === 'content_generate') {
            const value = structuredClone(
              result.value,
            ) as import('@/modules/content/generation/contracts').GeneratedContentOutput
            const example = value.lexical.senses[0]?.examples[0]
            if (!example) throw new Error('Missing example fixture')
            example.sentence = 'This example leaves the target out.'
            return { ...result, value }
          }
          expect('originalCandidate' in request.input).toBe(true)
          return result
        },
      },
      {
        callbacks: {
          ...callbacks,
          async onProviderCall(call) {
            await callbacks.onProviderCall?.(call)
            if (call.request.operation === 'content_generate') occupied = await occupyCapacity()
          },
          async onProviderCallStarted(request, options) {
            if (request.operation === 'content_repair') repairWaiting.open()
            await callbacks.onProviderCallStarted?.(request, options)
          },
        },
        createCallId: (operation) =>
          stableGenerationCallId({ runId: id, attempt: claimed.attempt, operation }),
      },
    )
    await repairWaiting.wait
    try {
      await delay(1_200)
      expect(operations).toEqual(['content_generate'])
    } finally {
      occupied?.release()
      await occupied?.completion
    }
    const result = await execution
    expect(result.status).toBe('succeeded')
    expect(operations).toEqual(['content_generate', 'content_repair'])
    if (result.status === 'succeeded')
      await repository.persistGeneratedDraft(claimed, result.package)
    const [job] = await sql`select attempts from background_jobs where generation_run_id = ${id}`
    expect(job?.attempts).toBe(1)
  })
})

describe('Worker interruption recovery through PostgreSQL', () => {
  it('requeues a drain interruption, preserving unknown calls and finite attempts', async () => {
    const id = await createRun()
    const shutdown = new AbortController()
    const result = await processNextContentGenerationJob({
      workerId: 'draining-worker',
      generationRunId: id,
      shutdownSignal: shutdown.signal,
      provider: {
        async generate() {
          shutdown.abort()
          throw new ProviderGenerationError({
            category: 'cancelled',
            retryable: false,
            message: 'abort',
          })
        },
      },
    })
    expect(result.status).toBe('rescheduled')
    const [state] =
      await sql`select r.status as run_status, j.status as job_status, j.attempts from generation_runs r join background_jobs j on j.generation_run_id = r.id where r.id = ${id}`
    expect(state).toMatchObject({ run_status: 'pending', job_status: 'pending', attempts: 1 })
    const [call] =
      await sql`select status, error_category from generation_provider_calls where generation_run_id = ${id}`
    expect(call).toMatchObject({ status: 'unknown', error_category: 'worker_interrupted' })
    await sql`update background_jobs set available_at = now() - interval '1 second' where generation_run_id = ${id}`
    expect((await run(id)).status).toBe('succeeded')
  })

  it('recovers after a real SIGKILL while a child process is awaiting its Provider', async () => {
    const id = await createRun()
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
      import { claimNextGenerationJob, createGenerationPersistenceCallbacks } from './src/modules/content/generation/repository.ts'
      import { runGenerationStages } from './src/modules/content/generation/stage-runner.ts'
      if (new URL(process.env.DATABASE_URL).pathname !== '/contexta_test') throw new Error('Test DB required')
      const claim = await claimNextGenerationJob('killed-test-process', new Date(), 300000, process.env.RECOVERY_TEST_RUN_ID)
      if (!claim) throw new Error('Missing test claim')
      const keepAlive = setInterval(() => {}, 1000)
      await runGenerationStages(claim.input, { async generate() {
        process.send('awaiting-provider')
        return new Promise(() => {})
      } }, { callbacks: createGenerationPersistenceCallbacks(claim) })
      clearInterval(keepAlive)
    `,
      ],
      {
        env: { ...process.env, RECOVERY_TEST_RUN_ID: id },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    )
    let errors = ''
    child.stderr?.on('data', (data) => {
      errors += data.toString()
    })
    const exit = once(child, 'exit')
    try {
      const ready = await Promise.race([
        once(child, 'message'),
        exit.then(() => {
          throw new Error(`Recovery child exited: ${errors}`)
        }),
      ])
      expect(ready[0]).toBe('awaiting-provider')
      child.kill('SIGKILL')
      await exit
      await expire(id)
      expect((await run(id)).status).toBe('succeeded')
    } finally {
      child.kill('SIGKILL')
      await exit
    }
  }, 20_000)

  it('recovers a lost process and rejects late writes even with a reused worker name', async () => {
    const id = await createRun()
    const old = await claim(id, 'new-worker')
    // Stop after call registration, like a process killed before receiving the response.
    const callbacks = repository.createGenerationPersistenceCallbacks(old)
    await expect(
      runGenerationStages(
        old.input,
        {
          async generate() {
            throw new Error('process lost')
          },
        },
        {
          callbacks: {
            onStageStarted: callbacks.onStageStarted,
            onProviderCallStarted: callbacks.onProviderCallStarted,
          },
        },
      ),
    ).rejects.toThrow('process lost')
    await expire(id)
    expect((await run(id)).status).toBe('succeeded')
    await expect(callbacks.onStageStarted?.('content')).rejects.toBeInstanceOf(
      GenerationJobLeaseLostError,
    )
    const [unknown] =
      await sql`select count(*)::int as count from generation_provider_calls where generation_run_id = ${id} and status = 'unknown' and error_category = 'worker_lost'`
    expect(unknown?.count).toBe(1)
    const [audit] =
      await sql`select count(*)::int as count from audit_logs where target_id = ${id} and action = 'generation_run.recovered'`
    expect(audit?.count).toBe(1)
  })

  it.each(['lost', 'interrupted'])(
    'resumes validated output after the final attempt (%s) without a new call or duplicate Draft',
    async (mode) => {
      const id = await createRun(1)
      const old = await claim(id)
      const result = await executeWithoutDraft(old)
      expect(result.status).toBe('succeeded')
      if (mode === 'lost') await expire(id)
      else expect(await repository.interruptGenerationRun(old, new Date())).toBe('rescheduled')
      expect((await run(id)).status).toBe('succeeded')
      expect((await run(id)).status).toBe('idle')
      if (result.status === 'succeeded')
        await expect(repository.persistGeneratedDraft(old, result.package)).rejects.toBeInstanceOf(
          GenerationJobLeaseLostError,
        )
      const [counts] =
        await sql`select (select count(*)::int from word_revisions where generation_run_id = ${id}) as drafts, (select count(*)::int from generation_provider_calls where generation_run_id = ${id}) as calls`
      expect(counts).toMatchObject({ drafts: 1, calls: 1 })
    },
  )

  it('keeps an operator cancellation terminal and fences an in-flight late completion', async () => {
    const id = await createRun()
    const { cancelGenerationRunByOperator } = await import(
      '@/modules/content/generation/batch-service'
    )
    const result = await processNextContentGenerationJob({
      workerId: 'cancel-race',
      generationRunId: id,
      provider: {
        async generate(...args) {
          await cancelGenerationRunByOperator(id, { adminUserId: adminId, role: 'admin' })
          return provider.generate(...args)
        },
      },
    })
    expect(result.status).toBe('superseded')
    await expire(id)
    expect((await run(id)).status).toBe('idle')
    const [record] = await sql`select status from generation_runs where id = ${id}`
    expect(record?.status).toBe('cancelled')
    const [call] =
      await sql`select status, error_category from generation_provider_calls where generation_run_id = ${id}`
    expect(call).toMatchObject({ status: 'cancelled', error_category: 'operator_cancelled' })
  })

  it('replays a metered response lost before stage persistence while retaining its usage', async () => {
    const id = await createRun()
    const old = await claim(id)
    const callbacks = repository.createGenerationPersistenceCallbacks(old)
    await expect(
      runGenerationStages(old.input, provider, {
        callbacks: {
          ...callbacks,
          onStageSucceeded() {
            throw new Error('killed before output commit')
          },
        },
      }),
    ).rejects.toThrow('killed before output commit')
    await expire(id)
    expect((await run(id)).status).toBe('succeeded')
    const [calls] =
      await sql`select count(*)::int as count from generation_provider_calls where generation_run_id = ${id} and status = 'succeeded'`
    expect(calls?.count).toBe(2)
  })

  it('does not replay an unknown outcome that was not caused by Worker loss', async () => {
    const id = await createRun()
    const old = await claim(id)
    await executeWithoutDraft(old)
    await sql`update generation_run_stages set status = 'running', output = null where generation_run_id = ${id}`
    await sql`update generation_provider_calls set status = 'unknown', error_category = 'external_unknown' where generation_run_id = ${id}`
    await expire(id)
    expect((await run(id)).status).toBe('failed')
    const [record] =
      await sql`select last_error->>'code' as code from generation_runs where id = ${id}`
    expect(record?.code).toBe('PROVIDER_CALL_OUTCOME_UNKNOWN')
  })

  it('defers an unreachable Provider without spending attempts, tokens or call allowance', async () => {
    const id = await createRun(1)
    const unreachable = {
      async generate(): Promise<never> {
        throw new ProviderGenerationError({
          category: 'unavailable',
          retryable: true,
          unreachable: true,
          message: 'Content generation Provider cannot be reached',
        })
      },
    }
    const waits: number[] = []
    for (let round = 0; round < 3; round += 1) {
      const before = Date.now()
      const result = await processNextContentGenerationJob({
        workerId: 'unreachable-worker',
        generationRunId: id,
        provider: unreachable,
      })
      expect(result.status).toBe('rescheduled')
      const [state] =
        await sql`select r.status as run_status, r.last_error->>'code' as code, j.status as job_status, j.attempts, j.max_attempts, j.available_at from generation_runs r join background_jobs j on j.generation_run_id = r.id where r.id = ${id}`
      expect(state).toMatchObject({
        run_status: 'pending',
        code: 'PROVIDER_UNREACHABLE',
        job_status: 'pending',
        attempts: round + 1,
        max_attempts: round + 2,
      })
      waits.push(new Date(state?.available_at).getTime() - before)
      await sql`update background_jobs set available_at = now() - interval '1 second' where generation_run_id = ${id}`
    }
    expect(waits[0]).toBeGreaterThanOrEqual(29_000)
    expect(waits[0]).toBeLessThan(40_000)
    expect(waits[1]).toBeGreaterThanOrEqual(59_000)
    expect(waits[2]).toBeGreaterThanOrEqual(119_000)
    const calls =
      await sql`select status, error_category, metadata->>'providerUnreachable' as unreachable from generation_provider_calls where generation_run_id = ${id}`
    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call).toMatchObject({
        status: 'failed',
        error_category: 'unavailable',
        unreachable: 'true',
      })
    }
    const [audit] =
      await sql`select count(*)::int as count from audit_logs where target_id = ${id} and action = 'generation_run.deferred'`
    expect(audit?.count).toBe(3)

    expect((await run(id)).status).toBe('succeeded')
    const [done] =
      await sql`select r.status, j.attempts, j.max_attempts from generation_runs r join background_jobs j on j.generation_run_id = r.id where r.id = ${id}`
    expect(done).toMatchObject({ status: 'succeeded', attempts: 4, max_attempts: 4 })
  })

  it('keeps the usual retry rules when only the Repair call cannot reach the Provider', async () => {
    const id = await createRun()
    const result = await processNextContentGenerationJob({
      workerId: 'unreachable-repair-worker',
      generationRunId: id,
      provider: {
        async generate(request, options) {
          if (request.operation === 'content_repair')
            throw new ProviderGenerationError({
              category: 'unavailable',
              retryable: true,
              unreachable: true,
              message: 'Content generation Provider cannot be reached',
            })
          const generated = await provider.generate(request, options)
          const value = structuredClone(
            generated.value,
          ) as import('@/modules/content/generation/contracts').GeneratedContentOutput
          const example = value.lexical.senses[0]?.examples[0]
          if (!example) throw new Error('Missing example fixture')
          example.sentence = 'This example leaves the target out.'
          return { ...generated, value }
        },
      },
    })
    expect(result.status).toBe('rescheduled')
    const [state] =
      await sql`select r.last_error->>'code' as code, j.attempts, j.max_attempts from generation_runs r join background_jobs j on j.generation_run_id = r.id where r.id = ${id}`
    expect(state).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', attempts: 1, max_attempts: 3 })
    const [audit] =
      await sql`select count(*)::int as count from audit_logs where target_id = ${id} and action = 'generation_run.deferred'`
    expect(audit?.count).toBe(0)
  })

  it('lets an operator cancel a Run that waits for an unreachable Provider', async () => {
    const id = await createRun()
    const result = await processNextContentGenerationJob({
      workerId: 'unreachable-worker',
      generationRunId: id,
      provider: {
        async generate(): Promise<never> {
          throw new ProviderGenerationError({
            category: 'unavailable',
            retryable: true,
            unreachable: true,
            message: 'Content generation Provider cannot be reached',
          })
        },
      },
    })
    expect(result.status).toBe('rescheduled')
    const { cancelGenerationRunByOperator } = await import(
      '@/modules/content/generation/batch-service'
    )
    await cancelGenerationRunByOperator(id, { adminUserId: adminId, role: 'admin' })
    await sql`update background_jobs set available_at = now() - interval '1 second' where generation_run_id = ${id}`
    expect((await run(id)).status).toBe('idle')
    const [record] = await sql`select status from generation_runs where id = ${id}`
    expect(record?.status).toBe('cancelled')
  })

  it('fails a lost final attempt instead of making another model call', async () => {
    const id = await createRun(1)
    await claim(id)
    await expire(id)
    expect((await run(id)).status).toBe('failed')
    const [record] =
      await sql`select last_error->>'code' as code from generation_runs where id = ${id}`
    expect(record?.code).toBe('JOB_ATTEMPTS_EXHAUSTED')
  })
})
