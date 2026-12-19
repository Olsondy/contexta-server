import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, platform, release } from 'node:os'
import postgres from 'postgres'
import { readPublishingSummary } from '@/modules/operational-overview/publishing'
import { overviewRange } from '@/modules/operational-overview/range'
import { createOverviewRepository } from '@/modules/operational-overview/repository'
import { createOverviewService } from '@/modules/operational-overview/service'

/** Opt-in synthetic query benchmark. Temporary tables disappear with this connection. */
export async function benchmarkOverview(
  url: string,
  probes: { read: () => Promise<unknown>; write: () => Promise<unknown> },
) {
  if (new URL(url).pathname !== '/contexta_test')
    throw new Error('Benchmark requires contexta_test')
  let captured: { text: string; parameters: readonly unknown[] } | undefined
  let queries = 0
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    debug: (_id, text, parameters) => {
      queries += 1
      captured = { text, parameters }
    },
  })
  const results: unknown[] = []
  const now = new Date('2026-03-12T12:00Z')
  const repository = {
    ...createOverviewRepository(sql),
    publishing: (environment: string) => readPublishingSummary(sql, environment, 'fake'),
  }
  const percentile = (times: number[]) =>
    [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
  const measure = async (name: string, work: () => Promise<unknown>, rounds = 10) => {
    const times: number[] = []
    const queryStart = queries
    for (let i = 0; i < rounds; i++) {
      const start = performance.now()
      await work()
      times.push(performance.now() - start)
    }
    results.push({ name, rounds, p95ms: percentile(times), queries: queries - queryStart })
    console.info(name, percentile(times))
    mkdirSync('.tmp/overview', { recursive: true })
    writeFileSync('.tmp/overview/benchmark-progress.log', JSON.stringify(results, null, 2))
  }
  try {
    const [seed] = await sql<
      { session: string; question: string }[]
    >`select session_id as session, question_id as question from learning_events where type in ('answer','reveal') limit 1`
    if (!seed) throw new Error('Run through the today-summary integration fixture')
    await sql`create temporary table learning_training_sessions (like public.learning_training_sessions including all)`
    await sql`insert into learning_training_sessions
      select (jsonb_populate_record(null::public.learning_training_sessions, to_jsonb(s) ||
        jsonb_build_object('id',md5('session' || n::text)::uuid, 'account_id',null, 'anonymous_subject_id',md5(n::text)::uuid))).*
      from public.learning_training_sessions s cross join generate_series(0,4999) n where s.id=${seed.session}`
    await sql`analyze learning_training_sessions`
    for (const [label, count] of [
      ['ordinary', 2000],
      ['high', 250000],
    ] as const) {
      await sql`create temporary table learning_events (like public.learning_events including all)`
      // Compare the old session/account indexes with the candidate range index, even after migration.
      const rangeIndexes = await sql<{ indexname: string }[]>`select indexname from pg_indexes
        where schemaname = (select nspname from pg_namespace where oid=pg_my_temp_schema())
          and tablename='learning_events' and indexdef like '%(occurred_at)%'`
      for (const index of rangeIndexes) await sql`drop index ${sql(index.indexname)}`
      await sql`insert into learning_events(id,anonymous_subject_id,session_id,question_id,type,client_event_id,occurred_at)
        select gen_random_uuid(), md5((n % 5000)::text)::uuid, md5('session' || (n % 5000)::text)::uuid, ${seed.question}::uuid, 'reveal',gen_random_uuid(),
          ${now}::timestamptz - (n % 365) * interval '1 day' - (n % 86400) * interval '1 second'
        from generate_series(1,${count}::int) n`
      await sql`analyze learning_events`
      for (const indexed of [false, true]) {
        if (indexed)
          await sql`create index benchmark_learning_range_idx on learning_events(occurred_at) where type in ('answer','reveal')`
        for (const days of [1, 7, 30, 90]) {
          const range = overviewRange(
            {
              from: new Date(now.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10),
              to: '2026-03-12',
            },
            now,
            'Asia/Shanghai',
          )
          await measure(
            `${label}/${indexed ? 'range-index' : 'existing-index'}/${days}d/aggregate`,
            () => repository.learning('local', range),
          )
          const query = captured
          if (!query) throw new Error('No query captured')
          const plan = await sql.unsafe(
            `explain (analyze, buffers, format json) ${query.text}`,
            query.parameters as Parameters<typeof sql.unsafe>[1],
          )
          results.push({ name: `${label}/${indexed}/${days}d/plan`, plan })
          if (indexed) {
            const service = createOverviewService(repository, {
              environment: 'local',
              onError: (error) => {
                throw error
              },
            })
            await measure(`${label}/${days}d/cold`, () =>
              createOverviewService(repository, { environment: 'local' }).dashboard('admin', range),
            )
            await service.dashboard('admin', range)
            await measure(`${label}/${days}d/hot`, () => service.dashboard('admin', range))
            await measure(`${label}/${days}d/refresh`, () =>
              service.dashboard('admin', range, true),
            )
            if (label === 'high' && days === 90) {
              for (const [kind, probe] of Object.entries(probes)) {
                await measure(`business/${kind}/idle`, probe)
                const times: number[] = []
                for (let round = 0; round < 10; round++) {
                  const start = performance.now()
                  const work = probe().then(() => {
                    times.push(performance.now() - start)
                  })
                  await Promise.all([
                    work,
                    ...Array.from({ length: 8 }, () => service.dashboard('admin', range, true)),
                  ])
                }
                results.push({
                  name: `business/${kind}/with-8-refresh`,
                  rounds: 10,
                  p95ms: percentile(times),
                })
              }
            }
            await measure(
              `${label}/${days}d/concurrent-8-refresh`,
              () =>
                Promise.all(
                  Array.from({ length: 8 }, () => service.dashboard('admin', range, true)),
                ),
              5,
            )
          }
        }
        if (indexed) await sql`drop index benchmark_learning_range_idx`
      }
      await sql`drop table learning_events`
    }
    mkdirSync('.tmp/overview', { recursive: true })
    writeFileSync(
      '.tmp/overview/benchmark-results.log',
      JSON.stringify(
        {
          hardware: {
            cpu: cpus()[0]?.model,
            cores: cpus().length,
            platform: platform(),
            release: release(),
          },
          connections: 1,
          fixture:
            'Synthetic event distribution over 365 days, 5000 historical subjects, 5000 synthetic sessions, existing small content fixture; application cache cold, PostgreSQL buffers warm.',
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    await sql.end()
  }
}
