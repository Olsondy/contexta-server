import { randomUUID } from 'node:crypto'
import { and, eq, inArray, max, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  learnerClientSessions,
  learningEvents,
  learningIdempotencyRecords,
  learningTrainingSessions,
} from '@/db/schema'
import { learningPracticeClocks, learningPracticeIntervals } from '@/db/schema/learning-goal-plans'
import { addCalendarDays, businessDate, businessDayBounds } from '@/lib/business-calendar'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { LearningFactsError, requestHash } from '@/modules/learning-facts/domain'
import { lockRewardAccount } from './buddy-form-repository'
import { readGoalPlan, recordGoalAchievement, requireGoalAccount } from './goal-plan-repository'
import {
  practiceClockSchema,
  practiceHeartbeatIntervalSeconds,
  practiceHeartbeatSchema,
  practiceHeartbeatTimeoutSeconds,
  practiceIdleLimitSeconds,
} from './practice-clock-definition'

const sevenDays = 7 * 86400_000
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) throw new LearningFactsError('请求内容无效', 'INVALID_INPUT')
  return result.data
}

export function createPracticeClockService(input: {
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  now?: () => Date
}) {
  const now = input.now ?? (() => new Date())
  return {
    async reportPracticeHeartbeat(
      rawAccountId: unknown,
      rawClientSessionId: unknown,
      rawBody: unknown,
      rawKey: unknown,
    ) {
      // Capture once before authentication/lock waits; contention must not manufacture practice time.
      const receivedAt = now()
      const accountId = parse(z.uuid(), rawAccountId)
      const clientSessionId = parse(z.uuid(), rawClientSessionId)
      const body = parse(practiceHeartbeatSchema, rawBody)
      const key = parse(z.string().trim().min(8).max(160), rawKey)
      await input.learnerIdentity.requireCapability(accountId, 'ordinaryAccess')
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, accountId)
        await requireGoalAccount(tx, accountId)
        const [client] = await tx
          .select()
          .from(learnerClientSessions)
          .where(
            and(
              eq(learnerClientSessions.id, clientSessionId),
              eq(learnerClientSessions.accountId, accountId),
            ),
          )
          .for('share')
        if (!client || client.revokedAt)
          throw new LearningFactsError('账户会话不可用', 'ACCOUNT_UNAVAILABLE')
        const [scope] = await tx
          .select()
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.id, body.sessionId),
              eq(learningTrainingSessions.accountId, accountId),
            ),
          )
        if (!scope) throw new LearningFactsError('练习不存在', 'SESSION_NOT_FOUND')
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtextextended(${`wordbook-release:${scope.environment}:${scope.wordbookId}`},0))`,
        )
        const [session] = await tx
          .select()
          .from(learningTrainingSessions)
          .where(eq(learningTrainingSessions.id, scope.id))
          .for('share')
        if (!session) throw new LearningFactsError('练习不存在', 'SESSION_NOT_FOUND')
        const [revoked] = await tx.execute<{ revoked: boolean }>(
          sql`select exists(select 1 from release_revocations where release_id=${session.releaseId}) as revoked`,
        )
        if (session.status === 'revoked' || revoked?.revoked)
          throw new LearningFactsError('内容已吊销', 'RELEASE_REVOKED')
        if (session.status === 'superseded')
          throw new LearningFactsError('练习已失效', 'SESSION_TERMINAL')
        const recordWhere = and(
          eq(learningIdempotencyRecords.accountId, accountId),
          eq(learningIdempotencyRecords.command, 'reportPracticeHeartbeat'),
          eq(learningIdempotencyRecords.idempotencyKey, key),
        )
        const [record] = await tx.select().from(learningIdempotencyRecords).where(recordWhere)
        const hash = requestHash({ clientSessionId, ...body })
        if (record && record.expiresAt > receivedAt) {
          if (record.requestHash !== hash)
            throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
          // Return the original acknowledgement; replay never advances a sequence or renews a lease.
          return {
            clock: practiceClockSchema.parse(record.response),
            goalPlan: await readGoalPlan(tx, accountId, receivedAt),
            replayed: true,
            achievedByRequest: false,
          }
        }
        if (record) await tx.delete(learningIdempotencyRecords).where(recordWhere)
        const clockWhere = and(
          eq(learningPracticeClocks.accountId, accountId),
          eq(learningPracticeClocks.clientSessionId, clientSessionId),
          eq(learningPracticeClocks.sessionId, session.id),
        )
        const [previous] = await tx.select().from(learningPracticeClocks).where(clockWhere)
        let clockId: string
        let sequence: number
        let active: boolean
        let startedAt: Date
        const highWater = new Date(
          Math.max(
            +receivedAt,
            +(previous?.lastReceivedAt ?? session.createdAt),
            +session.createdAt,
          ),
        )
        let achievedByRequest = false
        if (body.action === 'start') {
          if (session.completedAt || session.status === 'completed')
            throw new LearningFactsError('练习已经结束', 'SESSION_TERMINAL')
          clockId = randomUUID()
          sequence = 0
          active = true
          startedAt = highWater
        } else {
          if (
            !previous ||
            previous.clockId !== body.clockId ||
            previous.sequence + 1 !== body.sequence ||
            !previous.active
          ) {
            throw new LearningFactsError('计时状态已更新', 'PRACTICE_CLOCK_CONFLICT')
          }
          clockId = previous.clockId
          sequence = body.sequence
          startedAt = previous.startedAt
          active =
            body.action === 'heartbeat' && !session.completedAt && session.status !== 'completed'
          const start = previous.lastReceivedAt
          let end = new Date(Math.min(+receivedAt, +(session.completedAt ?? receivedAt)))
          // Foreground presence alone is not practice: stop accruing once the learner has been idle
          // past the limit. Only start/resume and answer/reveal/skip events are server-visible actions.
          const idleLimitMs = practiceIdleLimitSeconds * 1000
          if (+end - +startedAt > idleLimitMs) {
            const [latest] = await tx
              .select({ at: max(learningEvents.occurredAt) })
              .from(learningEvents)
              .where(
                and(
                  eq(learningEvents.sessionId, session.id),
                  inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
                ),
              )
            const activityAt = Math.max(+startedAt, +(latest?.at ?? 0))
            end = new Date(Math.min(+end, activityAt + idleLimitMs))
          }
          // An expired stream only re-anchors; there is no offline backfill or timer-based accrual.
          if (
            +receivedAt > +start &&
            +receivedAt - +start <= practiceHeartbeatTimeoutSeconds * 1000 &&
            end > start
          ) {
            await tx
              .insert(learningPracticeIntervals)
              .values({ accountId, sessionId: session.id, startedAt: start, endedAt: end })
            for (
              let date = businessDate(start);
              businessDayBounds(date).start < end;
              date = addCalendarDays(date, 1)
            ) {
              const created = await recordGoalAchievement(
                tx,
                accountId,
                receivedAt,
                'practice',
                date,
              )
              if (date === businessDate(receivedAt) && created) achievedByRequest = true
            }
          }
        }
        const values = {
          accountId,
          clientSessionId,
          sessionId: session.id,
          clockId,
          sequence,
          lastReceivedAt: highWater,
          startedAt,
          active,
        }
        await tx
          .insert(learningPracticeClocks)
          .values(values)
          .onConflictDoUpdate({
            target: [
              learningPracticeClocks.accountId,
              learningPracticeClocks.clientSessionId,
              learningPracticeClocks.sessionId,
            ],
            set: values,
          })
        const clock = practiceClockSchema.parse({
          clockId,
          sequence,
          status: active ? 'active' : 'paused',
          serverTime: receivedAt.toISOString(),
          heartbeatIntervalSeconds: practiceHeartbeatIntervalSeconds,
          timeoutSeconds: practiceHeartbeatTimeoutSeconds,
        })
        await tx.insert(learningIdempotencyRecords).values({
          accountId,
          command: 'reportPracticeHeartbeat',
          idempotencyKey: key,
          requestHash: hash,
          response: clock,
          createdAt: receivedAt,
          expiresAt: new Date(+receivedAt + sevenDays),
        })
        return {
          clock,
          goalPlan: await readGoalPlan(tx, accountId, receivedAt),
          replayed: false,
          achievedByRequest,
        }
      })
    },
  }
}
