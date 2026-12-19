import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { sql } from '@/db/client'
import { overviewRange } from '@/modules/operational-overview/range'
import { createOverviewRepository } from '@/modules/operational-overview/repository'

// The shared client is wrapped by Drizzle, which passes timestamp parameters through unchanged;
// the date-range reports must therefore run against that client, not a fresh postgres instance.
const repository = createOverviewRepository(sql)
const range = overviewRange({ from: '2026-10-01', to: '2026-10-07' })

afterAll(async () => {
  await sql.end()
})

describe('operational overview date-range queries', () => {
  it('reads model usage for the selected days', async () => {
    const result = await repository.models(range)
    expect(result.points.map((point) => point.date)).toEqual([
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
      '2026-10-05',
      '2026-10-06',
      '2026-10-07',
    ])
  })

  it('reads learner and registration trends for the selected days', async () => {
    const result = await repository.learning('test', range)
    expect(result.points).toHaveLength(7)
  })

  it('reads wordbook learning for the selected days', async () => {
    const result = await repository.books('test', range, { query: '', sort: 'people', page: 1 })
    expect(result.page).toBe(1)
  })

  it('groups new accounts by acquisition source with day 1 and day 7 retention', async () => {
    const channel = `it-${randomUUID().slice(0, 8)}`
    const from = '2026-09-01'
    const window = overviewRange({ from, to: '2026-09-03' }, new Date('2026-09-20T00:00Z'), 'UTC')
    const ids = [randomUUID(), randomUUID(), randomUUID()] as const
    const [first, second, third] = ids
    try {
      await sql`insert into learner_accounts (id, created_at, acquisition_scene, acquisition_channel)
        values (${first}, '2026-09-01T03:00:00Z', 1047, ${channel}),
          (${second}, '2026-09-01T05:00:00Z', 1047, ${channel}),
          (${third}, '2026-09-02T05:00:00Z', 1047, ${channel})`
      await sql`insert into learning_goal_word_days (account_id, word_id, date, completed_at)
        values (${first}, ${randomUUID()}, '2026-09-02', '2026-09-02T04:00:00Z'),
          (${first}, ${randomUUID()}, '2026-09-08', '2026-09-08T04:00:00Z'),
          (${second}, ${randomUUID()}, '2026-09-01', '2026-09-01T06:00:00Z')`
      const result = await repository.acquisition(window, '2026-09-08')
      expect(result.items.find((item) => item.channel === channel)).toEqual({
        scene: 1047,
        channel,
        challenge: false,
        accounts: 3,
        d1Eligible: 3,
        d1Retained: 1,
        d7Eligible: 2,
        d7Retained: 1,
      })
    } finally {
      await sql`delete from learning_goal_word_days where account_id in ${sql([...ids])}`
      await sql`delete from learner_accounts where id in ${sql([...ids])}`
    }
  })
})
