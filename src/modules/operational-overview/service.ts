import { addCalendarDays, businessDate, getSystemTimeZone } from '@/lib/business-calendar'
import { type AdminRole, hasAdminPermission, isAdminRole } from '@/modules/auth/roles'
import { QUALITY_RULESET_VERSION } from '@/modules/content/quality/contracts'
import { OverviewCache } from './cache'
import type { BookUsageFilter, DateRange, OverviewBlock, PublishingSummary } from './contracts'
import type { createOverviewRepository } from './repository'

type Repository = ReturnType<typeof createOverviewRepository> & {
  publishing(environment: string): Promise<PublishingSummary>
}
export function createOverviewService(
  repository: Repository,
  options: {
    environment: string
    cache?: OverviewCache
    now?: () => Date
    onError?: (error: unknown, block: string) => void
  },
) {
  const cache = options.cache ?? new OverviewCache()
  const now = options.now ?? (() => new Date())
  function permissions(role: AdminRole) {
    if (!isAdminRole(role) || !hasAdminPermission(role, { content: ['read'] }))
      throw new Error('无权查看运营概览')
    return {
      learn: hasAdminPermission(role, { learner: ['read'] }),
      model: hasAdminPermission(role, { generationConfig: ['read'] }),
    }
  }
  async function block<T>(
    name: string,
    scope: string,
    ttl: number,
    load: () => Promise<T>,
    refresh: boolean,
    filter: unknown = null,
  ): Promise<OverviewBlock<T>> {
    try {
      const read = async () => ({
        status: 'ready' as const,
        data: await load(),
        asOf: now().toISOString(),
      })
      return ttl === 0
        ? await read()
        : await cache.read(
            JSON.stringify([
              'overview.v1',
              options.environment,
              scope,
              getSystemTimeZone(),
              name,
              filter,
            ]),
            ttl,
            read,
            refresh,
          )
    } catch (error) {
      options.onError?.(error, name)
      return { status: 'error' }
    }
  }
  return {
    async dashboard(
      role: AdminRole,
      range: DateRange,
      refresh = false,
      books?: BookUsageFilter,
      sources = false,
    ) {
      const access = permissions(role)
      const scope = `${access.learn}:${access.model}`
      const filter = [range.timeZone, range.from, range.to]
      const [stock, totals, tasks, quality, feedback, publishing, learning, usage, acquisition] =
        await Promise.all([
          block(
            'stock',
            scope,
            60_000,
            () => repository.stock(options.environment, access.learn),
            refresh,
          ),
          block('totals', scope, 300_000, () => repository.totals(access.model), refresh),
          block('tasks', scope, 0, () => repository.tasks(), refresh),
          block(
            'quality',
            scope,
            60_000,
            () => repository.quality(QUALITY_RULESET_VERSION),
            refresh,
          ),
          block(
            'feedback',
            scope,
            0,
            // The open-feedback card counts reports from the last 7 business days, today included.
            () => repository.feedback(addCalendarDays(businessDate(now()), -6)),
            refresh,
          ),
          block(
            'publishing',
            scope,
            60_000,
            () => repository.publishing(options.environment),
            refresh,
          ),
          access.learn
            ? block(
                'learning',
                scope,
                300_000,
                () => repository.learning(options.environment, range),
                refresh,
                filter,
              )
            : null,
          access.learn && books
            ? block(
                'books',
                scope,
                300_000,
                () => repository.books(options.environment, range, books),
                refresh,
                [...filter, books],
              )
            : null,
          access.learn && sources
            ? block(
                'acquisition',
                scope,
                300_000,
                () => repository.acquisition(range, businessDate(now())),
                refresh,
                [...filter, businessDate(now())],
              )
            : null,
        ])
      return {
        stock,
        totals,
        tasks,
        quality,
        feedback,
        publishing,
        ...(access.learn ? { learning, usage, acquisition } : {}),
        access,
      }
    },
    async models(role: AdminRole, range: DateRange, refresh = false) {
      if (!permissions(role).model) throw new Error('无权查看模型统计')
      const [period, audio, totals] = await Promise.all([
        block('models', 'model', 300_000, () => repository.models(range), refresh, [
          range.timeZone,
          range.from,
          range.to,
        ]),
        block('audio', 'model', 0, () => repository.audioCurrent(), refresh),
        block('totals', 'false:true', 300_000, () => repository.totals(true), refresh),
      ])
      return { period, audio, totals }
    },
  }
}
export type DashboardResult = Awaited<
  ReturnType<ReturnType<typeof createOverviewService>['dashboard']>
>
export type ModelOverviewResult = Awaited<
  ReturnType<ReturnType<typeof createOverviewService>['models']>
>
