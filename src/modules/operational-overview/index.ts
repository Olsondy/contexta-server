import { getServerEnvironment } from '@/config/env'
import { sql } from '@/db/client'
import { logger } from '@/lib/logger'
import { readPublishingSummary } from './publishing'
import { createOverviewRepository } from './repository'
import { createOverviewService } from './service'

let service: ReturnType<typeof createOverviewService> | undefined
export function getOverviewService() {
  service ??= createOverviewService(
    {
      ...createOverviewRepository(sql),
      publishing: (environment) => readPublishingSummary(sql, environment),
    },
    {
      environment: getServerEnvironment().APP_ENV,
      onError: (error, block) => logger.error({ err: error, block }, 'Overview query failed'),
    },
  )
  return service
}
