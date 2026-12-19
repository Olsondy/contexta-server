import { z } from 'zod'

const workerEnvSchema = z.object({
  WORKER_ID: z.string().trim().min(1).default('contexta-worker'),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(1_000),
  WORKER_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(180_000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
})

export type WorkerEnvironment = z.infer<typeof workerEnvSchema>

export function getWorkerEnvironment(): WorkerEnvironment {
  return workerEnvSchema.parse(process.env)
}
