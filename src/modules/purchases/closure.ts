import 'server-only'
import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  learnerAccounts,
  learnerClosureRequests,
  purchaseOrders,
  purchaseReconciliations,
} from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import { lockEntitlementAccount } from '@/modules/wordbook-entitlements/service'

/** Erase provider identity without rewriting commercial snapshots or financial events. */
export function createPurchaseClosureParticipant(
  now: () => Date = () => new Date(),
): ClosureParticipant {
  return {
    key: 'virtual-payment-purchases',
    async finalize({ accountId, closureRequestId }) {
      await db.transaction(async (tx) => {
        const [account] = await tx
          .select()
          .from(learnerAccounts)
          .where(eq(learnerAccounts.id, accountId))
          .for('update')
        if (!account) throw new Error('Closure account not found')
        await lockEntitlementAccount(tx, accountId)
        const [closure] = await tx
          .select()
          .from(learnerClosureRequests)
          .where(
            and(
              eq(learnerClosureRequests.id, closureRequestId),
              eq(learnerClosureRequests.accountId, accountId),
              inArray(learnerClosureRequests.status, ['finalizing', 'completed']),
            ),
          )
        if (!closure)
          throw new Error('Purchase identity erasure requires irreversible finalization')
        const erased = await tx
          .update(purchaseOrders)
          .set({ subjectDigest: null, protectedOpenid: null })
          .where(
            and(
              eq(purchaseOrders.accountId, accountId),
              or(
                isNotNull(purchaseOrders.subjectDigest),
                isNotNull(purchaseOrders.protectedOpenid),
              ),
            ),
          )
          .returning({ id: purchaseOrders.id })
        const orders = await tx
          .select({ id: purchaseOrders.id })
          .from(purchaseOrders)
          .where(eq(purchaseOrders.accountId, accountId))
        if (orders.length)
          await tx
            .update(purchaseReconciliations)
            .set({
              completedAt: now(),
              lockedAt: null,
              lockedBy: null,
              lastFailureCode: 'ACCOUNT_CLOSED',
            })
            .where(
              and(
                inArray(
                  purchaseReconciliations.orderId,
                  orders.map((order) => order.id),
                ),
                isNull(purchaseReconciliations.completedAt),
              ),
            )
        if (erased.length)
          await appendAuditLog(
            { adminUserId: null },
            {
              action: 'purchase.identityErased',
              targetType: 'learnerAccount',
              targetId: accountId,
              metadata: { source: 'account_closure', erased: true },
            },
            tx,
          )
      })
    },
  }
}
