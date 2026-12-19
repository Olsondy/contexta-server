import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'

type MaintenanceService = Pick<
  LearnerIdentityService,
  'finalizeDueClosures' | 'pruneExpiredLearnerIdentityRecords'
>

type MaintenanceEvent = {
  task: string
  runId: string
  environment: string
  event: 'started' | 'finished' | 'failed'
  at: string
  durationMs?: number
  completed?: number
  deferred?: number
  deleted?: number
  outcome?: 'succeeded' | 'deferred'
  failureCode?: 'MAINTENANCE_FAILED'
}

const argsSchema = z.union([
  z.tuple([z.literal('finalize-closures')]),
  z.tuple([z.literal('prune-records')]),
])

async function createMaintenanceService(): Promise<MaintenanceService> {
  const { initializeBusinessCalendarRuntime } = await import('@/modules/business-calendar/runtime')
  await initializeBusinessCalendarRuntime()
  const { createProductionLearnerIdentityService } = await import(
    '@/modules/learner-identity/production'
  )
  return createProductionLearnerIdentityService()
}

/** One bounded invocation; the domain service owns deadlines, retention and retries. */
export async function runLearnerIdentityMaintenance(
  args: readonly string[],
  dependencies: {
    createService?: () => MaintenanceService | Promise<MaintenanceService>
    report?: (event: MaintenanceEvent) => void
  } = {},
): Promise<0 | 1> {
  const report =
    dependencies.report ?? ((event) => process.stdout.write(`${JSON.stringify(event)}\n`))
  const parsed = argsSchema.safeParse(args)
  const startedAt = Date.now()
  const context = {
    task: parsed.success ? parsed.data[0] : 'invalid-command',
    runId: randomUUID(),
    environment: process.env.APP_ENV ?? 'local',
  }
  report({ ...context, event: 'started', at: new Date(startedAt).toISOString() })
  try {
    if (!parsed.success) throw new Error('Invalid maintenance command')
    const service = await (dependencies.createService ?? createMaintenanceService)()
    const result =
      parsed.data[0] === 'finalize-closures'
        ? await service.finalizeDueClosures()
        : { deleted: await service.pruneExpiredLearnerIdentityRecords() }
    const deferred = 'deferred' in result && result.deferred > 0
    report({
      ...context,
      event: 'finished',
      at: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      ...result,
      outcome: deferred ? 'deferred' : 'succeeded',
    })
    return deferred ? 1 : 0
  } catch {
    // Provider/database errors can contain credentials, subjects or SQL parameters.
    report({
      ...context,
      event: 'failed',
      at: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      failureCode: 'MAINTENANCE_FAILED',
    })
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let closeDatabase = async () => {}
  runLearnerIdentityMaintenance(process.argv.slice(2), {
    async createService() {
      const { sql } = await import('@/db/client')
      closeDatabase = () => sql.end({ timeout: 5 })
      return createMaintenanceService()
    },
  })
    .then((exitCode) => {
      process.exitCode = exitCode
    })
    .finally(() => closeDatabase())
    .catch(() => {
      process.stderr.write('Learner identity maintenance shutdown failed\n')
      process.exitCode = 1
    })
}
