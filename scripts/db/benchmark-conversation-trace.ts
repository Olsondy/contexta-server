import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import dotenv from 'dotenv'
import postgres from 'postgres'
import { readLocalDatabaseEnv } from './local-database-env'

const localDatabaseEnv = readLocalDatabaseEnv()
const inheritedEnvironment = { ...process.env }
dotenv.config({ path: '.env', quiet: true })

function required(name: string) {
  const value = inheritedEnvironment[name] ?? localDatabaseEnv[name] ?? process.env[name]
  if (!value) throw new Error(`${name} is required for the trace benchmark`)
  return value
}

function connectionUrl(role: string, password: string) {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = required('CONTEXTA_DATABASE_HOST')
  url.port = required('CONTEXTA_DATABASE_PORT')
  url.pathname = required('CONTEXTA_DATABASE_NAME')
  return url.toString()
}

type QueryPlan = {
  'Node Type'?: string
  'Index Name'?: string
  'Actual Rows'?: number
  'Shared Hit Blocks'?: number
  'Shared Read Blocks'?: number
  Plans?: QueryPlan[]
}

type ExplainResult = {
  Plan?: QueryPlan
  'Execution Time'?: number
  'Planning Time'?: number
}

function summarizePlan(rows: Array<{ 'QUERY PLAN': ExplainResult[] }>) {
  const result = rows[0]?.['QUERY PLAN']?.[0]
  const nodes: Array<{
    node: string
    index?: string
    rows?: number
    sharedHits?: number
    sharedReads?: number
  }> = []
  const visit = (plan: QueryPlan | undefined) => {
    if (!plan) return
    nodes.push({
      node: plan['Node Type'] ?? 'unknown',
      ...(plan['Index Name'] ? { index: plan['Index Name'] } : {}),
      ...(plan['Actual Rows'] === undefined ? {} : { rows: plan['Actual Rows'] }),
      ...(plan['Shared Hit Blocks'] === undefined ? {} : { sharedHits: plan['Shared Hit Blocks'] }),
      ...(plan['Shared Read Blocks'] === undefined
        ? {}
        : { sharedReads: plan['Shared Read Blocks'] }),
    })
    for (const child of plan.Plans ?? []) visit(child)
  }
  visit(result?.Plan)
  return {
    planningMs: result?.['Planning Time'] ?? null,
    executionMs: result?.['Execution Time'] ?? null,
    nodes,
  }
}

const appUrl = connectionUrl(required('CONTEXTA_APP_ROLE'), required('CONTEXTA_APP_PASSWORD'))
const sql = postgres(appUrl, { max: 1, prepare: false })
const stepCounts = [1, 10, 50] as const
let transactionStarted = false

async function relationBytes() {
  const [row] = await sql<Array<{ bytes: string }>>`
    select coalesce(sum(pg_total_relation_size(c.oid)), 0)::bigint::text as bytes
    from pg_class c
    where c.oid in (
      'agent_conversation_turn_traces'::regclass,
      'agent_conversation_trace_steps'::regclass,
      'agent_conversation_trace_payloads'::regclass
    )
  `
  return Number(row?.bytes ?? 0)
}

async function walLocation() {
  const [row] = await sql<Array<{ lsn: string }>>`
    select pg_current_wal_insert_lsn()::text as lsn
  `
  if (!row) throw new Error('Unable to read the current WAL location')
  return row.lsn
}

async function walBytes(from: string, to: string) {
  const [row] = await sql<Array<{ bytes: string }>>`
    select pg_wal_lsn_diff(${to}::pg_lsn, ${from}::pg_lsn)::bigint::text as bytes
  `
  return Number(row?.bytes ?? 0)
}

try {
  await sql`begin`
  transactionStarted = true
  const [seed] = await sql<Array<{ conversationId: string }>>`
    select id as "conversationId"
    from agent_conversations
    order by created_at
    limit 1
  `
  if (!seed) {
    throw new Error(
      'The trace benchmark requires one existing Conversation as a configuration seed',
    )
  }

  const results = []
  for (const stepCount of stepCounts) {
    const conversationId = randomUUID()
    const objectiveId = randomUUID()
    const userMessageId = randomUUID()
    const turnTraceId = randomUUID()
    const relationBefore = await relationBytes()
    const walBefore = await walLocation()
    const writeStartedAt = performance.now()

    await sql`
      insert into agent_conversations (
        id, mode, title, agent_configuration_id, agent_profile_version_id,
        agent_capability_set_version_id, agent_prompt_pack_version_id,
        agent_configuration_snapshot, agent_configuration_hash, created_by_admin_user_id
      )
      select
        ${conversationId}, mode, ${`Trace benchmark · ${stepCount} steps`},
        agent_configuration_id, agent_profile_version_id, agent_capability_set_version_id,
        agent_prompt_pack_version_id, agent_configuration_snapshot,
        agent_configuration_hash, created_by_admin_user_id
      from agent_conversations
      where id = ${seed.conversationId}
    `
    await sql`
      insert into agent_conversation_objectives (
        id, conversation_id, sequence, status, created_by_admin_user_id, resolved_at
      )
      select ${objectiveId}, ${conversationId}, 1, 'completed', created_by_admin_user_id, now()
      from agent_conversations
      where id = ${conversationId}
    `
    await sql`
      insert into agent_messages (
        id, conversation_id, objective_id, sequence, idempotency_key,
        role, kind, status, content
      ) values (
        ${userMessageId}, ${conversationId}, ${objectiveId}, 1, ${`benchmark:${turnTraceId}`},
        'user', 'text', 'completed', ${`Measure a ${stepCount}-step trace`}
      )
    `
    await sql`
      insert into agent_conversation_turn_traces (
        id, conversation_id, objective_id, user_message_id, sequence,
        idempotency_key, status, completeness, context_summary, context_snapshot,
        completed_at
      ) values (
        ${turnTraceId}, ${conversationId}, ${objectiveId}, ${userMessageId}, 1,
        ${`benchmark:${turnTraceId}`}, 'completed', 'complete',
        ${`Performance fixture with ${stepCount} steps`},
        ${sql.json({ schemaVersion: 'conversation-trace-context.v1', benchmark: true })},
        now()
      )
    `

    const payloadText = randomBytes(32 * 1024).toString('base64')
    const payloadBytes = Buffer.byteLength(JSON.stringify({ prompt: payloadText }))
    const payloadHash = createHash('sha256').update(payloadText).digest('hex')
    const stepIds: string[] = []
    for (let sequence = 1; sequence <= stepCount; sequence += 1) {
      const stepId = randomUUID()
      stepIds.push(stepId)
      await sql`
        insert into agent_conversation_trace_steps (
          id, turn_trace_id, sequence, kind, status, call_key,
          title, summary, completed_at
        ) values (
          ${stepId}, ${turnTraceId}, ${sequence}, 'assistant_generation', 'completed',
          ${`benchmark:${sequence}`}, ${`Step ${sequence}`}, 'Benchmark manifest row', now()
        )
      `
      await sql`
        insert into agent_conversation_trace_payloads (
          step_id, state, request_snapshot, response_snapshot,
          request_hash, response_hash, request_original_bytes, request_stored_bytes,
          response_original_bytes, response_stored_bytes
        ) values (
          ${stepId}, 'available', ${sql.json({ prompt: payloadText, sequence })},
          ${sql.json({ text: 'ok', sequence })}, ${payloadHash}, ${payloadHash},
          ${payloadBytes}, ${payloadBytes}, 32, 32
        )
      `
    }
    const writeMs = performance.now() - writeStartedAt
    const walAfter = await walLocation()
    const relationAfter = await relationBytes()

    const listPlan = await sql<Array<{ 'QUERY PLAN': ExplainResult[] }>>`
      explain (analyze, buffers, format json)
      select
        s.id, s.sequence, s.kind, s.status, s.title, s.summary,
        s.provider_call_id, p.state
      from agent_conversation_trace_steps s
      left join agent_conversation_trace_payloads p on p.step_id = s.id
      where s.turn_trace_id = ${turnTraceId}
      order by s.sequence
    `
    const listRows = await sql`
      select
        s.id, s.sequence, s.kind, s.status, s.title, s.summary,
        s.provider_call_id, p.state
      from agent_conversation_trace_steps s
      left join agent_conversation_trace_payloads p on p.step_id = s.id
      where s.turn_trace_id = ${turnTraceId}
      order by s.sequence
    `
    const detailStepId = stepIds.at(-1)
    if (!detailStepId) throw new Error('Benchmark step fixture was not created')
    const detailPlan = await sql<Array<{ 'QUERY PLAN': ExplainResult[] }>>`
      explain (analyze, buffers, format json)
      select
        s.id, s.sequence, s.kind, s.status, s.title, s.summary,
        p.state, p.request_snapshot, p.response_snapshot,
        p.request_hash, p.response_hash, p.request_original_bytes,
        p.response_original_bytes, p.redactions, p.purged_at
      from agent_conversation_trace_steps s
      left join agent_conversation_trace_payloads p on p.step_id = s.id
      where s.id = ${detailStepId}
      limit 1
    `
    const detailRows = await sql`
      select
        s.id, s.sequence, s.kind, s.status, s.title, s.summary,
        p.state, p.request_snapshot, p.response_snapshot,
        p.request_hash, p.response_hash, p.request_original_bytes,
        p.response_original_bytes, p.redactions, p.purged_at
      from agent_conversation_trace_steps s
      left join agent_conversation_trace_payloads p on p.step_id = s.id
      where s.id = ${detailStepId}
      limit 1
    `
    results.push({
      stepCount,
      payloadBytesPerStep: payloadBytes,
      writeMs: Number(writeMs.toFixed(3)),
      walBytes: await walBytes(walBefore, walAfter),
      relationGrowthBytes: relationAfter - relationBefore,
      manifestResponseBytes: Buffer.byteLength(JSON.stringify(listRows)),
      detailResponseBytes: Buffer.byteLength(JSON.stringify(detailRows)),
      manifestPlan: summarizePlan(listPlan),
      detailPlan: summarizePlan(detailPlan),
    })
  }

  const providerListPlan = await sql<Array<{ 'QUERY PLAN': ExplainResult[] }>>`
    explain (analyze, buffers, format json)
    select id, source_type, provider, model, status, input_tokens, output_tokens, latency_ms
    from generation_provider_calls
    order by started_at desc
    limit 50
  `
  const taskListPlan = await sql<Array<{ 'QUERY PLAN': ExplainResult[] }>>`
    explain (analyze, buffers, format json)
    select id, type, generation_run_id, status, attempts, available_at
    from background_jobs
    order by created_at desc
    limit 50
  `

  console.info(
    JSON.stringify(
      {
        schemaVersion: 'conversation-trace-benchmark.v1',
        database: required('CONTEXTA_DATABASE_NAME'),
        transaction: 'rolled_back',
        payloadNote: 'Each Step stores one approximately 44 KiB randomized request snapshot.',
        results,
        independentLists: {
          providerCalls: summarizePlan(providerListPlan),
          tasks: summarizePlan(taskListPlan),
          assertion:
            'Neither list query joins agent_conversation_trace_payloads, so payload size is outside both response shapes.',
        },
      },
      null,
      2,
    ),
  )
} finally {
  if (transactionStarted) await sql`rollback`
  await sql.end()
}
