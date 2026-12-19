import { describe, expect, it, vi } from 'vitest'
import { OverviewCache } from '@/modules/operational-overview/cache'
import { overviewRange } from '@/modules/operational-overview/range'
import { createOverviewService } from '@/modules/operational-overview/service'

function fixture() {
  return {
    stock: vi.fn(async (_environment: string, learn: boolean) => ({
      words: 1,
      drafts: 2,
      review: 2,
      published: 1,
      ...(learn ? { accounts: 3 } : {}),
    })),
    totals: vi.fn(async (model: boolean) => ({
      tasks: 9,
      ...(model ? { modelVersions: 7, audioTasks: 2 } : {}),
    })),
    tasks: vi.fn(async () => ({ failed: 1, pending: 2, running: 3, items: [] })),
    quality: vi.fn(async () => ({
      grades: { A: 3, B: 2, C: 1, D: 1, F: 0 },
      unrated: 1,
      low: 1,
      total: 8,
    })),
    feedback: vi.fn(async (_recentFrom: string) => ({ open: 2, recent: 3 })),
    publishing: vi.fn(async () => ({ total: 0, items: [] })),
    learning: vi.fn(async () => ({ learners: 3, registrations: 1, points: [] })),
    books: vi.fn(async () => ({ total: 0, page: 1, items: [] })),
    acquisition: vi.fn(async (_range: unknown, _today: string) => ({
      items: [],
      challenges: { shares: 0, opens: 0, answers: 0, correct: 0, newAccounts: 0 },
    })),
    models: vi.fn(async () => ({
      versions: 0,
      calls: 0,
      succeeded: 0,
      failed: 0,
      running: 0,
      cancelled: 0,
      unknown: 0,
      inputTokens: 0,
      outputTokens: 0,
      missingTokens: 0,
      missingCost: 0,
      costs: [],
      points: [],
      purposes: [],
      audio: { submitted: 0, failed: 0 },
    })),
    audioCurrent: vi.fn(async () => ({ pending: 0, running: 0 })),
  }
}
const range = overviewRange(
  { from: '2026-03-01', to: '2026-03-07' },
  new Date('2026-03-08T00:00Z'),
  'UTC',
)

describe('operational overview service', () => {
  it('checks permissions before reading or sharing cached learning/model data', async () => {
    const repository = fixture(),
      service = createOverviewService(repository, { environment: 'local' })
    await service.dashboard('admin', range, false, { query: '', sort: 'people', page: 1 })
    const editor = await service.dashboard('editor', range)
    expect(editor).not.toHaveProperty('learning')
    expect(editor).not.toHaveProperty('usage')
    expect(editor.stock.status === 'ready' && editor.stock.data).not.toHaveProperty('accounts')
    expect(editor.totals.status === 'ready' && editor.totals.data).not.toHaveProperty(
      'modelVersions',
    )
    expect(repository.learning).toHaveBeenCalledTimes(1)
    expect(repository.books).toHaveBeenCalledTimes(1)
    await expect(service.models('editor', range)).rejects.toThrow('无权')
    expect(repository.models).not.toHaveBeenCalled()
    expect((await service.dashboard('publisher', range)).access).toEqual({
      learn: false,
      model: true,
    })
  })
  it('keeps urgent state fresh, preserves computed timestamps, and refreshes cached blocks explicitly', async () => {
    let time = 0
    const repository = fixture(),
      service = createOverviewService(repository, {
        environment: 'local',
        cache: new OverviewCache(128, () => time),
        now: () => new Date(time),
      })
    const first = await service.dashboard('admin', range)
    time = 1_000
    const next = await service.dashboard('admin', range)
    expect(next.stock).toEqual(first.stock)
    expect(repository.tasks).toHaveBeenCalledTimes(2)
    expect(repository.stock).toHaveBeenCalledTimes(1)
    time = 61_000
    await service.dashboard('admin', range)
    expect(repository.stock).toHaveBeenCalledTimes(2)
    expect(repository.learning).toHaveBeenCalledTimes(1)
    await service.dashboard('admin', range, true)
    expect(repository.learning).toHaveBeenCalledTimes(2)
    expect(repository.models).not.toHaveBeenCalled()
  })
  it('isolates a failed block and retries it without caching zero or an error', async () => {
    const repository = fixture()
    repository.learning.mockRejectedValueOnce(new Error('unavailable'))
    const service = createOverviewService(repository, { environment: 'local' })
    const first = await service.dashboard('admin', range)
    expect(first.learning).toEqual({ status: 'error' })
    expect(first.tasks.status).toBe('ready')
    expect((await service.dashboard('admin', range)).learning?.status).toBe('ready')
  })
  it('separates environments and dates even with a shared cache', async () => {
    const cache = new OverviewCache(),
      repository = fixture()
    const local = createOverviewService(repository, { environment: 'local', cache })
    const other = createOverviewService(repository, { environment: 'test', cache })
    await local.dashboard('admin', range)
    await other.dashboard('admin', range)
    await local.dashboard('admin', { ...range, timeZone: 'America/New_York' })
    expect(repository.learning).toHaveBeenCalledTimes(3)
  })
})
describe('bounded overview cache', () => {
  it('merges concurrent refreshes and evicts the least recently used completed result', async () => {
    const cache = new OverviewCache(2)
    let resolve: ((value: number) => void) | undefined
    const load = vi.fn(
      () =>
        new Promise<number>((done) => {
          resolve = done
        }),
    )
    const first = cache.read('a', 1000, load),
      second = cache.read('a', 1000, load, true)
    await Promise.resolve()
    resolve?.(1)
    expect(await Promise.all([first, second])).toEqual([1, 1])
    expect(load).toHaveBeenCalledTimes(1)
    const next = vi.fn(async () => 2)
    await cache.read('b', 1000, next)
    await cache.read('a', 1000, next)
    await cache.read('c', 1000, next)
    await cache.read('b', 1000, next)
    expect(next).toHaveBeenCalledTimes(3)
  })
})
describe('overview date validation', () => {
  const now = new Date('2026-03-10T12:00Z')
  it('allows ninety calendar dates, rejects future/reversed ranges and invalid dates', () => {
    expect(overviewRange({ from: '2025-12-11', to: '2026-03-10' }, now, 'UTC').from).toBe(
      '2025-12-11',
    )
    for (const input of [
      { from: '2025-12-10', to: '2026-03-10' },
      { from: '2026-03-11' },
      { from: '2026-02-30' },
      { from: '2026-03-09', to: '2026-03-08' },
    ])
      expect(() => overviewRange(input, now, 'UTC')).toThrow()
  })
  it('counts feedback from the last seven business days and isolates the quality block', async () => {
    const repository = fixture()
    repository.quality.mockRejectedValueOnce(new Error('quality failed'))
    const service = createOverviewService(repository, {
      environment: 'local',
      now: () => new Date('2026-11-14T02:00:00Z'),
    })
    const result = await service.dashboard('editor', range)
    expect(repository.feedback).toHaveBeenCalledWith('2026-11-08')
    expect(result.quality).toEqual({ status: 'error' })
    expect(result.feedback).toMatchObject({ status: 'ready', data: { open: 2, recent: 3 } })
    expect(result.tasks.status).toBe('ready')
  })

  it('reads acquisition sources only when opened and allowed to see learners', async () => {
    const repository = fixture(),
      service = createOverviewService(repository, {
        environment: 'local',
        now: () => new Date('2026-03-08T12:00Z'),
      })
    const closed = await service.dashboard('admin', range)
    expect(closed.acquisition).toBeNull()
    const open = await service.dashboard('admin', range, false, undefined, true)
    expect(open.acquisition).toMatchObject({ status: 'ready', data: { items: [] } })
    expect(repository.acquisition).toHaveBeenCalledTimes(1)
    expect(repository.acquisition.mock.calls[0]?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
    const editor = await service.dashboard('editor', range, false, undefined, true)
    expect(editor).not.toHaveProperty('acquisition')
    expect(repository.acquisition).toHaveBeenCalledTimes(1)
  })
})
