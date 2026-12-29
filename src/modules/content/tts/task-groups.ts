import { inArray, type SQL, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import type { DbHandle } from '@/modules/audit/service'
import { splitLemmaList } from '@/modules/content/word-rules'
import type { TtsJobAttemptSummary, TtsJobStatus, TtsJobSummary } from './contracts'
import { presentTtsFailure } from './failure-presentation'
import {
  activeAudioForSlot,
  resolvedPrerequisiteFailures,
  slotRevoicedAfter,
} from './failure-resolution'
import { ttsItemLabel } from './item-labels'
import { speechPresetForAdapter } from './speech-presets'
import { pronunciationAccent } from './word-pronunciation'

type AttemptRow = Omit<
  TtsJobAttemptSummary,
  'createdAt' | 'startedAt' | 'completedAt' | 'itemLabels'
> & {
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  adapterKey: string | null
  hasExecution: boolean
  slots: Array<{ slotKey: string; contentRef: string | null; accent: string }>
}

/** Per-word outcome of a task: a word is done when all its audio is, failed when any failed. */
export type AudioTaskWordCounts = {
  total: number
  succeeded: number
  failed: number
  pending: number
  running: number
  cancelled: number
}

export type AudioTaskGroup = {
  key: string
  revisionId: string | null
  wordId: string | null
  /** Set when the task is a bulk operation (#273); its jobs span many revisions. */
  batchId: string | null
  wordCounts: AudioTaskWordCounts
  firstJobId: string
  latestJobId: string
  jobIds: string[]
  attempts: TtsJobAttemptSummary[]
  /** The jobs whose word pronunciation belongs to this task; empty without history. */
  pronunciationJobIds: string[]
  retryJobIds: string[]
  trigger: TtsJobSummary['trigger']
  status: TtsJobStatus
  itemCount: number
  succeededCount: number
  failedCount: number
  pendingCount: number
  runningCount: number
  cancelledCount: number
  createdAt: Date
  updatedAt: Date
  failureReason: string | null
  retryBlockedReason: string | null
  /** The first audio still failing and why, named like its execution records name it. */
  currentFailure: { label: string; message: string | null } | null
}

type TaskKeyScope = {
  keys: string[]
  revisionIds: string[]
  wordIds: string[]
  taskIds: string[]
  batchIds: string[]
}

/**
 * Task keys are `revision:<id>`, `word:<id>`, `batch:<tts job batch id>` or
 * `task:<generation run or job id>`; ids are matched natively. Replacements of a version's or a
 * word's audio are a task of their own, keyed with a trailing `:replace`.
 */
function scopeFromKeys(keys: readonly string[]): TaskKeyScope {
  const scope: TaskKeyScope = { keys: [], revisionIds: [], wordIds: [], taskIds: [], batchIds: [] }
  for (const key of keys) {
    const [kind, id = ''] = key.split(':')
    if (!/^[0-9a-f-]{36}$/u.test(id)) continue
    if (kind === 'revision') scope.revisionIds.push(id)
    else if (kind === 'word') scope.wordIds.push(id)
    else if (kind === 'task') scope.taskIds.push(id)
    else if (kind === 'batch') scope.batchIds.push(id)
    else continue
    scope.keys.push(key)
  }
  return scope
}

function uuidList(ids: readonly string[]) {
  return ids.length
    ? sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )
    : sql`null::uuid`
}

/**
 * The content version whose task shows a job's word pronunciation: the version the job also voiced
 * or was created for, or for a retry the one of the job it retries. A pronunciation generated or
 * replaced on its own has none and is listed per word.
 */
function pronunciationOwnersCte(scope?: TaskKeyScope) {
  const wordScope = scope
    ? sql`and (item.word_id in (${uuidList(scope.wordIds)}) or item.word_id in (
        select revision.word_id from word_revisions revision
        where revision.id in (${uuidList(scope.revisionIds)})))`
    : sql``
  return sql`voiced_words as (
      select distinct job.id as job_id, job.retry_of_tts_job_id as retry_of,
        job.target_revision_id, item.word_id
      from tts_jobs job join tts_job_items item on item.tts_job_id = job.id
      where job.batch_id is null and item.word_id is not null ${wordScope}
    ), direct_owners as (
      select voiced.job_id, voiced.retry_of, voiced.word_id,
        coalesce(voiced.target_revision_id, (
          select revision.id from tts_job_items sibling
          join word_revisions revision on revision.id = sibling.word_revision_id
          where sibling.tts_job_id = voiced.job_id and revision.word_id = voiced.word_id
          order by revision.created_at desc, revision.id limit 1)) as revision_id
      from voiced_words voiced
    ), owner_lineage as (
      select owner.job_id, owner.word_id, owner.retry_of, owner.revision_id
      from direct_owners owner
      union all
      select lineage.job_id, lineage.word_id, parent.retry_of, parent.revision_id
      from owner_lineage lineage join direct_owners parent
        on parent.job_id = lineage.retry_of and parent.word_id = lineage.word_id
      where lineage.revision_id is null
    ), pronunciation_owners as (
      select job_id, word_id, revision_id from owner_lineage where revision_id is not null
    )`
}

/**
 * One row per (job, revision) a task is made of; `scope` keeps only the listed tasks. A job of a
 * bulk operation belongs to its batch's task (#273). Word pronunciation joins the task of the
 * content version it was voiced with, and is a task of its own only without one. Audio an operator
 * replaced never joins the task that first generated it. With `batchId`, only that batch's jobs
 * are read and each of its revisions is a task of its own, keyed `revision:<id>` within the batch.
 */
function membersCte(scope?: TaskKeyScope, batchId?: string) {
  const inBatch = batchId !== undefined
  const itemScope = sql.join(
    [
      inBatch ? sql`and job.batch_id = ${batchId}` : sql``,
      scope
        ? sql`and (item.word_revision_id in (${uuidList(scope.revisionIds)})
            or item.word_id in (${uuidList(scope.wordIds)})
            or owner.revision_id in (${uuidList(scope.revisionIds)})
            or job.batch_id in (${uuidList(scope.batchIds)}))`
        : sql``,
    ],
    sql` `,
  )
  const jobScope = inBatch
    ? sql`and false`
    : scope
      ? sql`and (job.target_revision_id in (${uuidList(scope.revisionIds)})
        or job.batch_id in (${uuidList(scope.batchIds)})
        or (job.target_revision_id is null
          and coalesce(job.root_generation_run_id, job.source_generation_run_id, job.id) in (${uuidList(scope.taskIds)})))`
      : sql``
  // A revision of a batch can also have jobs of its own; the key filter keeps them apart.
  const keyScope = scope
    ? scope.keys.length
      ? sql`where member.task_key in (${sql.join(
          scope.keys.map((key) => sql`${key}`),
          sql`, `,
        )})`
      : sql`where false`
    : sql``
  const itemKey = inBatch
    ? sql`case when item.word_id is not null then 'word:' || item.word_id::text
        else 'revision:' || item.word_revision_id::text end`
    : sql`case when job.batch_id is not null then 'batch:' || job.batch_id::text
        else case when coalesce(item.word_revision_id, owner.revision_id) is not null
            then 'revision:' || coalesce(item.word_revision_id, owner.revision_id)::text
            else 'word:' || item.word_id::text end
          || case when job.trigger = 'manual' and item.binding_mode = 'replace'
            then ':replace' else '' end end`
  const itemTaskRevision = inBatch
    ? sql`item.word_revision_id`
    : sql`case when job.batch_id is null then coalesce(item.word_revision_id, owner.revision_id) end`
  const itemTaskBatch = inBatch ? sql`null::uuid` : sql`job.batch_id`
  return sql`${pronunciationOwnersCte(scope)}, members as (
      select member.* from (
        select distinct job.id as job_id, item.word_revision_id as revision_id, item.word_id,
          ${itemKey} as task_key, ${itemTaskRevision} as task_revision_id,
          ${itemTaskBatch} as task_batch_id,
          job.trigger, job.status, job.created_at, job.updated_at,
          false as prerequisite, job.last_error
        from tts_jobs job join tts_job_items item on item.tts_job_id = job.id
        left join pronunciation_owners owner
          on owner.job_id = job.id and owner.word_id = item.word_id
        where true ${itemScope}
        union all
        select job.id, job.target_revision_id, null::uuid,
          case when job.batch_id is not null then 'batch:' || job.batch_id::text
            when job.target_revision_id is not null then 'revision:' || job.target_revision_id::text
            else 'task:' || coalesce(job.root_generation_run_id, job.source_generation_run_id, job.id)::text end,
          case when job.batch_id is null then job.target_revision_id end, job.batch_id,
          job.trigger, job.status, job.created_at, job.updated_at,
          job.execution_snapshot is null, job.last_error
        from tts_jobs job where not exists (select 1 from tts_job_items item where item.tts_job_id = job.id)
          ${jobScope}
      ) member ${keyScope}
    )`
}

/**
 * Whether a task has a searched word: one entry matches part of a word, several match whole words
 * (see splitLemmaList). They are the same words the list shows: the revision's
 * word, or for a task without revision the word of its first job's generation run.
 */
function taskWordMatches(lemmas: readonly string[]) {
  const matches =
    lemmas.length > 1
      ? sql`lower(word.lemma) in (${sql.join(
          lemmas.map((lemma) => sql`${lemma}`),
          sql`, `,
        )})`
      : sql`strpos(lower(word.lemma), ${lemmas[0] ?? ''}) > 0`
  return sql`case when task.batch_id is not null then exists (
      select 1 from tts_jobs job
      join tts_job_items item on item.tts_job_id = job.id
      left join word_revisions revision on revision.id = item.word_revision_id
      join words word on word.id = coalesce(item.word_id, revision.word_id)
      where job.batch_id = task.batch_id and ${matches})
    when task.task_key like 'word:%' then exists (
      select 1 from words word where word.id = split_part(task.task_key, ':', 2)::uuid
        and ${matches})
    when task.revision_id is not null then exists (
      select 1 from word_revisions revision
      join words word on word.id = revision.word_id
      join learning_purposes purpose on purpose.id = revision.purpose_id
      where revision.id = task.revision_id and ${matches})
    else exists (
      select 1 from tts_jobs job
      join generation_runs run on run.id = job.source_generation_run_id
      join words word on word.id = run.word_id
      join generation_batch_purposes batch_purpose on batch_purpose.id = run.batch_purpose_id
      join learning_purposes purpose on purpose.id = batch_purpose.purpose_id
      where job.id = task.first_job_id and job.execution_snapshot is null
        and ${matches}) end`
}

export type AudioTaskFilter = {
  /** `attention` keeps failed and cancelled tasks, as the content generation tab does. */
  status: TtsJobStatus | 'all' | 'attention'
  trigger: TtsJobSummary['trigger'] | 'all'
  /** One or several of the task's words, in any case; empty matches every task. */
  search: string
  /** Lists the revisions of this bulk operation instead of the task center's tasks. */
  batchId?: string
}

/**
 * Keys of the matching tasks, in list order (latest activity first). Without a status filter this
 * reads only job rows; a status filter needs every task's current status, but not its history.
 */
export async function loadAudioTaskIndex(
  filter: AudioTaskFilter,
  handle: DbHandle = db,
): Promise<string[]> {
  const lemmas = splitLemmaList(filter.search)
  const conditions = [
    filter.trigger === 'all' ? sql`true` : sql`task.trigger = ${filter.trigger}`,
    lemmas.length ? taskWordMatches(lemmas) : sql`true`,
  ]
  if (filter.status !== 'all') {
    const groups = await loadAudioTaskGroups(handle, {
      batchId: filter.batchId,
      withHistory: false,
      where: sql.join(
        [
          filter.status === 'attention'
            ? sql`task.status in ('failed', 'cancelled')`
            : sql`task.status = ${filter.status}`,
          ...conditions,
        ],
        sql` and `,
      ),
    })
    return groups.map((group) => group.key)
  }
  const rows = await handle.execute<{ task_key: string }>(sql`
    with recursive ${membersCte(undefined, filter.batchId)}, task as (
      select member.task_key, member.task_revision_id as revision_id,
        member.task_batch_id as batch_id,
        (array_agg(member.job_id order by member.created_at, member.job_id))[1] as first_job_id,
        (array_agg(member.trigger order by member.created_at, member.job_id))[1] as trigger,
        max(member.updated_at) as updated_at
      from members member
      group by member.task_key, member.task_revision_id, member.task_batch_id
    )
    select task.task_key from task where ${sql.join(conditions, sql` and `)}
    order by task.updated_at desc, task.task_key
  `)
  return rows.map((row) => row.task_key)
}

/**
 * Groups jobs into audio tasks with their current status. `taskKeys` limits the work to those tasks
 * (a list page or one drawer); `withHistory: false` skips the per-attempt history, and `where`
 * filters the final rows (aliased `task`). `batchId` groups that batch's jobs by revision.
 */
export async function loadAudioTaskGroups(
  handle: DbHandle = db,
  options: {
    taskKeys?: readonly string[]
    withHistory?: boolean
    where?: SQL
    batchId?: string
  } = {},
): Promise<AudioTaskGroup[]> {
  if (options.taskKeys && options.taskKeys.length === 0) return []
  const withHistory = options.withHistory ?? true
  // A batch job holds up to 100 words and items all start when it is claimed, so inside a batch a
  // word's own elapsed time comes from its provider calls; elsewhere the job's times are the word's.
  const inBatch = options.batchId !== undefined
  const callSpans = inBatch
    ? sql`call_spans as (
        select ranked.task_key, ranked.tts_job_id as job_id, min(call.started_at) as started_at,
          case when bool_or(call.completed_at is null) then null else max(call.completed_at) end as completed_at
        from ranked_items ranked join tts_provider_calls call on call.tts_job_item_id = ranked.id
        group by ranked.task_key, ranked.tts_job_id
      )`
    : sql`call_spans as (
        select null::text as task_key, null::uuid as job_id,
          null::timestamptz as started_at, null::timestamptz as completed_at where false
      )`
  const spanStart = inBatch ? sql`span.started_at` : sql`job.started_at`
  const spanEnd = inBatch ? sql`span.completed_at` : sql`job.completed_at`
  const resolved = await resolvedPrerequisiteFailures(undefined, handle)
  const prerequisiteResolved = resolved.length ? inArray(sql`member.job_id`, resolved) : sql`false`
  const rows = await handle.execute<{
    task_key: string
    revision_id: string | null
    batch_id: string | null
    word_count: number
    words_succeeded: number
    words_failed: number
    words_pending: number
    words_running: number
    words_cancelled: number
    first_job_id: string
    latest_job_id: string
    job_ids: string[]
    attempts: AttemptRow[]
    retry_job_ids: string[]
    trigger: TtsJobSummary['trigger']
    status: TtsJobStatus
    item_count: number
    succeeded_count: number
    failed_count: number
    pending_count: number
    running_count: number
    cancelled_count: number
    created_at: Date | string
    updated_at: Date | string
    failure_reason: string | null
    retry_blocked_reason: string | null
    first_failure: {
      slotKey: string
      contentRef: string | null
      accent: string
      errorCode: string | null
      lastError: string | null
    } | null
  }>(sql`
    with recursive ${membersCte(
      options.taskKeys ? scopeFromKeys(options.taskKeys) : undefined,
      options.batchId,
    )}, task_jobs as (
      -- A batch job is a member once per revision; job-level summaries count it once.
      select distinct on (member.task_key, member.job_id) member.*
      from members member order by member.task_key, member.job_id
    ), ranked_items as (
      select member.task_key, item.*, member.status as job_status,
        row_number() over (partition by member.task_key, coalesce(item.word_id, item.word_revision_id), item.slot_instance_key, item.reading_key
          order by member.created_at desc, member.job_id desc, item.id desc) as slot_rank
      from members member join tts_job_items item on item.tts_job_id = member.job_id
        and coalesce(item.word_id, item.word_revision_id) = coalesce(member.word_id, member.revision_id)
    ), slots as (
      select ranked.*,
        case when ranked.status in ('pending', 'running') and ranked.job_status in ('pending', 'running') then ranked.status::text
          when ${activeAudioForSlot(
            sql`ranked.word_revision_id`,
            sql`ranked.slot_instance_key`,
            sql`ranked.source_text_hash`,
            {
              bindingMode: sql`ranked.binding_mode`,
              expectedBindingVersion: sql`ranked.expected_binding_version`,
              wordId: sql`ranked.word_id`,
              readingKey: sql`ranked.reading_key`,
              createdAt: sql`ranked.created_at`,
            },
          )} then 'succeeded'
          -- Outdated by a content edit and voiced again elsewhere: nothing is left to handle here.
          when ranked.status in ('succeeded', 'failed') and ${slotRevoicedAfter({
            revisionId: sql`ranked.word_revision_id`,
            wordId: sql`ranked.word_id`,
            readingKey: sql`ranked.reading_key`,
            slot: sql`ranked.slot_instance_key`,
            textHash: sql`ranked.source_text_hash`,
            createdAt: sql`ranked.created_at`,
          })} then 'succeeded'
          when ranked.status = 'succeeded' and ranked.audio_asset_id is not null then 'failed'
          when ranked.job_status = 'failed' and ranked.status in ('pending','running') then 'failed'
          when ranked.job_status = 'cancelled' and ranked.status in ('pending','running') then 'cancelled'
          else ranked.status::text end as current_status
      from ranked_items ranked where slot_rank = 1
    ), slot_summary as (
      select task_key, count(*)::int as item_count,
        count(*) filter (where current_status = 'succeeded')::int as succeeded_count,
        count(*) filter (where current_status = 'failed')::int as failed_count,
        count(*) filter (where current_status = 'pending')::int as pending_count,
        count(*) filter (where current_status = 'running')::int as running_count,
        count(*) filter (where current_status in ('pending', 'running') and job_status = 'running')::int as active_job_count,
        count(*) filter (where current_status = 'cancelled')::int as cancelled_count,
        array_agg(distinct tts_job_id) filter (where current_status = 'failed' and job_status = 'failed') as retry_ids,
        (array_agg(jsonb_build_object('slotKey', slot_key, 'contentRef', content_ref, 'accent', accent,
          'errorCode', error_code, 'lastError', last_error) order by position, id)
          filter (where current_status = 'failed'))[1] as first_failure
      from slots group by task_key
    ), word_states as (
      select task_key, coalesce(word_id, word_revision_id) as target_id,
        case when bool_or(current_status = 'running') then 'running'
          when bool_or(current_status = 'pending') then 'pending'
          when bool_or(current_status = 'failed') then 'failed'
          when bool_or(current_status = 'cancelled') then 'cancelled'
          else 'succeeded' end as word_status
      from slots group by task_key, coalesce(word_id, word_revision_id)
    ), word_summary as (
      select task_key, count(*)::int as word_count,
        count(*) filter (where word_status = 'succeeded')::int as words_succeeded,
        count(*) filter (where word_status = 'failed')::int as words_failed,
        count(*) filter (where word_status = 'pending')::int as words_pending,
        count(*) filter (where word_status = 'running')::int as words_running,
        count(*) filter (where word_status = 'cancelled')::int as words_cancelled
      from word_states group by task_key
    ), task_summary as (
      select member.task_key, member.task_revision_id as revision_id,
        member.task_batch_id as batch_id,
        (array_agg(member.job_id order by member.created_at, member.job_id))[1] as first_job_id,
        (array_agg(member.job_id order by member.created_at desc, member.job_id desc))[1] as latest_job_id,
        array_agg(member.job_id order by member.created_at desc, member.job_id desc) as job_ids,
        (array_agg(member.trigger order by member.created_at, member.job_id))[1] as trigger,
        (array_agg(member.status::text order by member.created_at desc, member.job_id desc))[1] as latest_status,
        min(member.created_at) as created_at, max(member.updated_at) as updated_at,
        bool_or(member.prerequisite and not (${prerequisiteResolved})) as unmet_prerequisite,
        bool_or(${prerequisiteResolved}) as resolved_prerequisite,
        (array_agg(member.last_error order by member.created_at desc, member.job_id desc)
          filter (where member.prerequisite and not (${prerequisiteResolved})))[1] as prerequisite_error,
        array_agg(member.job_id) filter (where member.prerequisite and not (${prerequisiteResolved})) as prerequisite_ids
      from task_jobs member
      group by member.task_key, member.task_revision_id, member.task_batch_id
    ), execution_counts as (
      select task_key, tts_job_id as job_id, count(*)::int as item_count,
        count(*) filter (where status = 'succeeded')::int as succeeded_count,
        count(*) filter (where status = 'failed')::int as failed_count,
        count(*) filter (where status = 'pending')::int as pending_count,
        count(*) filter (where status = 'running')::int as running_count,
        count(*) filter (where status = 'cancelled')::int as cancelled_count,
        bool_or(binding_mode = 'replace') as replacing,
        -- Item names say what one version's execution covered; a batch row does not list them.
        case when task_key not like 'batch:%' then jsonb_agg(jsonb_build_object(
          'slotKey', slot_key, 'contentRef', content_ref, 'accent', accent) order by position)
          else '[]'::jsonb end as slots
      from ranked_items group by task_key, tts_job_id
    ), ${callSpans}, execution_history as (
      select member.task_key, jsonb_agg(jsonb_build_object(
        'id', member.job_id, 'status', member.status,
        'trigger', job.trigger, 'retryOfJobId', job.retry_of_tts_job_id,
        'replacing', coalesce(counts.replacing, false), 'slots', coalesce(counts.slots, '[]'::jsonb),
        'providerName', coalesce(nullif(job.execution_snapshot->'provider'->>'displayName', ''), provider.display_name),
        'providerCode', coalesce(job.execution_snapshot->'provider'->>'providerCode', ''),
        'adapterKey', job.execution_snapshot->'provider'->>'adapterKey',
        'hasExecution', job.execution_snapshot is not null,
        'itemCount', coalesce(counts.item_count, 0),
        'succeededCount', coalesce(counts.succeeded_count, 0),
        'failedCount', coalesce(counts.failed_count, 0),
        'pendingCount', coalesce(counts.pending_count, 0),
        'runningCount', coalesce(counts.running_count, 0),
        'cancelledCount', coalesce(counts.cancelled_count, 0),
        'startedAt', ${spanStart}, 'completedAt', ${spanEnd}, 'createdAt', job.created_at
      ) order by member.created_at desc, member.job_id desc) as attempts
      from task_jobs member join tts_jobs job on job.id = member.job_id
      left join execution_counts counts on counts.task_key = member.task_key and counts.job_id = member.job_id
      left join call_spans span on span.task_key = member.task_key and span.job_id = member.job_id
      left join tts_provider_versions provider on provider.id::text = job.execution_snapshot->'provider'->>'providerVersionId'
      group by member.task_key
    ), tasks as (
      select task.*, ${withHistory ? sql`history.attempts` : sql`'[]'::jsonb as attempts`},
        coalesce(slot.item_count,0)::int as item_count,
        coalesce(slot.succeeded_count,0)::int as succeeded_count,
        coalesce(slot.failed_count,0)::int as failed_count,
        coalesce(slot.pending_count,0)::int as pending_count,
        coalesce(slot.running_count,0)::int as running_count,
        coalesce(slot.cancelled_count,0)::int as cancelled_count,
        coalesce(word.word_count,0)::int as word_count,
        coalesce(word.words_succeeded,0)::int as words_succeeded,
        coalesce(word.words_failed,0)::int as words_failed,
        coalesce(word.words_pending,0)::int as words_pending,
        coalesce(word.words_running,0)::int as words_running,
        coalesce(word.words_cancelled,0)::int as words_cancelled,
        coalesce(slot.retry_ids,'{}'::uuid[]) || coalesce(task.prerequisite_ids,'{}'::uuid[]) as retry_job_ids,
        slot.first_failure,
        case when slot.running_count > 0 or slot.active_job_count > 0 then 'running'
          when slot.pending_count > 0 then 'pending'
          when task.unmet_prerequisite or slot.failed_count > 0 then 'failed'
          when slot.cancelled_count > 0 then 'cancelled'
          when slot.item_count > 0 then 'succeeded'
          when task.resolved_prerequisite then 'succeeded'
          else task.latest_status end as status,
        case when task.unmet_prerequisite then task.prerequisite_error else null end as failure_reason
      from task_summary task left join slot_summary slot on slot.task_key = task.task_key
      left join word_summary word on word.task_key = task.task_key
      ${withHistory ? sql`join execution_history history on history.task_key = task.task_key` : sql``}
    )
    select task.*, case when task.status = 'failed' and task.revision_id is null
        and task.batch_id is null and task.task_key like 'task:%' then '请先重试内容'
      else null end as retry_blocked_reason
    from tasks task where ${options.where ?? sql`true`}
    order by task.updated_at desc, task.task_key
  `)
  return rows.map((row) => ({
    key: row.task_key,
    revisionId: row.revision_id,
    wordId: row.task_key.startsWith('word:') ? (row.task_key.split(':')[1] ?? null) : null,
    batchId: row.batch_id,
    wordCounts: {
      total: row.word_count,
      succeeded: row.words_succeeded,
      failed: row.words_failed,
      pending: row.words_pending,
      running: row.words_running,
      cancelled: row.words_cancelled,
    },
    firstJobId: row.first_job_id,
    latestJobId: row.latest_job_id,
    jobIds: row.job_ids,
    attempts: row.attempts.map(({ adapterKey, hasExecution, slots, ...attempt }) => ({
      ...attempt,
      itemLabels: slots.map(ttsItemLabel),
      providerName:
        attempt.providerName ||
        (adapterKey === 'fake'
          ? '模拟语音服务'
          : ((adapterKey ? speechPresetForAdapter(adapterKey)?.name : null) ??
            (hasExecution ? '历史语音服务' : '未选择语音服务'))),
      createdAt: new Date(attempt.createdAt),
      startedAt: attempt.startedAt ? new Date(attempt.startedAt) : null,
      completedAt: attempt.completedAt ? new Date(attempt.completedAt) : null,
    })),
    pronunciationJobIds: row.attempts.flatMap((attempt) =>
      attempt.slots.some((slot) => pronunciationAccent(slot.slotKey)) ? [attempt.id] : [],
    ),
    retryJobIds: [...new Set(row.retry_job_ids)],
    trigger: row.trigger,
    status: row.status,
    itemCount: row.item_count,
    succeededCount: row.succeeded_count,
    failedCount: row.failed_count,
    pendingCount: row.pending_count,
    runningCount: row.running_count,
    cancelledCount: row.cancelled_count,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    failureReason: row.failure_reason,
    retryBlockedReason: row.retry_blocked_reason,
    currentFailure: row.first_failure
      ? {
          label: ttsItemLabel(row.first_failure),
          message: presentTtsFailure(row.first_failure.errorCode, row.first_failure.lastError),
        }
      : null,
  }))
}
