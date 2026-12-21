import { and, count, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  learnerAccounts,
  learnerClosureRequests,
  purchaseOrderEvents,
  purchaseOrders,
  redemptionCodeBatches,
  redemptionCodes,
  redemptionFailures,
  wordbookEntitlements,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import { grantBadge } from '@/modules/learning-rewards/badge-grants'
import type { RewardBadgeId } from '@/modules/learning-rewards/badge-registry'
import { lockRewardAccount } from '@/modules/learning-rewards/buddy-form-repository'
import {
  clearWordbookTierAssignments,
  getTrialWordCount,
  SystemParameterError,
  saveWordbookTierInTransaction,
} from '@/modules/system-parameters/service'
import {
  assertEntitlementTerms,
  type EntitlementPeriod,
  type EntitlementScope,
  type EntitlementSource,
  generateRedemptionCode,
  isPermanentlyOwned,
  nextEntitlementPeriod,
  normalizeRedemptionCode,
  type RedemptionCodePurpose,
  type WordAccessLevel,
  type WordbookAccess,
  type WordbookAccessTier,
  WordbookEntitlementError,
  wordAccessLevel,
  wordbookAccess,
} from './domain'

export const redemptionFailureLimitPerHour = 10

export type AdminActor = { adminUserId: string; role: AdminRole; requestId?: string }

export type AccountEntitlementSummary = {
  membershipExpiresAt: Date | null
  wordbookCount: number
}

export type EntitlementView = {
  entitlementId: string
  scope: EntitlementScope
  wordbookName: string | null
  startsAt: Date
  expiresAt: Date | null
  source: EntitlementSource
  createdAt: Date
}

export type AdminEntitlementView = EntitlementView & {
  grantReason: string | null
  redemptionCode: string | null
  redemptionBatchName: string | null
  revokedAt: Date | null
  revokeReason: string | null
  purchaseOrderNo?: string | null
  purchaseRefundFen?: number
  purchaseRefundNeedsReview?: boolean
}

type EntitlementRow = typeof wordbookEntitlements.$inferSelect

function scopeOf(row: Pick<EntitlementRow, 'scopeType' | 'wordbookId'>): EntitlementScope {
  if (row.scopeType === 'allPaid') return { type: 'allPaid' }
  if (!row.wordbookId) throw new TypeError('Wordbook entitlement has no wordbook')
  return { type: 'wordbook', wordbookId: row.wordbookId }
}

function periodOf(row: EntitlementRow): EntitlementPeriod {
  return {
    scope: scopeOf(row),
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  }
}

const bulkWordbookIdsSchema = z
  .array(z.uuid('词本不存在'))
  .min(1, '至少选择一本词本')
  .max(200, '一次最多处理 200 本词本')
  .refine((ids) => new Set(ids).size === ids.length, '请求包含重复词本')

function authorizeManage(actor: AdminActor) {
  if (!hasAdminPermission(actor.role, { learner: ['manage'] }))
    throw new WordbookEntitlementError('当前角色无权管理词本权益', 'FORBIDDEN')
}

function authorizeRead(actor: AdminActor) {
  if (!hasAdminPermission(actor.role, { learner: ['read'] }))
    throw new WordbookEntitlementError('当前角色无权查看词本权益', 'FORBIDDEN')
}

export async function lockEntitlementAccount(handle: DbHandle, accountId: string) {
  // Match purchase delivery's row-before-advisory order before entitlement inserts
  // acquire their account foreign-key lock, including cross-channel renewals.
  await handle
    .select({ id: learnerAccounts.id })
    .from(learnerAccounts)
    .where(eq(learnerAccounts.id, accountId))
    .for('update')
  await handle.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wordbook-entitlement:${accountId}`}, 0))`,
  )
}

const lockAccount = lockEntitlementAccount

async function accountPeriods(handle: DbHandle, accountId: string) {
  const rows = await handle
    .select()
    .from(wordbookEntitlements)
    .where(
      and(eq(wordbookEntitlements.accountId, accountId), isNull(wordbookEntitlements.revokedAt)),
    )
  return rows.map(periodOf)
}

async function requireWordbookScope(handle: DbHandle, scope: EntitlementScope) {
  if (scope.type === 'allPaid') return
  const [row] = await handle
    .select({ id: wordbooks.id })
    .from(wordbooks)
    .where(eq(wordbooks.id, scope.wordbookId))
    .limit(1)
  if (!row) throw new WordbookEntitlementError('词本不存在', 'NOT_FOUND')
}

async function insertEntitlement(
  handle: DbTransaction,
  input: {
    accountId: string
    scope: EntitlementScope
    durationDays: number | null
    source: EntitlementSource
    now: Date
    redemptionCodeId?: string
    grantedByAdminUserId?: string
    grantReason?: string
    /** A settled purchase must remain traceable even if an operator granted access meanwhile. */
    settledPurchase?: boolean
    /** Late payments for an irreversibly closing account are recorded but never award assets. */
    grantBadges?: boolean
  },
) {
  const periods = await accountPeriods(handle, input.accountId)
  if (!input.settledPurchase && isPermanentlyOwned(periods, input.scope, input.now))
    throw new WordbookEntitlementError('已经拥有该词本权益', 'ENTITLEMENT_ALREADY_OWNED')
  const period = nextEntitlementPeriod(periods, input.scope, input.durationDays, input.now)
  const [row] = await handle
    .insert(wordbookEntitlements)
    .values({
      accountId: input.accountId,
      scopeType: input.scope.type,
      wordbookId: input.scope.type === 'wordbook' ? input.scope.wordbookId : null,
      startsAt: period.startsAt,
      expiresAt: period.expiresAt,
      source: input.source,
      redemptionCodeId: input.redemptionCodeId ?? null,
      grantedByAdminUserId: input.grantedByAdminUserId ?? null,
      grantReason: input.grantReason ?? null,
      createdAt: input.now,
    })
    .returning()
  if (!row) throw new TypeError('Failed to create wordbook entitlement')
  const badgesGranted: RewardBadgeId[] = []
  if (input.grantBadges !== false && input.scope.type === 'allPaid' && input.durationDays === 365) {
    // Serialize lifecycle eligibility and the award with learning-asset finalization.
    await lockRewardAccount(handle, input.accountId)
    const [account] = await handle
      .select({ status: learnerAccounts.status })
      .from(learnerAccounts)
      .where(eq(learnerAccounts.id, input.accountId))
    const [closing] = await handle
      .select({ id: learnerClosureRequests.id })
      .from(learnerClosureRequests)
      .where(
        and(
          eq(learnerClosureRequests.accountId, input.accountId),
          inArray(learnerClosureRequests.status, ['pending', 'finalizing', 'completed']),
          or(
            inArray(learnerClosureRequests.status, ['finalizing', 'completed']),
            gt(learnerClosureRequests.attempts, 0),
          ),
        ),
      )
      .limit(1)
    if (
      account &&
      account.status !== 'closed' &&
      !closing &&
      (await grantBadge(handle, input.accountId, 'yearlyMembershipActivated', input.now))
    )
      badgesGranted.push('yearlyMembershipActivated')
  }
  return { ...row, badgesGranted }
}

/** Called inside the payment transaction, after taking the shared account entitlement lock. */
export async function insertPurchasedEntitlement(
  handle: DbTransaction,
  input: {
    accountId: string
    scope: EntitlementScope
    durationDays: number | null
    now: Date
    grantBadges?: boolean
  },
) {
  assertEntitlementTerms(input)
  return insertEntitlement(handle, { ...input, source: 'purchase', settledPurchase: true })
}

async function entitlementViews(handle: DbHandle, rows: EntitlementRow[]) {
  const wordbookIds = [...new Set(rows.flatMap((row) => (row.wordbookId ? [row.wordbookId] : [])))]
  const names = wordbookIds.length
    ? await handle
        .select({ id: wordbooks.id, name: wordbooks.name })
        .from(wordbooks)
        .where(inArray(wordbooks.id, wordbookIds))
    : []
  const nameById = new Map(names.map((row) => [row.id, row.name]))
  return rows.map(
    (row): EntitlementView => ({
      entitlementId: row.id,
      scope: scopeOf(row),
      wordbookName: row.wordbookId ? (nameById.get(row.wordbookId) ?? null) : null,
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      source: row.source,
      createdAt: row.createdAt,
    }),
  )
}

const redemptionInputSchema = z.strictObject({
  accountId: z.uuid(),
  code: z.string().max(64),
  idempotencyKey: z.string().trim().min(8).max(160),
})

type RedemptionOutcome =
  | { status: 'redeemed'; entitlement: EntitlementView; badgesGranted: RewardBadgeId[] }
  | { status: 'failed'; error: WordbookEntitlementError; countsAsFailure: boolean }

export type WordbookEntitlementService = ReturnType<typeof createWordbookEntitlementService>

export function createWordbookEntitlementService(
  options: { now?: () => Date; trialWordCount?: () => Promise<number> } = {},
) {
  const now = options.now ?? (() => new Date())
  const trialWordCount = options.trialWordCount ?? (() => getTrialWordCount())

  async function accessByWordbook(
    accountId: string | null,
    wordbookIds: string[],
    at: Date,
  ): Promise<Map<string, WordbookAccess & { tier: WordbookAccessTier }>> {
    if (!wordbookIds.length) return new Map()
    const [tiers, periods] = await Promise.all([
      db
        .select({ id: wordbooks.id, tier: wordbooks.accessTier })
        .from(wordbooks)
        .where(inArray(wordbooks.id, wordbookIds)),
      accountId ? accountPeriods(db, accountId) : Promise.resolve([]),
    ])
    return new Map(
      tiers.map((row) => [
        row.id,
        { tier: row.tier, ...wordbookAccess(row.tier, row.id, periods, at) },
      ]),
    )
  }

  /**
   * Sets wordbooks free or paid all together or not at all. Books already on the tier are
   * skipped; each changed book gets its own audit entry, as when changed one at a time.
   */
  async function setWordbooksAccessTier(
    actor: AdminActor,
    rawWordbookIds: unknown,
    tier: WordbookAccessTier,
    pricing?: { tierId: string | null; revision: number | null },
    transaction?: DbTransaction,
  ): Promise<{ changedCount: number; skippedCount: number }> {
    authorizeManage(actor)
    if (pricing && !hasAdminPermission(actor.role, { rewardRule: ['write'] }))
      throw new SystemParameterError('当前角色无权管理商品价位')
    const parsed = bulkWordbookIdsSchema.safeParse(rawWordbookIds)
    if (!parsed.success) {
      throw new WordbookEntitlementError(
        parsed.error.issues[0]?.message ?? '请检查所选词本',
        'INVALID_INPUT',
      )
    }
    const wordbookIds = parsed.data
    const change = async (tx: DbTransaction) => {
      // Archive and editor operations take these same locks, in stable wordbook order.
      for (const wordbookId of [...wordbookIds].sort())
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`wordbook-management:${wordbookId}`}, 0))`,
        )
      const previous = await tx
        .select({ id: wordbooks.id, tier: wordbooks.accessTier, archivedAt: wordbooks.archivedAt })
        .from(wordbooks)
        .where(inArray(wordbooks.id, wordbookIds))
        .orderBy(wordbooks.id)
        .for('update')
      if (previous.length !== wordbookIds.length) {
        throw new WordbookEntitlementError('词本不存在', 'NOT_FOUND')
      }
      if (tier === 'free') await clearWordbookTierAssignments(tx, actor, wordbookIds)
      else if (pricing) {
        const book = previous[0]
        if (previous.length !== 1 || !book || book.archivedAt !== null)
          throw new SystemParameterError('付费词本不存在或已归档')
        await saveWordbookTierInTransaction(tx, actor, book.id, pricing.tierId, pricing.revision)
      }
      const targets = previous.filter((row) => row.tier !== tier)
      if (targets.length > 0) {
        await tx
          .update(wordbooks)
          .set({ accessTier: tier, updatedAt: now() })
          .where(
            inArray(
              wordbooks.id,
              targets.map((row) => row.id),
            ),
          )
        for (const row of targets) {
          await appendAuditLog(
            actor,
            {
              action: 'wordbook.accessTier',
              targetType: 'wordbook',
              targetId: row.id,
              metadata: { from: row.tier, to: tier },
            },
            tx,
          )
        }
      }
      return {
        changedCount: targets.length,
        skippedCount: previous.length - targets.length,
      }
    }
    if (transaction) return change(transaction)
    return db.transaction(change)
  }

  return {
    trialWordCount,

    /** Whether the learner may study every word of each wordbook or only its trial words. */
    async getWordbookAccess(accountId: string | null, wordbookIds: string[]) {
      return accessByWordbook(accountId, wordbookIds, now())
    },

    /** Account-independent access of one member, for public reads. */
    async wordAccessLevel(tier: WordbookAccessTier, position: number): Promise<WordAccessLevel> {
      return wordAccessLevel(tier, position, await trialWordCount())
    },

    /**
     * Rejects a new Training Session or full content read of a paid wordbook's non-trial word
     * without an active entitlement (ADR 0104 §2).
     */
    async assertWordLearnable(input: {
      accountId: string | null
      wordbookId: string
      releaseItemId: string
    }) {
      const [item] = await db
        .select({ position: wordbookReleaseItems.position, tier: wordbooks.accessTier })
        .from(wordbookReleaseItems)
        .innerJoin(wordbookReleases, eq(wordbookReleases.id, wordbookReleaseItems.releaseId))
        .innerJoin(wordbooks, eq(wordbooks.id, wordbookReleases.wordbookId))
        .where(eq(wordbookReleaseItems.id, input.releaseItemId))
        .limit(1)
      if (!item || item.tier === 'free') return
      if (wordAccessLevel(item.tier, item.position, await trialWordCount()) === 'trial') return
      const access = (await accessByWordbook(input.accountId, [input.wordbookId], now())).get(
        input.wordbookId,
      )
      if (access?.learnable === 'all') return
      throw new WordbookEntitlementError('需要词本权益才能学习这个词', 'WORDBOOK_ACCESS_REQUIRED', {
        wordbookId: input.wordbookId,
      })
    },

    /** Current and already-queued entitlements, for the learner's own view. */
    async listActiveEntitlements(accountId: string): Promise<EntitlementView[]> {
      const at = now()
      const rows = await db
        .select()
        .from(wordbookEntitlements)
        .where(
          and(
            eq(wordbookEntitlements.accountId, accountId),
            isNull(wordbookEntitlements.revokedAt),
            or(isNull(wordbookEntitlements.expiresAt), gt(wordbookEntitlements.expiresAt, at)),
          ),
        )
        .orderBy(wordbookEntitlements.startsAt)
      return entitlementViews(db, rows)
    },

    async redeem(rawInput: {
      accountId: string
      code: string
      idempotencyKey: string
    }): Promise<EntitlementView & { badgesGranted: RewardBadgeId[] }> {
      const parsed = redemptionInputSchema.safeParse(rawInput)
      if (!parsed.success) throw new WordbookEntitlementError('请检查兑换码', 'INVALID_INPUT')
      const input = parsed.data
      const at = now()
      const [failures] = await db
        .select({ value: count() })
        .from(redemptionFailures)
        .where(
          and(
            eq(redemptionFailures.accountId, input.accountId),
            gt(redemptionFailures.failedAt, new Date(at.getTime() - 60 * 60_000)),
          ),
        )
      if ((failures?.value ?? 0) >= redemptionFailureLimitPerHour)
        throw new WordbookEntitlementError('尝试次数过多，请稍后再试', 'RATE_LIMITED')

      const code = normalizeRedemptionCode(input.code)
      const outcome = await db.transaction(async (tx): Promise<RedemptionOutcome> => {
        await lockAccount(tx, input.accountId)
        const [sameKey] = await tx
          .select({ id: redemptionCodes.id, code: redemptionCodes.code })
          .from(redemptionCodes)
          .where(
            and(
              eq(redemptionCodes.redeemedByAccountId, input.accountId),
              eq(redemptionCodes.redemptionIdempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1)
        if (sameKey && sameKey.code !== code)
          throw new WordbookEntitlementError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
        const invalid = () =>
          ({
            status: 'failed',
            error: new WordbookEntitlementError('兑换码无效', 'REDEMPTION_CODE_INVALID'),
            countsAsFailure: true,
          }) as const
        if (!code) return invalid()
        const [row] = await tx
          .select({ code: redemptionCodes, batch: redemptionCodeBatches })
          .from(redemptionCodes)
          .innerJoin(redemptionCodeBatches, eq(redemptionCodeBatches.id, redemptionCodes.batchId))
          .where(eq(redemptionCodes.code, code))
          .for('update', { of: redemptionCodes })
          .limit(1)
        if (!row) return invalid()
        if (row.code.redeemedByAccountId) {
          if (row.code.redeemedByAccountId !== input.accountId) return invalid()
          const [existing] = await tx
            .select()
            .from(wordbookEntitlements)
            .where(eq(wordbookEntitlements.redemptionCodeId, row.code.id))
            .limit(1)
          if (!existing) throw new TypeError('Redeemed code has no entitlement')
          const [view] = await entitlementViews(tx, [existing])
          if (!view) throw new TypeError('Failed to read redeemed entitlement')
          return { status: 'redeemed', entitlement: view, badgesGranted: [] }
        }
        if (row.batch.codesExpireAt <= at)
          return {
            status: 'failed',
            error: new WordbookEntitlementError('兑换码已过期', 'REDEMPTION_CODE_EXPIRED'),
            countsAsFailure: false,
          }
        const scope = scopeOf(row.batch)
        let entitlement: EntitlementRow & { badgesGranted: RewardBadgeId[] }
        try {
          entitlement = await insertEntitlement(tx, {
            accountId: input.accountId,
            scope,
            durationDays: row.batch.durationDays,
            source: 'redemption',
            redemptionCodeId: row.code.id,
            now: at,
          })
        } catch (error) {
          if (
            error instanceof WordbookEntitlementError &&
            error.code === 'ENTITLEMENT_ALREADY_OWNED'
          )
            return { status: 'failed', error, countsAsFailure: false }
          throw error
        }
        await tx
          .update(redemptionCodes)
          .set({
            redeemedAt: at,
            redeemedByAccountId: input.accountId,
            redemptionIdempotencyKey: input.idempotencyKey,
          })
          .where(and(eq(redemptionCodes.id, row.code.id), isNull(redemptionCodes.redeemedAt)))
        await appendAuditLog(
          { adminUserId: null },
          {
            action: 'wordbookEntitlement.redeem',
            targetType: 'learnerAccount',
            targetId: input.accountId,
            metadata: {
              entitlementId: entitlement.id,
              redemptionCodeId: row.code.id,
              batchId: row.batch.id,
            },
          },
          tx,
        )
        const [view] = await entitlementViews(tx, [entitlement])
        if (!view) throw new TypeError('Failed to read new entitlement')
        return { status: 'redeemed', entitlement: view, badgesGranted: entitlement.badgesGranted }
      })
      if (outcome.status === 'redeemed')
        return { ...outcome.entitlement, badgesGranted: outcome.badgesGranted }
      if (outcome.countsAsFailure)
        await db.insert(redemptionFailures).values({ accountId: input.accountId, failedAt: at })
      throw outcome.error
    },

    /**
     * Current access per account for the learner list: the end of an active membership chain
     * (renewals included) and the number of wordbooks unlocked on their own.
     */
    async summarizeAccountEntitlements(
      actor: AdminActor,
      accountIds: readonly string[],
    ): Promise<Map<string, AccountEntitlementSummary>> {
      authorizeRead(actor)
      const result = new Map<string, AccountEntitlementSummary>()
      if (!accountIds.length) return result
      const at = now()
      const rows = await db
        .select({
          accountId: wordbookEntitlements.accountId,
          scopeType: wordbookEntitlements.scopeType,
          startsAt: wordbookEntitlements.startsAt,
          expiresAt: wordbookEntitlements.expiresAt,
        })
        .from(wordbookEntitlements)
        .where(
          and(
            inArray(wordbookEntitlements.accountId, [...accountIds]),
            isNull(wordbookEntitlements.revokedAt),
            or(isNull(wordbookEntitlements.expiresAt), gt(wordbookEntitlements.expiresAt, at)),
          ),
        )
      for (const accountId of accountIds) {
        const own = rows.filter((row) => row.accountId === accountId)
        const membership = own.filter((row) => row.scopeType === 'allPaid')
        const current = membership.some((row) => row.startsAt <= at)
        result.set(accountId, {
          membershipExpiresAt: current
            ? membership.reduce<Date | null>(
                (end, row) =>
                  row.expiresAt && (!end || row.expiresAt > end) ? row.expiresAt : end,
                null,
              )
            : null,
          wordbookCount: own.filter((row) => row.scopeType === 'wordbook' && row.startsAt <= at)
            .length,
        })
      }
      return result
    },

    async listAccountEntitlements(
      actor: AdminActor,
      accountId: string,
    ): Promise<AdminEntitlementView[]> {
      authorizeRead(actor)
      const rows = await db
        .select({
          entitlement: wordbookEntitlements,
          code: redemptionCodes.code,
          batchName: redemptionCodeBatches.name,
          purchaseOrderNo: purchaseOrders.outTradeNo,
          purchasePriceFen: purchaseOrders.priceFen,
          purchaseRefundFen: sql<number>`coalesce((select sum(refund_fen) from purchase_refunds where order_id = ${purchaseOrders.id}), 0)::integer`,
        })
        .from(wordbookEntitlements)
        .leftJoin(redemptionCodes, eq(redemptionCodes.id, wordbookEntitlements.redemptionCodeId))
        .leftJoin(redemptionCodeBatches, eq(redemptionCodeBatches.id, redemptionCodes.batchId))
        .leftJoin(
          purchaseOrderEvents,
          eq(purchaseOrderEvents.entitlementId, wordbookEntitlements.id),
        )
        .leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderEvents.orderId))
        .where(eq(wordbookEntitlements.accountId, accountId))
        .orderBy(desc(wordbookEntitlements.createdAt))
      const views = await entitlementViews(
        db,
        rows.map((row) => row.entitlement),
      )
      return views.map((view, index) => {
        const row = rows[index]
        if (!row) throw new TypeError('Entitlement row is missing')
        return {
          ...view,
          grantReason: row.entitlement.grantReason,
          redemptionCode: row.code,
          redemptionBatchName: row.batchName,
          revokedAt: row.entitlement.revokedAt,
          revokeReason: row.entitlement.revokeReason,
          purchaseOrderNo: row.purchaseOrderNo,
          purchaseRefundFen: row.purchaseRefundFen,
          purchaseRefundNeedsReview:
            row.purchaseRefundFen > 0 &&
            row.purchaseRefundFen < (row.purchasePriceFen ?? 0) &&
            row.entitlement.revokedAt === null,
        }
      })
    },

    async grantEntitlement(
      actor: AdminActor,
      input: {
        accountId: string
        scope: EntitlementScope
        durationDays: number | null
        reason: string
      },
    ) {
      authorizeManage(actor)
      const reason = input.reason.trim()
      if (!reason || reason.length > 200)
        throw new WordbookEntitlementError('请填写 1–200 字的发放原因', 'INVALID_INPUT')
      assertEntitlementTerms(input)
      return db.transaction(async (tx) => {
        await lockAccount(tx, input.accountId)
        await requireWordbookScope(tx, input.scope)
        const row = await insertEntitlement(tx, {
          accountId: input.accountId,
          scope: input.scope,
          durationDays: input.durationDays,
          source: 'grant',
          grantedByAdminUserId: actor.adminUserId,
          grantReason: reason,
          now: now(),
        })
        await appendAuditLog(
          actor,
          {
            action: 'wordbookEntitlement.grant',
            targetType: 'learnerAccount',
            targetId: input.accountId,
            metadata: {
              entitlementId: row.id,
              scope: input.scope,
              durationDays: input.durationDays,
              reason,
            },
          },
          tx,
        )
        return row.id
      })
    },

    async revokeEntitlement(actor: AdminActor, input: { entitlementId: string; reason: string }) {
      authorizeManage(actor)
      const reason = input.reason.trim()
      if (!reason || reason.length > 200)
        throw new WordbookEntitlementError('请填写 1–200 字的撤销原因', 'INVALID_INPUT')
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(wordbookEntitlements)
          .set({ revokedAt: now(), revokedByAdminUserId: actor.adminUserId, revokeReason: reason })
          .where(
            and(
              eq(wordbookEntitlements.id, input.entitlementId),
              isNull(wordbookEntitlements.revokedAt),
            ),
          )
          .returning({ accountId: wordbookEntitlements.accountId })
        if (!row) throw new WordbookEntitlementError('权益不存在或已撤销', 'NOT_FOUND')
        await appendAuditLog(
          actor,
          {
            action: 'wordbookEntitlement.revoke',
            targetType: 'learnerAccount',
            targetId: row.accountId,
            metadata: { entitlementId: input.entitlementId, reason },
          },
          tx,
        )
      })
    },

    setWordbooksAccessTier,

    async setWordbookAccessTier(
      actor: AdminActor,
      wordbookId: string,
      tier: WordbookAccessTier,
      pricing?: { tierId: string | null; revision: number | null },
      transaction?: DbTransaction,
    ) {
      return setWordbooksAccessTier(actor, [wordbookId], tier, pricing, transaction)
    },

    async createRedemptionBatch(
      actor: AdminActor,
      input: {
        name: string
        purpose: RedemptionCodePurpose
        scope: EntitlementScope
        durationDays: number | null
        codeCount: number
        codesExpireAt: Date
      },
    ) {
      authorizeManage(actor)
      const name = input.name.trim()
      if (!name || name.length > 80)
        throw new WordbookEntitlementError('请填写 1–80 字的批次名称', 'INVALID_INPUT')
      if (!Number.isInteger(input.codeCount) || input.codeCount < 1 || input.codeCount > 1000)
        throw new WordbookEntitlementError('兑换码数量需为 1–1000', 'INVALID_INPUT')
      assertEntitlementTerms(input)
      if (!(input.codesExpireAt > now()))
        throw new WordbookEntitlementError('兑换码失效时间必须晚于现在', 'INVALID_INPUT')
      return db.transaction(async (tx) => {
        await requireWordbookScope(tx, input.scope)
        const [batch] = await tx
          .insert(redemptionCodeBatches)
          .values({
            name,
            purpose: input.purpose,
            scopeType: input.scope.type,
            wordbookId: input.scope.type === 'wordbook' ? input.scope.wordbookId : null,
            durationDays: input.durationDays,
            codeCount: input.codeCount,
            codesExpireAt: input.codesExpireAt,
            createdByAdminUserId: actor.adminUserId,
          })
          .returning({ id: redemptionCodeBatches.id })
        if (!batch) throw new TypeError('Failed to create redemption batch')
        let created = 0
        // 32^12 codes make collisions vanishingly rare; retry the few that clash.
        for (let attempt = 0; created < input.codeCount && attempt < 10; attempt++) {
          const values = Array.from({ length: input.codeCount - created }, () => ({
            batchId: batch.id,
            code: generateRedemptionCode(),
          }))
          const rows = await tx
            .insert(redemptionCodes)
            .values(values)
            .onConflictDoNothing()
            .returning({ id: redemptionCodes.id })
          created += rows.length
        }
        if (created !== input.codeCount) throw new TypeError('Failed to generate unique codes')
        await appendAuditLog(
          actor,
          {
            action: 'redemptionCodeBatch.create',
            targetType: 'redemptionCodeBatch',
            targetId: batch.id,
            metadata: {
              name,
              purpose: input.purpose,
              scope: input.scope,
              durationDays: input.durationDays,
              codeCount: input.codeCount,
              codesExpireAt: input.codesExpireAt.toISOString(),
            },
          },
          tx,
        )
        return batch.id
      })
    },

    async listRedemptionBatches(actor: AdminActor) {
      authorizeRead(actor)
      const redeemed = db
        .select({ batchId: redemptionCodes.batchId, value: count().as('redeemed') })
        .from(redemptionCodes)
        .where(isNotNull(redemptionCodes.redeemedAt))
        .groupBy(redemptionCodes.batchId)
        .as('redeemed')
      return db
        .select({
          batchId: redemptionCodeBatches.id,
          name: redemptionCodeBatches.name,
          purpose: redemptionCodeBatches.purpose,
          scopeType: redemptionCodeBatches.scopeType,
          wordbookName: wordbooks.name,
          durationDays: redemptionCodeBatches.durationDays,
          codeCount: redemptionCodeBatches.codeCount,
          redeemedCount: sql<number>`coalesce(${redeemed.value}, 0)::int`,
          codesExpireAt: redemptionCodeBatches.codesExpireAt,
          createdAt: redemptionCodeBatches.createdAt,
        })
        .from(redemptionCodeBatches)
        .leftJoin(wordbooks, eq(wordbooks.id, redemptionCodeBatches.wordbookId))
        .leftJoin(redeemed, eq(redeemed.batchId, redemptionCodeBatches.id))
        .orderBy(desc(redemptionCodeBatches.createdAt))
    },

    async listBatchCodes(actor: AdminActor, batchId: string) {
      authorizeManage(actor)
      const [batch] = await db
        .select({ name: redemptionCodeBatches.name })
        .from(redemptionCodeBatches)
        .where(eq(redemptionCodeBatches.id, batchId))
        .limit(1)
      if (!batch) throw new WordbookEntitlementError('批次不存在', 'NOT_FOUND')
      const codes = await db
        .select({ code: redemptionCodes.code, redeemedAt: redemptionCodes.redeemedAt })
        .from(redemptionCodes)
        .where(eq(redemptionCodes.batchId, batchId))
        .orderBy(redemptionCodes.code)
      // Exported codes leave the system as bearer secrets, so each export is audited.
      await appendAuditLog(actor, {
        action: 'redemptionCodeBatch.export',
        targetType: 'redemptionCodeBatch',
        targetId: batchId,
        metadata: { codeCount: codes.length },
      })
      return { name: batch.name, codes }
    },
  }
}

/** Wordbooks an entitlement or code batch can name: every wordbook still in use. */
export async function listEntitlementWordbooks() {
  return db
    .select({ id: wordbooks.id, name: wordbooks.name, accessTier: wordbooks.accessTier })
    .from(wordbooks)
    .where(isNull(wordbooks.archivedAt))
    .orderBy(desc(wordbooks.accessTier), wordbooks.name)
}

/** Irreversible account closure voids the account's entitlements (ADR 0104 §1). */
export function createWordbookEntitlementClosureParticipant(
  now: () => Date = () => new Date(),
): ClosureParticipant {
  return {
    key: 'wordbook-entitlements',
    async finalize({ accountId }) {
      await db.transaction(async (tx) => {
        await tx
          .update(wordbookEntitlements)
          .set({ revokedAt: now(), revokeReason: 'accountClosed' })
          .where(
            and(
              eq(wordbookEntitlements.accountId, accountId),
              isNull(wordbookEntitlements.revokedAt),
            ),
          )
        await tx.delete(redemptionFailures).where(eq(redemptionFailures.accountId, accountId))
      })
    },
  }
}
