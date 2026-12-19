import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  learnerAccounts,
  learnerClosureParticipantStates,
  learnerClosureRequests,
  learnerExternalIdentities,
  learnerIdentityEvents,
} from '@/db/schema/learner-identity'
import { learningRewardBadges } from '@/db/schema/learning-rewards'
import { appendAuditLog, systemAuditActor } from '@/modules/audit/service'
import {
  lockBadgeConfiguration,
  readBadgeCatalog,
} from '@/modules/learning-rewards/badge-catalog-repository'
import { grantBadge } from '@/modules/learning-rewards/badge-grants'
import { lockRewardAccount } from '@/modules/learning-rewards/buddy-form-repository'

const optionsSchema = z.strictObject({
  apply: z.boolean().default(false),
  batchSize: z.number().int().min(1).max(500).default(100),
  cursor: z.uuid().optional(),
  accountIds: z.array(z.uuid()).min(1).max(1000).optional(),
})

/** Operations-only entry point. Account lifecycle locks precede reward locks. */
export async function backfillAccountWelcome(
  options: { apply?: boolean; batchSize?: number; cursor?: string; accountIds?: string[] } = {},
  now: () => Date = () => new Date(),
) {
  const { apply, batchSize, cursor, accountIds } = optionsSchema.parse(options)
  const requestId = `welcome-backfill-${randomUUID()}`
  const summary = {
    requestId,
    mode: apply ? 'applied' : 'preview',
    scanned: 0,
    eligible: 0,
    granted: 0,
    skipped: 0,
    failed: 0,
    batches: 0,
    nextCursor: cursor ?? (null as string | null),
  }
  let after = cursor
  for (;;) {
    const candidates = await db
      .select({ id: learnerAccounts.id })
      .from(learnerAccounts)
      .where(
        and(
          after ? gt(learnerAccounts.id, after) : undefined,
          accountIds ? inArray(learnerAccounts.id, accountIds) : undefined,
        ),
      )
      .orderBy(asc(learnerAccounts.id))
      .limit(batchSize)
    if (candidates.length === 0) break
    summary.batches += 1
    for (const candidate of candidates) {
      summary.scanned += 1
      try {
        const result = await db.transaction(async (tx) => {
          // Finalizer claims this row before clearing assets. Hold it until grant commits.
          const requests = await tx
            .select()
            .from(learnerClosureRequests)
            .where(
              and(
                eq(learnerClosureRequests.accountId, candidate.id),
                inArray(learnerClosureRequests.status, ['pending', 'finalizing']),
              ),
            )
            .for('update')
          const [account] = await tx
            .select()
            .from(learnerAccounts)
            .where(eq(learnerAccounts.id, candidate.id))
            .for('update')
          const at = now()
          if (!account || account.status === 'closed') return 'skipped'
          if (
            requests.some((request) => request.status !== 'pending' || request.scheduledFor <= at)
          )
            return 'skipped'
          if (account.status === 'closure_pending' && requests.length === 0) return 'skipped'
          if (requests.length > 0) {
            const [cleaned] = await tx
              .select({ id: learnerClosureParticipantStates.id })
              .from(learnerClosureParticipantStates)
              .where(
                and(
                  inArray(
                    learnerClosureParticipantStates.closureRequestId,
                    requests.map((r) => r.id),
                  ),
                  isNotNull(learnerClosureParticipantStates.completedAt),
                ),
              )
              .limit(1)
            if (cleaned) return 'skipped'
          }
          const [identity] = await tx
            .select({ id: learnerExternalIdentities.id })
            .from(learnerExternalIdentities)
            .where(
              and(
                eq(learnerExternalIdentities.accountId, account.id),
                isNull(learnerExternalIdentities.inactiveAt),
              ),
            )
            .limit(1)
          const [badge] = await tx
            .select({ id: learningRewardBadges.badgeId })
            .from(learningRewardBadges)
            .where(
              and(
                eq(learningRewardBadges.accountId, account.id),
                eq(learningRewardBadges.badgeId, 'accountWelcome'),
              ),
            )
            .limit(1)
          if (!identity || badge) return 'skipped'
          await lockRewardAccount(tx, account.id)
          await lockBadgeConfiguration(tx, 'read')
          if (!(await readBadgeCatalog(tx)).find((entry) => entry.id === 'accountWelcome')?.enabled)
            return 'skipped'
          if (!apply) return 'eligible'
          if (!(await grantBadge(tx, account.id, 'accountWelcome', account.createdAt)))
            return 'skipped'
          await tx.insert(learnerIdentityEvents).values({
            accountId: account.id,
            actor: 'system',
            action: 'learner.badge.welcome_backfilled',
            requestId,
            occurredAt: at,
            retainUntil: new Date(at.getTime() + 180 * 24 * 60 * 60_000),
          })
          return 'granted'
        })
        if (result === 'skipped') summary.skipped += 1
        else {
          summary.eligible += 1
          if (result === 'granted') summary.granted += 1
        }
      } catch {
        // No credentials or provider error text leaves this operations boundary.
        summary.failed += 1
      }
      after = candidate.id
      summary.nextCursor = after
    }
  }
  if (apply)
    await appendAuditLog(systemAuditActor, {
      action: 'rewards.welcome_backfill.completed',
      targetType: 'learningRewards',
      metadata: {
        requestId,
        scanned: summary.scanned,
        granted: summary.granted,
        skipped: summary.skipped,
        failed: summary.failed,
        batches: summary.batches,
      },
    })
  return summary
}
