import type { Sql, TransactionSql } from 'postgres'
import { validateTimeZone } from '@/lib/business-calendar'

type Handle = Sql | TransactionSql

export async function initializeBusinessCalendar(sql: Handle, runtimeTimeZone: string) {
  const zone = validateTimeZone(runtimeTimeZone)
  // The old release used Shanghai even when the operating system used another timezone.
  await sql`
    insert into business_calendar_state (id, time_zone)
    select 1, case when exists (select 1 from learning_events)
      or exists (select 1 from learning_daily_question_claims)
      or exists (select 1 from learning_daily_word_completions)
      then 'Asia/Shanghai' else ${zone} end
    on conflict (id) do nothing
  `
}

export async function inspectCalendarMigration(sql: Handle, target: string) {
  const zone = validateTimeZone(target)
  const [supported] = await sql`select name from pg_timezone_names where name = ${zone}`
  if (!supported) throw new Error(`PostgreSQL does not support timezone ${zone}`)
  const [state] = await sql<
    { time_zone: string }[]
  >`select time_zone from business_calendar_state where id = 1`
  if (!state) throw new Error('Calendar state is missing; run database migrations first')
  const [missing] = await sql<{ claims: number; completions: number; goalWords: number }[]>`
    select
      (select count(*)::int from learning_daily_question_claims c
       where not exists (select 1 from learning_events e
         join learning_training_sessions s on s.id = e.session_id
         where e.id = c.first_event_id and e.account_id = c.account_id
           and e.question_id = c.question_id and e.type in ('answer','reveal'))) as claims,
      (select count(*)::int from learning_daily_word_completions c
       where not exists (select 1 from learning_events e
         join learning_training_sessions s on s.id = e.session_id
         where e.account_id = c.account_id and s.wordbook_id = c.wordbook_id
           and s.word_id = c.word_id and e.type = 'complete' and s.purpose = 'practice'
           and e.occurred_at = c.completed_at)) as completions,
      (select count(*)::int from learning_goal_word_days c
       where not exists (select 1 from learning_events e
         join learning_training_sessions s on s.id = e.session_id
         where e.account_id = c.account_id and s.word_id = c.word_id
           and e.type = 'complete' and e.occurred_at = c.completed_at)) as "goalWords"
  `
  if (!missing) throw new Error('Calendar preflight did not return a result')
  return { source: state.time_zone, target: zone, missing }
}

export async function migrateBusinessCalendar(
  sql: Sql,
  input: { target: string; expectedSource: string; apply: boolean },
) {
  return sql.begin(async (tx) => {
    // Coordinate new application transactions; maintenance stops old binaries first.
    await tx`select pg_advisory_xact_lock(hashtextextended('business-calendar', 0))`
    const preflight = await inspectCalendarMigration(tx, input.target)
    if (!input.apply) return { ...preflight, applied: false }
    if (validateTimeZone(input.expectedSource) !== preflight.source) {
      throw new Error('Source timezone changed; run preflight again')
    }
    if (preflight.missing.claims || preflight.missing.completions || preflight.missing.goalWords) {
      throw new Error(`Missing source facts: ${JSON.stringify(preflight.missing)}`)
    }
    await tx`lock table learner_accounts, learning_events, learning_training_sessions,
      learning_daily_question_claims, learning_daily_word_completions, learning_goal_word_days
      in share row exclusive mode`
    // All source queries and destructive replacements share one transaction and lock.
    const checked = await inspectCalendarMigration(tx, input.target)
    if (checked.missing.claims || checked.missing.completions || checked.missing.goalWords)
      throw new Error('Source facts changed')
    await tx`create temporary table calendar_claims on commit drop as
      with eligible as (
        select e.*, date(e.occurred_at at time zone ${checked.target}) as activity_date
        from learning_events e
        join learner_accounts a on a.id = e.account_id and a.status <> 'closed'
        join learning_training_sessions s on s.id = e.session_id and s.account_id = e.account_id
        where e.type in ('answer','reveal') and e.question_id is not null
      )
      select distinct on (account_id, question_id, activity_date)
        account_id, question_id, activity_date, id as first_event_id
      from eligible order by account_id, question_id, activity_date, occurred_at, created_at, id`
    await tx`create temporary table calendar_completions on commit drop as
      with eligible as (
        select e.account_id, s.wordbook_id, s.word_id, e.occurred_at,
          date(e.occurred_at at time zone ${checked.target}) as activity_date
        from learning_events e
        join learner_accounts a on a.id = e.account_id and a.status <> 'closed'
        join learning_training_sessions s on s.id = e.session_id and s.account_id = e.account_id
        where e.type = 'complete' and s.purpose = 'practice'
          and exists (select 1 from learning_word_completions c where c.account_id = e.account_id
            and c.wordbook_id = s.wordbook_id and c.word_id = s.word_id)
      )
      select account_id, wordbook_id, word_id, activity_date, min(occurred_at) as completed_at
      from eligible group by account_id, wordbook_id, word_id, activity_date`
    // Keep the accepted scope: do not backfill completions from before three-part tracking.
    // Re-read source events because one old day may split into two dates in the target zone.
    await tx`create temporary table calendar_goal_words on commit drop as
      with tracked as (
        select account_id, word_id, min(completed_at) as since
        from learning_goal_word_days group by account_id, word_id
      )
      select e.account_id, s.word_id,
        date(e.occurred_at at time zone ${checked.target}) as date,
        min(e.occurred_at) as completed_at
      from learning_events e
      join learner_accounts a on a.id = e.account_id and a.status <> 'closed'
      join learning_training_sessions s on s.id = e.session_id and s.account_id = e.account_id
      join tracked t on t.account_id = e.account_id and t.word_id = s.word_id
        and e.occurred_at >= t.since
      where e.type = 'complete'
      group by 1, 2, 3`
    const [counts] = await tx<{ claims: number; completions: number }[]>`
      select (select count(*)::int from calendar_claims) as claims,
        (select count(*)::int from calendar_completions) as completions`
    if (!counts) throw new Error('Calendar validation did not return counts')
    await tx`delete from learning_daily_question_claims`
    await tx`insert into learning_daily_question_claims select * from calendar_claims`
    await tx`delete from learning_daily_word_completions`
    await tx`insert into learning_daily_word_completions (account_id,wordbook_id,word_id,activity_date,completed_at)
      select * from calendar_completions`
    await tx`delete from learning_goal_word_days`
    await tx`insert into learning_goal_word_days (account_id,word_id,date,completed_at)
      select * from calendar_goal_words`
    // Achievements are earned facts: preserve their original award date, time and reason.
    await tx`update business_calendar_state set time_zone = ${checked.target},
      previous_time_zone = ${checked.source}, migrated_at = now(),
      question_claims = ${counts.claims}, word_completions = ${counts.completions} where id = 1`
    return { ...checked, counts, applied: true }
  })
}
