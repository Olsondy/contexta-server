import { z } from 'zod'

export const practiceHeartbeatIntervalSeconds = 15
export const practiceHeartbeatTimeoutSeconds = 45
/** Presence without a server-visible action (start/resume, answer, reveal, skip) stops accruing after this. */
export const practiceIdleLimitSeconds = 180
export const practiceHeartbeatSchema = z.discriminatedUnion('action', [
  z.strictObject({ sessionId: z.uuid(), action: z.literal('start') }),
  z.strictObject({
    sessionId: z.uuid(),
    action: z.enum(['heartbeat', 'pause']),
    clockId: z.uuid(),
    sequence: z.number().int().positive().max(2_147_483_647),
  }),
])
export const practiceClockSchema = z.strictObject({
  clockId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  status: z.enum(['active', 'paused']),
  serverTime: z.iso.datetime(),
  heartbeatIntervalSeconds: z.literal(practiceHeartbeatIntervalSeconds),
  timeoutSeconds: z.literal(practiceHeartbeatTimeoutSeconds),
})
