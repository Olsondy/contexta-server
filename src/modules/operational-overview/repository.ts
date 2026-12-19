import type { Sql } from 'postgres'
import type {
  AcquisitionSummary,
  AudioCurrent,
  BookUsage,
  BookUsageFilter,
  DateRange,
  FeedbackSummary,
  LearningTrend,
  ModelOverview,
  QualitySummary,
  Stock,
  TaskSummary,
  Totals,
} from './contracts'

export function createOverviewRepository(sql: Sql) {
  return {
    async stock(environment: string, canLearn: boolean): Promise<Stock> {
      const [row] = await sql<Stock[]>`
        select (select count(*)::int from words where archived_at is null) as words,
          (select count(*)::int from word_revisions where status = 'draft') as drafts,
          (select count(*)::int from word_revisions where status = 'in_review') as review,
          (select count(distinct r.wordbook_id)::int from wordbook_releases r
            join wordbooks b on b.id = r.wordbook_id and b.archived_at is null
            where r.environment = ${environment} and r.status = 'active'
              and not exists (select 1 from release_revocations v where v.release_id = r.id)) as published,
          ${canLearn ? sql`(select count(*)::int from learner_accounts where status <> 'closed')` : sql`null`} as accounts`
      if (!row) throw new Error('Missing stock result')
      if (!canLearn) delete row.accounts
      return row
    },
    /** Latest Revision of each (word, purpose, theme) line that has content; archived words excluded. */
    async quality(rulesetVersion: string): Promise<QualitySummary> {
      const rows = await sql<Array<{ grade: string; total: number }>>`
        select coalesce(q.grade, 'unrated') as grade, count(*)::int as total
        from word_revisions r
        join words w on w.id = r.word_id and w.archived_at is null
        left join content_quality_reports q on q.word_revision_id = r.id
          and q.content_hash = r.content_hash and q.ruleset_version = ${rulesetVersion}
        where r.content_hash is not null
          and not exists (
            select 1 from word_revisions n
            where n.word_id = r.word_id and n.purpose_id = r.purpose_id and n.theme_id = r.theme_id
              and n.revision_number > r.revision_number
          )
        group by 1`
      const count = (grade: string) => rows.find((row) => row.grade === grade)?.total ?? 0
      const grades = { A: count('A'), B: count('B'), C: count('C'), D: count('D'), F: count('F') }
      return {
        grades,
        unrated: count('unrated'),
        low: grades.D + grades.F,
        total: rows.reduce((sum, row) => sum + row.total, 0),
      }
    },
    async feedback(recentFrom: string): Promise<FeedbackSummary> {
      const [row] = await sql<FeedbackSummary[]>`
        select count(*) filter (where status = 'open')::int as open,
          count(*) filter (where business_date >= ${recentFrom})::int as recent
        from content_question_reports`
      if (!row) throw new Error('Missing feedback result')
      return row
    },
    async totals(canModel: boolean): Promise<Totals> {
      const [row] = await sql<Totals[]>`select (select count(*)::int from generation_runs) as tasks,
        ${canModel ? sql`(select count(*)::int from word_revisions where generation_run_id is not null)` : sql`null`} as "modelVersions",
        ${canModel ? sql`(select count(*)::int from tts_jobs)` : sql`null`} as "audioTasks"`
      if (!row) throw new Error('Missing totals result')
      if (!canModel) {
        delete row.modelVersions
        delete row.audioTasks
      }
      return row
    },
    async tasks(): Promise<TaskSummary> {
      const [row] = await sql<TaskSummary[]>`
        with ranked as (
          select r.id, r.status, coalesce(r.generation_batch_id, r.origin_generation_batch_id, p.generation_batch_id) as generation_batch_id, r.created_at, p.purpose_id,
            row_number() over (partition by r.word_id, p.purpose_id
              order by (r.status in ('pending','running')) desc, r.created_at desc, r.id desc) as position
          from generation_runs r join generation_batch_purposes p on p.id = r.batch_purpose_id
        ), active as (
          select * from ranked where status in ('pending','running') or (position = 1 and status = 'failed')
        ), groups as (
          select a.generation_batch_id as id, coalesce(s.title, '生成任务') as title, p.name as purpose,
            count(*) filter (where a.status = 'failed')::int as failed,
            count(*) filter (where a.status = 'pending')::int as pending,
            count(*) filter (where a.status = 'running')::int as running, max(a.created_at) as latest
          from active a join generation_batches b on b.id = a.generation_batch_id
          join approved_generation_schemes s on s.id = b.approved_generation_scheme_id
          join learning_purposes p on p.id = a.purpose_id
          group by a.generation_batch_id, s.title, p.name
        )
        select (select count(*)::int from active where status = 'failed') as failed,
          (select count(*)::int from active where status = 'pending') as pending,
          (select count(*)::int from active where status = 'running') as running,
          coalesce((select jsonb_agg(item) from (
            select id,title,purpose,failed,pending,running from groups
              order by (failed > 0) desc, latest desc, id limit 6
          ) item), '[]'::jsonb) as items`
      if (!row) throw new Error('Missing task result')
      return row
    },
    async learning(environment: string, range: DateRange): Promise<LearningTrend> {
      const [row] = await sql<LearningTrend[]>`
        with activity as materialized (
          select date(e.occurred_at at time zone ${range.timeZone}) as day,
            e.account_id, e.anonymous_subject_id
          from learning_events e join learning_training_sessions s on s.id = e.session_id
          where s.environment = ${environment} and e.type in ('answer','reveal')
            and e.occurred_at >= ${range.start.toISOString()}::timestamptz and e.occurred_at < ${range.end.toISOString()}::timestamptz
        ), registrations as materialized (
          select date(created_at at time zone ${range.timeZone}) as day, count(*)::int as total
          from learner_accounts where created_at >= ${range.start.toISOString()}::timestamptz and created_at < ${range.end.toISOString()}::timestamptz group by 1
        ), daily as (
          select day, count(*)::int as total from
            (select distinct day,account_id,anonymous_subject_id from activity) subjects group by day
        ),
        days as (select generate_series(${range.from}::date, ${range.to}::date, '1 day'::interval)::date as day)
        select (select count(*)::int from (select distinct account_id,anonymous_subject_id from activity) subjects) as learners,
          (select coalesce(sum(total),0)::int from registrations) as registrations,
          (select jsonb_agg(jsonb_build_object('date', to_char(days.day,'YYYY-MM-DD'),
            'learners',coalesce(d.total,0),'registrations',coalesce(r.total,0)) order by days.day)
            from days left join daily d using(day) left join registrations r using(day)) as points`
      if (!row) throw new Error('Missing learning result')
      return row
    },
    async acquisition(range: DateRange, today: string): Promise<AcquisitionSummary> {
      const [row] = await sql<AcquisitionSummary[]>`
        with cohort as materialized (
          select a.id, a.acquisition_scene as scene, a.acquisition_channel as channel,
            a.acquisition_share_challenge_id is not null as challenge,
            date(a.created_at at time zone ${range.timeZone}) as day
          from learner_accounts a
          where a.created_at >= ${range.start.toISOString()}::timestamptz
            and a.created_at < ${range.end.toISOString()}::timestamptz
        ), retained as (
          select c.*,
            exists (select 1 from learning_goal_word_days g
              where g.account_id = c.id and g.date = c.day + 1) as d1,
            exists (select 1 from learning_goal_word_days g
              where g.account_id = c.id and g.date = c.day + 7) as d7
          from cohort c
        ), groups as (
          select scene, channel, challenge, count(*)::int as accounts,
            count(*) filter (where day + 1 <= ${today}::date)::int as d1_eligible,
            count(*) filter (where day + 1 <= ${today}::date and d1)::int as d1_retained,
            count(*) filter (where day + 7 <= ${today}::date)::int as d7_eligible,
            count(*) filter (where day + 7 <= ${today}::date and d7)::int as d7_retained
          from retained group by scene, channel, challenge
        ), shared as (
          select count(*)::int as shares, coalesce(sum(s.open_count), 0)::int as opens,
            coalesce(sum(s.answer_count), 0)::int as answers,
            coalesce(sum(s.correct_count), 0)::int as correct,
            (select count(*)::int from learner_accounts a
              join share_challenges t on t.id = a.acquisition_share_challenge_id
              where t.created_at >= ${range.start.toISOString()}::timestamptz
                and t.created_at < ${range.end.toISOString()}::timestamptz) as new_accounts
          from share_challenges s
          where s.created_at >= ${range.start.toISOString()}::timestamptz
            and s.created_at < ${range.end.toISOString()}::timestamptz
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'scene', scene, 'channel', channel, 'challenge', challenge, 'accounts', accounts,
            'd1Eligible', d1_eligible, 'd1Retained', d1_retained,
            'd7Eligible', d7_eligible, 'd7Retained', d7_retained)
          order by accounts desc, channel nulls last, scene nulls last), '[]'::jsonb) as items,
          (select jsonb_build_object('shares', shares, 'opens', opens, 'answers', answers,
            'correct', correct, 'newAccounts', new_accounts) from shared) as challenges
        from (select * from groups order by accounts desc limit 50) top`
      if (!row) throw new Error('Missing acquisition result')
      return row
    },
    async books(
      environment: string,
      range: DateRange,
      filter: BookUsageFilter,
    ): Promise<BookUsage> {
      const search = `%${filter.query.replace(/[\\%_]/gu, '\\$&')}%`
      const [row] = await sql<BookUsage[]>`
        with subjects as (
          select distinct s.wordbook_id,e.account_id,e.anonymous_subject_id
          from learning_events e join learning_training_sessions s on s.id = e.session_id
          where s.environment = ${environment} and e.type in ('answer','reveal')
            and e.occurred_at >= ${range.start.toISOString()}::timestamptz and e.occurred_at < ${range.end.toISOString()}::timestamptz
        ), activity as (
          select wordbook_id,count(*)::int as learners from subjects group by wordbook_id
        ), matched as materialized (
          select b.id,b.name,p.name as purpose, coalesce(a.learners,0) as learners
          from wordbooks b join learning_purposes p on p.id = b.purpose_id
          left join activity a on a.wordbook_id = b.id
          where (b.archived_at is null or a.learners > 0) and (b.name ilike ${search} or p.name ilike ${search})
        ) select (select count(*)::int from matched) as total, ${filter.page}::int as page,
          coalesce((select jsonb_agg(item) from (select * from matched
            order by ${filter.sort === 'name' ? sql`name` : sql`learners desc`}, name, id
            limit 5 offset ${(filter.page - 1) * 5}) item), '[]'::jsonb) as items`
      if (!row) throw new Error('Missing book usage result')
      return row
    },
    async models(range: DateRange): Promise<ModelOverview> {
      const [row] = await sql<ModelOverview[]>`
        with calls as materialized (
          select status,input_tokens,output_tokens,cost_micros,cost_currency,cost_source
          from generation_provider_calls where started_at >= ${range.start.toISOString()}::timestamptz and started_at < ${range.end.toISOString()}::timestamptz
        ), output as materialized (
          select date(created_at at time zone ${range.timeZone}) as day, purpose_id from word_revisions
          where generation_run_id is not null and created_at >= ${range.start.toISOString()}::timestamptz and created_at < ${range.end.toISOString()}::timestamptz
        ), days as (select generate_series(${range.from}::date, ${range.to}::date, '1 day'::interval)::date as day),
        daily as (select day,count(*)::int as total from output group by day)
        select (select count(*)::int from output) as versions, count(*)::int as calls,
          count(*) filter(where status='succeeded')::int as succeeded,
          count(*) filter(where status='failed')::int as failed,
          count(*) filter(where status='running')::int as running,
          count(*) filter(where status='cancelled')::int as cancelled,
          count(*) filter(where status='unknown')::int as unknown,
          coalesce(sum(input_tokens),0)::double precision as "inputTokens",
          coalesce(sum(output_tokens),0)::double precision as "outputTokens",
          count(*) filter(where input_tokens is null or output_tokens is null)::int as "missingTokens",
          count(*) filter(where cost_micros is null or cost_currency is null or cost_source='unknown')::int as "missingCost",
          coalesce((select jsonb_agg(c) from (
            select cost_currency as currency,cost_source as source,sum(cost_micros)::double precision as micros,count(*)::int as calls
            from calls where cost_micros is not null and cost_currency is not null and cost_source <> 'unknown'
            group by cost_currency,cost_source order by cost_currency,cost_source::text
          ) c), '[]'::jsonb) as costs,
          (select jsonb_agg(jsonb_build_object('date',to_char(days.day,'YYYY-MM-DD'),'versions',coalesce(d.total,0)) order by days.day)
            from days left join daily d using(day)) as points,
          coalesce((select jsonb_agg(p) from (
            select p.id,p.name,count(*)::int as versions from output o join learning_purposes p on p.id = o.purpose_id
            group by p.id order by count(*) desc,p.id
          ) p), '[]'::jsonb) as purposes,
          (select jsonb_build_object('submitted',count(*)::int,'failed',count(*) filter(where status='failed')::int)
            from tts_jobs where created_at >= ${range.start.toISOString()}::timestamptz and created_at < ${range.end.toISOString()}::timestamptz) as audio
        from calls`
      if (!row) throw new Error('Missing model result')
      return row
    },
    async audioCurrent(): Promise<AudioCurrent> {
      const [row] = await sql<
        AudioCurrent[]
      >`select count(*) filter(where status='pending')::int as pending,
        count(*) filter(where status='running')::int as running from tts_jobs`
      if (!row) throw new Error('Missing audio result')
      return row
    },
  }
}
