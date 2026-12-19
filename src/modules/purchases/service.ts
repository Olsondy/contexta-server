import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  learnerAccounts,
  learnerClosureRequests,
  learnerExternalIdentities,
  purchaseOrderEvents,
  purchaseOrderKeys,
  purchaseOrders,
  purchaseReconciliations,
  purchaseRefunds,
  wordbookEntitlements,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { digestClientCredential } from '@/modules/learner-identity/credentials'
import { digestProviderSubject } from '@/modules/learner-identity/subject-digest'
import type { RewardBadgeId } from '@/modules/learning-rewards/badge-registry'
import {
  effectiveStoreItem,
  type PaymentEnvironment,
  type PaymentParameters,
  type ProductKind,
  type ProviderOrder,
  PurchaseError,
  type PurchaseErrorCode,
  type PurchaseStatus,
  paymentEnvironmentAllowed,
  type StoreProduct,
  upcomingStorePrice,
  type VirtualPaymentProvider,
} from '@/modules/purchases/domain'
import { protectPaymentOpenid, revealPaymentOpenid } from '@/modules/purchases/openid-protection'
import { getStoreConfiguration } from '@/modules/system-parameters/service'
import {
  type EntitlementPeriod,
  isActive,
  isPermanentlyOwned,
} from '@/modules/wordbook-entitlements/domain'
import {
  insertPurchasedEntitlement,
  lockEntitlementAccount,
} from '@/modules/wordbook-entitlements/service'

type Order = typeof purchaseOrders.$inferSelect
type Event = typeof purchaseOrderEvents.$inferSelect
const missingOrderGraceMs = 180_000
const unpaidOrderLifetimeMs = 24 * 60 * 60_000
const orderQueryIntervalMs = 5_000
const yearlyBadgeCause = 'badge:yearlyMembershipActivated'

/** Order-scoped immutable notification facts, never inferred from current badge ownership. */
async function orderBadgesGranted(handle: DbHandle, orderId: string): Promise<RewardBadgeId[]> {
  const [awarded] = await handle
    .select({ sequence: purchaseOrderEvents.sequence })
    .from(purchaseOrderEvents)
    .where(
      and(
        eq(purchaseOrderEvents.orderId, orderId),
        eq(purchaseOrderEvents.cause, yearlyBadgeCause),
      ),
    )
    .limit(1)
  return awarded ? ['yearlyMembershipActivated'] : []
}

function locallyClosed(event: Event) {
  return event.status === 'closed' && ['provider_missing', 'unpaid_expired'].includes(event.cause)
}
export type PurchaseService = ReturnType<typeof createPurchaseService>
export type PurchaseServiceOptions = {
  provider: VirtualPaymentProvider | null
  appId: string
  offerId: string
  identityKey: string
  applicationEnvironment: 'local' | 'test' | 'staging' | 'production'
  paymentEnvironment?: PaymentEnvironment
  now?: () => Date
}

function fingerprint(productId: string, wordbookId?: string) {
  return createHash('sha256')
    .update(JSON.stringify([productId, wordbookId ?? null]))
    .digest('hex')
}

async function currentEvent(handle: DbHandle, orderId: string): Promise<Event> {
  const [event] = await handle
    .select()
    .from(purchaseOrderEvents)
    .where(eq(purchaseOrderEvents.orderId, orderId))
    .orderBy(desc(purchaseOrderEvents.sequence))
    .limit(1)
  if (!event) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  return event
}

async function grantEvent(handle: DbHandle, orderId: string) {
  const [event] = await handle
    .select()
    .from(purchaseOrderEvents)
    .where(and(eq(purchaseOrderEvents.orderId, orderId), eq(purchaseOrderEvents.cause, 'delivery')))
    .limit(1)
  return event
}

async function appendEvent(
  handle: DbHandle,
  orderId: string,
  status: PurchaseStatus,
  cause: string,
  extra: { entitlementId?: string; transactionId?: string } = {},
  at = new Date(),
) {
  await handle
    .insert(purchaseOrderEvents)
    .values({ orderId, status, cause, ...extra, createdAt: at })
}

async function periods(handle: DbHandle, accountId: string): Promise<EntitlementPeriod[]> {
  const rows = await handle
    .select()
    .from(wordbookEntitlements)
    .where(eq(wordbookEntitlements.accountId, accountId))
  return rows.map((row) => ({
    scope:
      row.scopeType === 'allPaid'
        ? { type: 'allPaid' }
        : { type: 'wordbook', wordbookId: row.wordbookId ?? '' },
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  }))
}

export function createPurchaseService(options: PurchaseServiceOptions) {
  const now = options.now ?? (() => new Date())
  const provider = options.provider
  const paymentEnvironment = options.paymentEnvironment ?? 'sandbox'
  const paymentEnv = paymentEnvironment === 'production' ? 0 : 1
  const ready = Boolean(
    provider &&
      options.appId &&
      options.offerId &&
      options.identityKey &&
      paymentEnvironmentAllowed(options.applicationEnvironment, paymentEnvironment),
  )

  async function lockAccount(handle: DbHandle, accountId: string) {
    const [account] = await handle
      .select()
      .from(learnerAccounts)
      .where(eq(learnerAccounts.id, accountId))
      .for('update')
    if (!account) throw new PurchaseError('ACCOUNT_UNAVAILABLE')
    await lockEntitlementAccount(handle, accountId)
    return account
  }

  async function orderByNumber(handle: DbHandle, outTradeNo: string) {
    const [order] = await handle
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.outTradeNo, outTradeNo),
          eq(purchaseOrders.applicationEnvironment, options.applicationEnvironment),
        ),
      )
    if (
      order?.environment !== paymentEnvironment ||
      order.appId !== options.appId ||
      order.offerId !== options.offerId
    )
      throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
    return order
  }

  async function irreversibleClosure(handle: DbHandle, accountId: string) {
    const [closure] = await handle
      .select({ id: learnerClosureRequests.id })
      .from(learnerClosureRequests)
      .where(
        and(
          eq(learnerClosureRequests.accountId, accountId),
          inArray(learnerClosureRequests.status, ['pending', 'finalizing', 'completed']),
          or(
            inArray(learnerClosureRequests.status, ['finalizing', 'completed']),
            gt(learnerClosureRequests.attempts, 0),
          ),
        ),
      )
      .limit(1)
    return Boolean(closure)
  }

  async function assertSubject(handle: DbHandle, order: Order, openid: string, closed: boolean) {
    // Verified provider callbacks still record financial facts after identity erasure.
    // Never restore the provider identity on the anonymous tombstone.
    if (
      order.subjectDigest === null &&
      order.protectedOpenid === null &&
      (closed || (await irreversibleClosure(handle, order.accountId)))
    )
      return
    const digest = digestProviderSubject(
      { provider: 'wechat', providerAppId: options.appId, providerSubject: openid },
      options.identityKey,
    )
    if (digest !== order.subjectDigest) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  }

  async function pendingOrders(
    handle: DbHandle,
    accountId: string,
    wordbookId: string | undefined,
    kind: ProductKind,
    blockingOnly = false,
  ) {
    const orders = await handle
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.accountId, accountId),
          eq(purchaseOrders.applicationEnvironment, options.applicationEnvironment),
          eq(purchaseOrders.environment, paymentEnvironment),
          kind === 'wordbook'
            ? and(
                eq(purchaseOrders.kind, 'wordbook'),
                eq(purchaseOrders.wordbookId, wordbookId ?? '00000000-0000-0000-0000-000000000000'),
              )
            : inArray(purchaseOrders.kind, ['quarterly', 'yearly']),
        ),
      )
      .orderBy(asc(purchaseOrders.createdAt))
    const result: Order[] = []
    for (const order of orders) {
      const event = await currentEvent(handle, order.id)
      if (
        blockingOnly
          ? event.status !== 'paid'
          : !['created', 'paid'].includes(event.status) && !locallyClosed(event)
      )
        continue
      result.push(order)
    }
    return result
  }

  async function catalog(
    handle: DbHandle,
    accountId: string,
    wordbookId?: string,
    includePending = true,
  ): Promise<StoreProduct[]> {
    const config = await getStoreConfiguration(handle)
    const accountPeriods = await periods(handle, accountId)
    const at = now()
    const activeMembership = accountPeriods.some(
      (period) => period.scope.type === 'allPaid' && isActive(period, at),
    )
    const items: StoreProduct[] = (['quarterly', 'yearly'] as const).map((kind) => {
      const offer = config.memberships[kind]
      const item = effectiveStoreItem(offer, at)
      return {
        productId: item.productId,
        kind,
        priceFen: item.priceFen,
        ...upcomingStorePrice(offer, at),
        durationDays: kind === 'quarterly' ? 90 : 365,
        purchasable: true,
        reason: offer.listed ? null : 'unavailable',
      }
    })
    if (wordbookId) {
      const [book] = await handle.select().from(wordbooks).where(eq(wordbooks.id, wordbookId))
      if (book) {
        const tier = config.tiers.find(
          (entry) => entry.id === config.wordbookTiers[wordbookId] && entry.active,
        )
        const item = tier ? effectiveStoreItem(tier, at) : null
        const [release] = await handle
          .select({ id: wordbookReleases.id })
          .from(wordbookReleases)
          .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
          .where(
            and(
              eq(wordbookReleases.wordbookId, book.id),
              eq(wordbookReleases.environment, options.applicationEnvironment),
              eq(wordbookReleases.status, 'active'),
            ),
          )
          .limit(1)
        const owned = isPermanentlyOwned(accountPeriods, { type: 'wordbook', wordbookId }, at)
        const reason = owned
          ? 'owned'
          : activeMembership
            ? 'membership_active'
            : book.accessTier !== 'paid' || book.archivedAt !== null || !release || !tier?.listed
              ? 'unavailable'
              : null
        if (tier && item)
          items.push({
            productId: item.productId,
            kind: 'wordbook',
            durationDays: null,
            priceFen: item.priceFen,
            ...(tier ? upcomingStorePrice(tier, at) : {}),
            purchasable: reason === null,
            reason,
          })
      }
    }
    for (const item of items) {
      if (!ready) item.reason ??= 'unavailable'
      if (
        includePending &&
        (await pendingOrders(handle, accountId, wordbookId, item.kind, true)).length
      )
        item.reason = 'pending_order'
      item.purchasable = item.reason === null
    }
    return items
  }

  async function deliver(
    handle: DbTransaction,
    order: Order,
    cause: 'push' | 'query',
    transactionId?: string,
  ) {
    const current = await currentEvent(handle, order.id)
    if ((current.status === 'closed' && !locallyClosed(current)) || current.status === 'failed')
      return
    const existing = await grantEvent(handle, order.id)
    if (!existing) {
      if (current.status !== 'paid')
        await appendEvent(handle, order.id, 'paid', cause, { transactionId }, now())
      const account = await lockAccount(handle, order.accountId)
      const closed =
        account.status === 'closed' || (await irreversibleClosure(handle, order.accountId))
      const entitlement = await insertPurchasedEntitlement(handle, {
        accountId: order.accountId,
        scope:
          order.kind === 'wordbook'
            ? { type: 'wordbook', wordbookId: order.wordbookId ?? '' }
            : { type: 'allPaid' },
        durationDays: order.durationDays,
        now: now(),
        grantBadges: !closed,
      })
      if (closed)
        await handle
          .update(wordbookEntitlements)
          .set({ revokedAt: now(), revokeReason: 'accountClosed' })
          .where(eq(wordbookEntitlements.id, entitlement.id))
      await appendEvent(
        handle,
        order.id,
        'granted',
        'delivery',
        { entitlementId: entitlement.id, transactionId },
        now(),
      )
      if (entitlement.badgesGranted.includes('yearlyMembershipActivated'))
        await appendEvent(handle, order.id, 'granted', yearlyBadgeCause, {}, now())
      await appendAuditLog(
        { adminUserId: null },
        {
          action: 'wordbookEntitlement.purchase',
          targetType: 'learnerAccount',
          targetId: order.accountId,
          metadata: {
            source: 'purchase',
            orderId: order.id,
            outTradeNo: order.outTradeNo,
            entitlementId: entitlement.id,
          },
        },
        handle,
      )
    }
    if (cause === 'push') {
      await handle
        .update(purchaseReconciliations)
        .set({ completedAt: now(), lockedAt: null, lockedBy: null })
        .where(eq(purchaseReconciliations.orderId, order.id))
    } else if (!existing) {
      await handle
        .update(purchaseReconciliations)
        .set({ completedAt: null, availableAt: now(), attempts: 0, lastFailureCode: null })
        .where(eq(purchaseReconciliations.orderId, order.id))
    }
  }

  function validateQuery(order: Order, result: ProviderOrder) {
    if (
      result.order_id !== order.outTradeNo ||
      result.env_type !== (paymentEnv === 1 ? 2 : 1) ||
      result.order_fee !== order.priceFen ||
      ![0, 7].includes(result.order_type) ||
      ([2, 3, 4].includes(result.status) && result.paid_fee !== order.priceFen)
    )
      throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
  }

  async function queryOrder(handle: DbHandle, order: Order, callbackOpenid?: string) {
    if (!provider) throw new PurchaseError('PRODUCT_UNAVAILABLE')
    const openid = order.protectedOpenid
      ? revealPaymentOpenid(order.protectedOpenid, order.id, options.identityKey)
      : callbackOpenid
    if (!openid) throw new PurchaseError('ACCOUNT_UNAVAILABLE')
    await handle
      .update(purchaseReconciliations)
      .set({ lastQueriedAt: now() })
      .where(eq(purchaseReconciliations.orderId, order.id))
    const result = await provider.query(openid, order.outTradeNo)
    if (result === null) return null
    validateQuery(order, result)
    return result
  }

  async function paymentAttemptAge(handle: DbHandle, order: Order) {
    const [attempt] = await handle
      .select({ at: purchaseOrderEvents.createdAt })
      .from(purchaseOrderEvents)
      .where(
        and(
          eq(purchaseOrderEvents.orderId, order.id),
          inArray(purchaseOrderEvents.cause, ['created', 'payment_attempt']),
        ),
      )
      .orderBy(desc(purchaseOrderEvents.sequence))
      .limit(1)
    return now().getTime() - (attempt?.at ?? order.createdAt).getTime()
  }

  async function closeOrder(handle: DbHandle, order: Order, cause: string) {
    const current = await currentEvent(handle, order.id)
    if (current.status === 'paid' || current.status === 'granted') return
    if (current.status !== 'closed' || (locallyClosed(current) && cause === 'provider_closed'))
      await appendEvent(handle, order.id, 'closed', cause, {}, now())
    await handle
      .update(purchaseReconciliations)
      .set({ completedAt: now() })
      .where(eq(purchaseReconciliations.orderId, order.id))
  }

  async function reconcileInTransaction(handle: DbTransaction, order: Order) {
    const result = await queryOrder(handle, order)
    const age = await paymentAttemptAge(handle, order)
    if (result === null) {
      if (age >= missingOrderGraceMs) await closeOrder(handle, order, 'provider_missing')
      return null
    }
    if ([2, 3, 4].includes(result.status)) {
      await deliver(handle, order, 'query', result.wxpay_order_id ?? result.wx_order_id)
    } else if ([0, 1].includes(result.status) && age >= unpaidOrderLifetimeMs) {
      await closeOrder(handle, order, 'unpaid_expired')
    } else if (result.status === 6 && !(await grantEvent(handle, order.id))) {
      await closeOrder(handle, order, 'provider_closed')
    }
    // Refund states never grant access and are handled by verified refund notifications.
    return result
  }

  return {
    async listProducts(accountId: string, wordbookId?: string) {
      return db.transaction(async (tx) => {
        const account = await lockAccount(tx, accountId)
        if (account.status !== 'active') throw new PurchaseError('ACCOUNT_UNAVAILABLE')
        return catalog(tx, accountId, wordbookId)
      })
    },

    async createOrder(input: {
      accountId: string
      productId: string
      wordbookId?: string
      loginCode: string
      idempotencyKey: string
    }) {
      if (!ready || !provider) throw new PurchaseError('PRODUCT_UNAVAILABLE')
      // Return errors after committing reconciled delivery facts, never roll them back with a 409.
      const outcome = await db.transaction(
        async (
          tx,
        ): Promise<
          { error: PurchaseErrorCode } | { orderId: string; payment: PaymentParameters }
        > => {
          const account = await lockAccount(tx, input.accountId)
          if (account.status !== 'active') throw new PurchaseError('ACCOUNT_UNAVAILABLE')
          const keyDigest = digestClientCredential(
            `purchase:${input.idempotencyKey}`,
            options.identityKey,
          )
          const requestDigest = fingerprint(input.productId, input.wordbookId)
          const [key] = await tx
            .select()
            .from(purchaseOrderKeys)
            .where(
              and(
                eq(purchaseOrderKeys.accountId, input.accountId),
                eq(purchaseOrderKeys.keyDigest, keyDigest),
              ),
            )
          if (key && key.requestDigest !== requestDigest)
            throw new PurchaseError('IDEMPOTENCY_KEY_CONFLICT')
          const selected = (await catalog(tx, input.accountId, input.wordbookId)).find(
            (item) => item.productId === input.productId,
          )
          if (!selected || (selected.kind === 'wordbook') !== Boolean(input.wordbookId))
            throw new PurchaseError('PRODUCT_UNAVAILABLE')
          const pending = await pendingOrders(tx, input.accountId, input.wordbookId, selected.kind)
          let reuse: Order | undefined
          for (const order of pending) {
            const event = await currentEvent(tx, order.id)
            if (event.status === 'paid') return { error: 'PENDING_ORDER' } as const
            let checked: ProviderOrder | null | undefined
            try {
              checked = await reconcileInTransaction(tx, order)
            } catch {
              // An unavailable query is not evidence of payment. Same-item attempts
              // still reuse one merchant number; a different unpaid membership may stack.
            }
            if (checked && [2, 3, 4].includes(checked.status))
              return { error: 'PENDING_ORDER' } as const
            if (checked?.status === 6) continue
            if (checked && ![0, 1].includes(checked.status)) {
              if (order.kind === selected.kind) return { error: 'PRODUCT_UNAVAILABLE' } as const
              continue
            }
            if (order.kind === selected.kind && order.wordbookId === (input.wordbookId ?? null)) {
              if (order.productId === selected.productId && order.priceFen === selected.priceFen)
                reuse ??= order
              else if (checked === undefined && !locallyClosed(event))
                return { error: 'PENDING_ORDER' } as const
            }
          }
          if (key) {
            const [original] = await tx
              .select()
              .from(purchaseOrders)
              .where(eq(purchaseOrders.id, key.orderId))
            if (!original || !reuse || reuse.id !== original.id)
              return { error: 'PRODUCT_UNAVAILABLE' } as const
          }
          const fresh = (await catalog(tx, input.accountId, input.wordbookId, false)).find(
            (item) => item.productId === input.productId,
          )
          if (!fresh || fresh.priceFen !== selected.priceFen)
            return { error: 'PRODUCT_UNAVAILABLE' } as const
          const reason = fresh.reason === 'pending_order' && reuse ? null : fresh.reason
          // Recheck ownership even while a reusable order temporarily masks catalog reasons.
          const rights = await periods(tx, input.accountId)
          if (selected.kind === 'wordbook') {
            if (
              isPermanentlyOwned(
                rights,
                { type: 'wordbook', wordbookId: input.wordbookId ?? '' },
                now(),
              )
            )
              return { error: 'ENTITLEMENT_ALREADY_OWNED' } as const
            if (rights.some((period) => period.scope.type === 'allPaid' && isActive(period, now())))
              return { error: 'MEMBERSHIP_ACTIVE' } as const
          }
          if (reason && reason !== 'pending_order')
            return {
              error:
                reason === 'owned'
                  ? 'ENTITLEMENT_ALREADY_OWNED'
                  : reason === 'membership_active'
                    ? 'MEMBERSHIP_ACTIVE'
                    : 'PRODUCT_UNAVAILABLE',
            } as const
          if (reason === 'pending_order' && !reuse) return { error: 'PENDING_ORDER' } as const
          const id = reuse?.id ?? randomUUID()
          const outTradeNo =
            reuse?.outTradeNo ?? `VP${randomUUID().replaceAll('-', '').slice(0, 30)}`
          const payment: PaymentParameters = await provider.sign(
            input.loginCode,
            async (openid) => {
              const subjectDigest = digestProviderSubject(
                { provider: 'wechat', providerAppId: options.appId, providerSubject: openid },
                options.identityKey,
              )
              const [identity] = await tx
                .select({ id: learnerExternalIdentities.id })
                .from(learnerExternalIdentities)
                .where(
                  and(
                    eq(learnerExternalIdentities.accountId, input.accountId),
                    eq(learnerExternalIdentities.provider, 'wechat'),
                    eq(learnerExternalIdentities.providerAppId, options.appId),
                    eq(learnerExternalIdentities.providerSubjectDigest, subjectDigest),
                    isNull(learnerExternalIdentities.inactiveAt),
                  ),
                )
                .limit(1)
              if (!identity || (reuse && reuse.subjectDigest !== subjectDigest))
                throw new PurchaseError('PAYMENT_SIGNING_FAILED')
              if (!reuse) {
                await tx.insert(purchaseOrders).values({
                  id,
                  outTradeNo,
                  accountId: input.accountId,
                  productId: selected.productId,
                  kind: selected.kind,
                  wordbookId: input.wordbookId ?? null,
                  durationDays: selected.durationDays,
                  priceFen: selected.priceFen,
                  environment: paymentEnvironment,
                  applicationEnvironment: options.applicationEnvironment,
                  appId: options.appId,
                  offerId: options.offerId,
                  subjectDigest,
                  protectedOpenid: protectPaymentOpenid(openid, id, options.identityKey),
                  createdAt: now(),
                })
                await appendEvent(tx, id, 'created', 'created', {}, now())
                await tx
                  .insert(purchaseReconciliations)
                  .values({ orderId: id, availableAt: new Date(now().getTime() + 180_000) })
              } else {
                // Reissuing the same number starts another confirmation window.
                await appendEvent(tx, id, 'created', 'payment_attempt', {}, now())
                await tx
                  .update(purchaseReconciliations)
                  .set({
                    attempts: 0,
                    availableAt: new Date(now().getTime() + 180_000),
                    lastFailureCode: null,
                    completedAt: null,
                    lastQueriedAt: null,
                  })
                  // Preserve an in-flight lease, but always reopen its scheduling.
                  // A crashed Worker must not strand a newly signed order as complete.
                  .where(eq(purchaseReconciliations.orderId, id))
              }
              return {
                offerId: options.offerId,
                buyQuantity: 1,
                env: paymentEnv,
                currencyType: 'CNY',
                productId: selected.productId,
                goodsPrice: selected.priceFen,
                outTradeNo,
                attach: id,
              }
            },
          )
          if (!key)
            await tx
              .insert(purchaseOrderKeys)
              .values({ accountId: input.accountId, keyDigest, requestDigest, orderId: id })
          return { orderId: id, payment }
        },
      )
      if ('error' in outcome) throw new PurchaseError(outcome.error)
      return outcome
    },

    async getOrder(accountId: string, orderId: string) {
      return db.transaction(async (tx) => {
        const account = await lockAccount(tx, accountId)
        const [order] = await tx
          .select()
          .from(purchaseOrders)
          .where(
            and(
              eq(purchaseOrders.id, orderId),
              eq(purchaseOrders.accountId, accountId),
              eq(purchaseOrders.applicationEnvironment, options.applicationEnvironment),
              eq(purchaseOrders.environment, paymentEnvironment),
            ),
          )
        if (!order) throw new PurchaseError('ORDER_NOT_FOUND')
        let event = await currentEvent(tx, order.id)
        if (
          ready &&
          (['created', 'paid'].includes(event.status) || locallyClosed(event)) &&
          account.status !== 'closed' &&
          !(await irreversibleClosure(tx, accountId))
        ) {
          const [job] = await tx
            .select({ lastQueriedAt: purchaseReconciliations.lastQueriedAt })
            .from(purchaseReconciliations)
            .where(eq(purchaseReconciliations.orderId, order.id))
          if (
            !job?.lastQueriedAt ||
            now().getTime() - job.lastQueriedAt.getTime() >= orderQueryIntervalMs
          ) {
            try {
              await reconcileInTransaction(tx, order)
            } catch {
              // Commit the throttle even on Provider failure and return the latest local facts.
            }
            event = await currentEvent(tx, order.id)
          }
        }
        const granted = await grantEvent(tx, order.id)
        const [entitlement] = granted?.entitlementId
          ? await tx
              .select()
              .from(wordbookEntitlements)
              .where(
                and(
                  eq(wordbookEntitlements.id, granted.entitlementId),
                  isNull(wordbookEntitlements.revokedAt),
                ),
              )
          : []
        const [book] = order.wordbookId
          ? await tx
              .select({ name: wordbooks.name })
              .from(wordbooks)
              .where(eq(wordbooks.id, order.wordbookId))
          : []
        return {
          orderId: order.id,
          status: event.status,
          badgesGranted: await orderBadgesGranted(tx, order.id),
          entitlement: entitlement
            ? {
                entitlementId: entitlement.id,
                scope:
                  order.kind === 'wordbook'
                    ? {
                        type: 'wordbook' as const,
                        wordbookId: order.wordbookId ?? '',
                        wordbookTitleZh: book?.name ?? '',
                      }
                    : { type: 'allPaid' as const },
                startsAt: entitlement.startsAt.toISOString(),
                expiresAt: entitlement.expiresAt?.toISOString() ?? null,
                durationDays: order.durationDays,
                source: 'purchase' as const,
              }
            : null,
        }
      })
    },

    async receiveDelivery(input: {
      outTradeNo: string
      openid: string
      env: number
      productId: string
      quantity: number
      priceFen: number
      actualFen: number
      attach: string
      transactionId?: string
    }) {
      await db.transaction(async (tx) => {
        const initial = await orderByNumber(tx, input.outTradeNo)
        const account = await lockAccount(tx, initial.accountId)
        const order = await orderByNumber(tx, input.outTradeNo)
        await assertSubject(tx, order, input.openid, account.status === 'closed')
        if (
          input.env !== paymentEnv ||
          input.productId !== order.productId ||
          input.quantity !== 1 ||
          input.priceFen !== order.priceFen ||
          input.actualFen !== order.priceFen ||
          input.attach !== order.id
        )
          throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
        // Plaintext message signatures do not bind the body. The authoritative
        // query must independently prove payment before a push can grant access.
        const confirmed = await queryOrder(tx, order, input.openid)
        if (
          !confirmed ||
          ![2, 3, 4].includes(confirmed.status) ||
          (input.transactionId &&
            confirmed.wxpay_order_id &&
            input.transactionId !== confirmed.wxpay_order_id)
        )
          throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
        await deliver(
          tx,
          order,
          'push',
          confirmed.wxpay_order_id ?? input.transactionId ?? confirmed.wx_order_id,
        )
      })
    },

    async receiveRefund(input: {
      outTradeNo: string
      openid: string
      refundId: string
      refundFen: number
      success: boolean
    }) {
      await db.transaction(async (tx) => {
        const initial = await orderByNumber(tx, input.outTradeNo)
        const account = await lockAccount(tx, initial.accountId)
        const order = await orderByNumber(tx, input.outTradeNo)
        await assertSubject(tx, order, input.openid, account.status === 'closed')
        if (!input.success) return
        if (
          !Number.isSafeInteger(input.refundFen) ||
          input.refundFen < 1 ||
          input.refundFen > order.priceFen ||
          !input.refundId
        )
          throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
        const [prior] = await tx
          .select()
          .from(purchaseRefunds)
          .where(eq(purchaseRefunds.refundId, input.refundId))
        if (prior) {
          if (prior.orderId !== order.id || prior.refundFen !== input.refundFen)
            throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
          return
        }
        const refunds = await tx
          .select()
          .from(purchaseRefunds)
          .where(eq(purchaseRefunds.orderId, order.id))
        const total = refunds.reduce((sum, refund) => sum + refund.refundFen, input.refundFen)
        if (total > order.priceFen) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
        await tx.insert(purchaseRefunds).values({
          orderId: order.id,
          refundId: input.refundId,
          refundFen: input.refundFen,
          createdAt: now(),
        })
        const full = total === order.priceFen
        const granted = await grantEvent(tx, order.id)
        if (full) {
          if (granted?.entitlementId)
            await tx
              .update(wordbookEntitlements)
              .set({ revokedAt: now(), revokeReason: 'purchase_refund' })
              .where(
                and(
                  eq(wordbookEntitlements.id, granted.entitlementId),
                  isNull(wordbookEntitlements.revokedAt),
                ),
              )
          await appendEvent(tx, order.id, 'closed', 'full_refund', {}, now())
          await tx
            .update(purchaseReconciliations)
            .set({ completedAt: now(), lockedAt: null, lockedBy: null })
            .where(eq(purchaseReconciliations.orderId, order.id))
        }
        await appendAuditLog(
          { adminUserId: null },
          {
            action: full ? 'wordbookEntitlement.purchaseRefund' : 'purchase.partialRefund',
            targetType: 'learnerAccount',
            targetId: order.accountId,
            metadata: {
              source: 'purchase_refund',
              orderId: order.id,
              outTradeNo: order.outTradeNo,
              entitlementId: granted?.entitlementId ?? null,
              refundFen: input.refundFen,
              totalRefundFen: total,
              requiresAdminReview: !full,
            },
          },
          tx,
        )
      })
    },

    async refundInquiry(outTradeNo: string, productId: string) {
      const order = await orderByNumber(db, outTradeNo)
      if (order.productId !== productId) throw new PurchaseError('PAYMENT_NOTIFICATION_INVALID')
      const delivered = await grantEvent(db, order.id)
      return {
        result_code: delivered ? 1 : 0,
        result_info: delivered
          ? 'Virtual goods delivered; refund not supported after delivery.'
          : 'Virtual goods not delivered; refund suggested.',
        evidence: JSON.stringify({
          outTradeNo: order.outTradeNo,
          delivered: Boolean(delivered),
          entitlementId: delivered?.entitlementId ?? null,
          deliveredAt: delivered?.createdAt.toISOString() ?? null,
        }),
      }
    },

    async processNext(workerId: string, signal?: AbortSignal) {
      if (!ready || !provider || signal?.aborted) return { status: 'idle' as const }
      const claim = await db.transaction(async (tx) => {
        const [job] = await tx
          .select({ job: purchaseReconciliations, order: purchaseOrders })
          .from(purchaseReconciliations)
          .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseReconciliations.orderId))
          .where(
            and(
              eq(purchaseOrders.applicationEnvironment, options.applicationEnvironment),
              eq(purchaseOrders.environment, paymentEnvironment),
              isNull(purchaseReconciliations.completedAt),
              lte(purchaseReconciliations.availableAt, now()),
              or(
                lt(purchaseReconciliations.attempts, purchaseReconciliations.maxAttempts),
                and(
                  isNotNull(purchaseReconciliations.lockedAt),
                  lte(purchaseReconciliations.lockedAt, new Date(now().getTime() - 120_000)),
                ),
              ),
              or(
                isNull(purchaseReconciliations.lockedAt),
                lte(purchaseReconciliations.lockedAt, new Date(now().getTime() - 120_000)),
              ),
            ),
          )
          .orderBy(asc(purchaseReconciliations.availableAt))
          .limit(1)
          .for('update', { of: purchaseReconciliations, skipLocked: true })
        if (!job) return null
        if (job.job.attempts >= job.job.maxAttempts) {
          // A crash on the last attempt must not leave an unrecoverable lease.
          await tx
            .update(purchaseReconciliations)
            .set({ lockedAt: null, lockedBy: null, lastFailureCode: 'RECONCILIATION_EXHAUSTED' })
            .where(eq(purchaseReconciliations.orderId, job.order.id))
          return { exhausted: true as const, orderId: job.order.id }
        }
        const lockId = `${workerId}:${randomUUID()}`
        await tx
          .update(purchaseReconciliations)
          .set({ lockedAt: now(), lockedBy: lockId, attempts: job.job.attempts + 1 })
          .where(eq(purchaseReconciliations.orderId, job.order.id))
        return { exhausted: false as const, ...job, lockId }
      })
      if (!claim) return { status: 'idle' as const }
      if (claim.exhausted) return { status: 'deferred' as const, orderId: claim.orderId }
      try {
        const status = await db.transaction(async (tx) => {
          const account = await lockAccount(tx, claim.order.accountId)
          if (account.status === 'closed' || (await irreversibleClosure(tx, claim.order.accountId)))
            return 'complete'
          const current = await currentEvent(tx, claim.order.id)
          if (['closed', 'failed'].includes(current.status)) return 'complete'
          const remote = await reconcileInTransaction(tx, claim.order)
          const after = await currentEvent(tx, claim.order.id)
          if (after.status === 'granted') {
            // A previous confirmation may have succeeded even if its HTTP reply was lost.
            if (remote?.status === 4) return 'complete'
            if (remote?.status === 2 || remote?.status === 3) return 'confirm'
            return 'waiting'
          }
          return after.status === 'closed' ? 'complete' : 'waiting'
        })
        if (status === 'confirm') await provider.confirmDelivery(claim.order.outTradeNo)
        await db
          .update(purchaseReconciliations)
          .set({
            completedAt: status === 'waiting' ? null : now(),
            lockedAt: null,
            lockedBy: null,
            lastFailureCode: null,
            availableAt: new Date(now().getTime() + 180_000),
            attempts: 0,
          })
          .where(
            and(
              eq(purchaseReconciliations.orderId, claim.order.id),
              eq(purchaseReconciliations.lockedBy, claim.lockId),
            ),
          )
        return { status: 'processed' as const, orderId: claim.order.id }
      } catch {
        const attempts = claim.job.attempts + 1
        await db
          .update(purchaseReconciliations)
          .set({
            lockedAt: null,
            lockedBy: null,
            lastFailureCode:
              attempts >= claim.job.maxAttempts
                ? 'RECONCILIATION_EXHAUSTED'
                : 'RECONCILIATION_FAILED',
            // Preserve pending financial facts indefinitely; back off rather than invent a failure/closure.
            availableAt: new Date(
              now().getTime() + Math.min(3600_000, 30_000 * 2 ** Math.min(attempts, 7)),
            ),
          })
          .where(
            and(
              eq(purchaseReconciliations.orderId, claim.order.id),
              eq(purchaseReconciliations.lockedBy, claim.lockId),
            ),
          )
        return { status: 'deferred' as const, orderId: claim.order.id }
      }
    },
  }
}
