import { and, desc, eq, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learningDailyGoalHistory } from '@/db/schema/learning-daily-goal-history'
import {
  learningBuddyCatalog,
  learningBuddyFormUnlocks,
  learningBuddyOwnership,
  learningBuddyRedemptions,
  learningBuddySelections,
  learningDailyGoals,
  learningRewardTransactions,
} from '@/db/schema/learning-rewards'
import type { DbTransaction } from '@/modules/audit/service'
import { hasPublishedBuddyAssetBundle } from '@/modules/buddy-assets/registry'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { LearningFactsError } from '@/modules/learning-facts/domain'
import {
  lockRewardAccount,
  synchronizeBuddyFormUnlocks,
} from '@/modules/learning-rewards/buddy-form-repository'
import { readBuddyNames } from '@/modules/learning-rewards/buddy-names'
import {
  type BuddyProgression,
  projectAccountLevel,
} from '@/modules/learning-rewards/buddy-progression'
import {
  basicBuddyFormId,
  buddyDefinitions,
  defaultBuddyId,
  findBuddy,
  findFreeBuddy,
  findPaidBuddy,
} from '@/modules/learning-rewards/buddy-registry'
import { readBuddyProgression } from '@/modules/learning-rewards/progression-repository'
import {
  readBadges,
  readDailyRewardProgress,
  readLearnedWordCount,
  readPracticeDays,
  readRewardSnapshot,
} from '@/modules/learning-rewards/repository'
import { readTodaySummary } from '@/modules/learning-rewards/today-summary'
import { lockBadgeConfiguration, readBadgeCatalog } from './badge-catalog-repository'
import { grantBadge } from './badge-grants'
import { readGoalPlan } from './goal-plan-repository'
import { createGoalPlanService } from './goal-plan-service'
import { createPracticeClockService } from './practice-clock-service'
import { mutateReward } from './reward-mutations'

const accountSchema = z.uuid()
const goalSchema = z.number().int().min(1).max(100).nullable()
const keySchema = z.string().trim().min(8).max(160)

function valid<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new LearningFactsError('请求内容无效', 'INVALID_INPUT')
  return parsed.data
}

function cursorEncode(date: Date, id: string) {
  return Buffer.from(JSON.stringify([date.toISOString(), id])).toString('base64url')
}

function cursorDecode(cursor: string): { date: Date; id: string } {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      typeof value[0] !== 'string' ||
      typeof value[1] !== 'string'
    )
      throw new Error('invalid')
    const date = new Date(value[0])
    if (Number.isNaN(date.getTime()) || !z.uuid().safeParse(value[1]).success)
      throw new Error('invalid')
    return { date, id: value[1] }
  } catch {
    throw new LearningFactsError('分页游标无效', 'INVALID_INPUT')
  }
}

async function buddyState(tx: DbTransaction | typeof db, accountId: string) {
  const [owned, [selection]] = await Promise.all([
    tx
      .select({
        buddyId: learningBuddyOwnership.buddyId,
        acquiredAt: learningBuddyOwnership.acquiredAt,
        selectedFormId: learningBuddyOwnership.selectedFormId,
      })
      .from(learningBuddyOwnership)
      .where(eq(learningBuddyOwnership.accountId, accountId))
      .orderBy(learningBuddyOwnership.buddyId),
    tx
      .select({ currentBuddyId: learningBuddySelections.currentBuddyId })
      .from(learningBuddySelections)
      .where(eq(learningBuddySelections.accountId, accountId))
      .limit(1),
  ])
  const registered = owned.filter((item) => Boolean(findBuddy(item.buddyId)))
  const current = selection?.currentBuddyId ?? null
  // A selection may still point at a buddy removed from the registry; fall back to one still owned.
  return {
    currentBuddyId:
      current === null || findBuddy(current) ? current : (registered[0]?.buddyId ?? null),
    owned: registered,
  }
}

export function createLearningRewardsService(input: {
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  now?: () => Date
  buddyProgression?: BuddyProgression
  isBuddyFormAvailable?: (buddyId: string, formId: string) => boolean
}) {
  const now = input.now ?? (() => new Date())
  const readProgression = (tx: DbTransaction) => input.buddyProgression ?? readBuddyProgression(tx)
  const isAvailable = input.isBuddyFormAvailable ?? hasPublishedBuddyAssetBundle
  async function synchronize(tx: DbTransaction, accountId: string) {
    return synchronizeBuddyFormUnlocks(tx, accountId, await readProgression(tx), now())
  }
  async function formsState(tx: DbTransaction, accountId: string, buddyId: string) {
    const progression = await readProgression(tx)
    const accountLevel = await synchronizeBuddyFormUnlocks(tx, accountId, progression, now())
    const [owned] = await tx
      .select()
      .from(learningBuddyOwnership)
      .where(
        and(
          eq(learningBuddyOwnership.accountId, accountId),
          eq(learningBuddyOwnership.buddyId, buddyId),
        ),
      )
      .limit(1)
    if (!owned || !findBuddy(buddyId))
      throw new LearningFactsError('尚未拥有该伙伴', 'BUDDY_NOT_OWNED')
    const unlocks = await tx
      .select()
      .from(learningBuddyFormUnlocks)
      .where(
        and(
          eq(learningBuddyFormUnlocks.accountId, accountId),
          eq(learningBuddyFormUnlocks.buddyId, buddyId),
        ),
      )
    const byId = new Map(unlocks.map((row) => [row.formId, row]))
    const names = await readBuddyNames(tx)
    return {
      buddyId,
      accountLevel,
      selectedFormId: owned.selectedFormId,
      forms: [
        {
          formId: basicBuddyFormId,
          name: names.form(buddyId, basicBuddyFormId),
          requiredLevel: null,
          unlocked: true,
          unlockedAt: owned.acquiredAt,
          available: isAvailable(buddyId, basicBuddyFormId),
        },
        ...progression.forms
          .filter((form) => form.buddyId === buddyId)
          .map((form) => ({
            formId: form.formId,
            name: names.form(buddyId, form.formId),
            requiredLevel: form.requiredLevel,
            unlocked: byId.has(form.formId),
            unlockedAt: byId.get(form.formId)?.unlockedAt ?? null,
            available: isAvailable(buddyId, form.formId),
          })),
      ],
    }
  }
  async function account(rawId: unknown) {
    const id = valid(accountSchema, rawId)
    await input.learnerIdentity.requireCapability(id, 'ordinaryAccess')
    return id
  }
  return {
    ...createGoalPlanService(input),
    ...createPracticeClockService(input),
    async getRewards(rawId: unknown) {
      const id = await account(rawId)
      const at = now()
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, id)
        const progression = await readProgression(tx)
        await synchronizeBuddyFormUnlocks(tx, id, progression, at)
        await lockBadgeConfiguration(tx, 'read')
        const [snapshot, practiceDays, badges, learnedWordCount, badgeDefinitions] =
          await Promise.all([
            readRewardSnapshot(tx, id, at),
            readPracticeDays(tx, id, at),
            readBadges(tx, id),
            readLearnedWordCount(tx, id),
            readBadgeCatalog(tx),
          ])
        return {
          ...snapshot,
          goalPlan: await readGoalPlan(tx, id, at),
          level: projectAccountLevel(progression, snapshot.xpTotal),
          practiceDays,
          badges,
          learnedWordCount,
          badgeDefinitions: badgeDefinitions.filter(
            (definition) =>
              definition.enabled || badges.some((badge) => badge.badgeId === definition.id),
          ),
        }
      })
    },
    async getToday(rawId: unknown) {
      const id = await account(rawId)
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, id)
        const at = now()
        return { ...(await readTodaySummary(tx, id, at)), goalPlan: await readGoalPlan(tx, id, at) }
      })
    },
    async setDailyGoal(rawId: unknown, rawGoal: unknown, rawKey: unknown) {
      const accountId = await account(rawId)
      const goal = valid(goalSchema, rawGoal)
      const key = valid(keySchema, rawKey)
      const at = now()
      return mutateReward({
        accountId,
        command: 'setDailyGoal',
        key,
        payload: { goal },
        now: at,
        run: async (tx, replay) => {
          const changedAt = now()
          if (!replay) {
            const plan = await readGoalPlan(tx, accountId, changedAt)
            if (plan.mode === 'threePart')
              throw new LearningFactsError('请使用三项目标接口修改目标', 'INVALID_INPUT')
            await tx.insert(learningDailyGoalHistory).values({
              accountId,
              questionCount: goal,
              changedAt,
            })
            if (goal === null)
              await tx.delete(learningDailyGoals).where(eq(learningDailyGoals.accountId, accountId))
            else
              await tx
                .insert(learningDailyGoals)
                .values({ accountId, questionCount: goal, updatedAt: changedAt })
                .onConflictDoUpdate({
                  target: learningDailyGoals.accountId,
                  set: { questionCount: goal, updatedAt: changedAt },
                })
          }
          return { daily: await readDailyRewardProgress(tx, accountId, changedAt) }
        },
      })
    },
    async listTransactions(rawId: unknown, rawLimit: unknown, rawCursor: unknown) {
      const accountId = await account(rawId)
      const limit = valid(z.coerce.number().int().min(1).max(50), rawLimit ?? 20)
      const cursor =
        rawCursor === undefined ? null : cursorDecode(valid(z.string().min(1), rawCursor))
      const rows = await db
        .select()
        .from(learningRewardTransactions)
        .where(
          and(
            eq(learningRewardTransactions.accountId, accountId),
            cursor
              ? or(
                  lt(learningRewardTransactions.occurredAt, cursor.date),
                  and(
                    eq(learningRewardTransactions.occurredAt, cursor.date),
                    lt(learningRewardTransactions.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(learningRewardTransactions.occurredAt), desc(learningRewardTransactions.id))
        .limit(limit + 1)
      const items = rows.slice(0, limit).map((row) => ({
        transactionId: row.id,
        unit: row.unit,
        amount: row.amount,
        reason: row.reason,
        source: { type: row.sourceType, id: row.sourceId },
        occurredAt: row.occurredAt,
      }))
      const last = rows[limit - 1]
      return {
        items,
        nextCursor: rows.length > limit && last ? cursorEncode(last.occurredAt, last.id) : null,
      }
    },
    async listBuddies(rawId: unknown) {
      await account(rawId)
      const progression = await db.transaction(async (tx) => readProgression(tx))
      const [rows, names] = await Promise.all([
        db.select().from(learningBuddyCatalog),
        readBuddyNames(db),
      ])
      const byId = new Map(rows.map((row) => [row.buddyId, row]))
      return buddyDefinitions.map((buddy) => {
        const row = byId.get(buddy.id)
        return {
          id: buddy.id,
          name: names.buddy(buddy.id),
          kind: buddy.kind,
          acquisition: buddy.acquisition,
          pricePoints:
            buddy.acquisition === 'free' ? 0 : (row?.pricePoints ?? buddy.initialPricePoints),
          available: buddy.acquisition === 'free' ? true : (row?.enabled ?? true),
          forms: [
            {
              formId: basicBuddyFormId,
              name: names.form(buddy.id, basicBuddyFormId),
              requiredLevel: null,
            },
            ...progression.forms
              .filter((form) => form.buddyId === buddy.id)
              .map((form) => ({
                formId: form.formId,
                name: names.form(buddy.id, form.formId),
                requiredLevel: form.requiredLevel,
              })),
          ],
        }
      })
    },
    async getBuddies(rawId: unknown) {
      const id = await account(rawId)
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, id)
        await synchronize(tx, id)
        return buddyState(tx, id)
      })
    },
    async claimFreeBuddy(rawId: unknown, rawBuddyId: unknown, rawKey: unknown) {
      const accountId = await account(rawId)
      const buddyId = valid(z.string().trim().min(1).max(100), rawBuddyId ?? defaultBuddyId)
      if (!findFreeBuddy(buddyId)) {
        throw new LearningFactsError('伙伴不可免费领取', 'BUDDY_NOT_AVAILABLE')
      }
      return mutateReward({
        accountId,
        command: 'claimFreeBuddy',
        key: valid(keySchema, rawKey),
        payload: { buddyId },
        now: now(),
        run: async (tx) => {
          const at = now()
          await tx
            .insert(learningBuddyOwnership)
            .values({ accountId, buddyId, acquisition: 'free', acquiredAt: at })
            .onConflictDoNothing()
          await tx
            .insert(learningBuddySelections)
            .values({ accountId, currentBuddyId: buddyId, updatedAt: at })
            .onConflictDoNothing()
          await synchronize(tx, accountId)
          return { buddies: await buddyState(tx, accountId) }
        },
      })
    },
    async selectBuddy(rawId: unknown, rawBuddyId: unknown, rawKey: unknown) {
      const accountId = await account(rawId)
      const buddyId = valid(z.string().trim().min(1).max(100), rawBuddyId)
      if (!findBuddy(buddyId)) throw new LearningFactsError('尚未拥有该伙伴', 'BUDDY_NOT_OWNED')
      return mutateReward({
        accountId,
        command: 'selectBuddy',
        key: valid(keySchema, rawKey),
        payload: { buddyId },
        now: now(),
        run: async (tx, replay) => {
          const [owned] = await tx
            .select({ buddyId: learningBuddyOwnership.buddyId })
            .from(learningBuddyOwnership)
            .where(
              and(
                eq(learningBuddyOwnership.accountId, accountId),
                eq(learningBuddyOwnership.buddyId, buddyId),
              ),
            )
            .limit(1)
          if (!owned) throw new LearningFactsError('尚未拥有该伙伴', 'BUDDY_NOT_OWNED')
          if (!replay) {
            await tx
              .insert(learningBuddySelections)
              .values({ accountId, currentBuddyId: buddyId, updatedAt: now() })
              .onConflictDoUpdate({
                target: learningBuddySelections.accountId,
                set: { currentBuddyId: buddyId, updatedAt: now() },
              })
          }
          await synchronize(tx, accountId)
          return { buddies: await buddyState(tx, accountId) }
        },
      })
    },
    async getBuddyForms(rawId: unknown, rawBuddyId: unknown) {
      const accountId = await account(rawId)
      const buddyId = valid(z.string().regex(/^[a-z0-9-]+$/), rawBuddyId)
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, accountId)
        return formsState(tx, accountId, buddyId)
      })
    },
    async selectBuddyForm(
      rawId: unknown,
      rawBuddyId: unknown,
      rawFormId: unknown,
      rawKey: unknown,
    ) {
      const accountId = await account(rawId)
      const buddyId = valid(z.string().regex(/^[a-z0-9-]+$/), rawBuddyId)
      const formId = valid(z.string().regex(/^[a-z0-9-]+$/), rawFormId)
      return mutateReward({
        accountId,
        command: 'selectBuddyForm',
        key: valid(keySchema, rawKey),
        payload: { buddyId, formId },
        now: now(),
        run: async (tx, replay) => {
          const state = await formsState(tx, accountId, buddyId)
          if (!replay) {
            const form = state.forms.find((item) => item.formId === formId)
            if (!form?.available)
              throw new LearningFactsError('伙伴形态不可用', 'BUDDY_FORM_NOT_AVAILABLE')
            if (!form.unlocked)
              throw new LearningFactsError('伙伴形态尚未解锁', 'BUDDY_FORM_LOCKED')
            await tx
              .update(learningBuddyOwnership)
              .set({ selectedFormId: formId })
              .where(
                and(
                  eq(learningBuddyOwnership.accountId, accountId),
                  eq(learningBuddyOwnership.buddyId, buddyId),
                ),
              )
          }
          return formsState(tx, accountId, buddyId)
        },
      })
    },
    async redeemBuddy(rawId: unknown, rawBuddyId: unknown, rawKey: unknown) {
      const accountId = await account(rawId)
      const buddyId = valid(z.string().trim().min(1).max(100), rawBuddyId)
      const key = valid(keySchema, rawKey)
      const definition = findPaidBuddy(buddyId)
      if (!definition) throw new LearningFactsError('伙伴不可兑换', 'BUDDY_NOT_AVAILABLE')
      return mutateReward({
        accountId,
        command: 'redeemBuddy',
        key,
        payload: { buddyId },
        now: now(),
        run: async (tx, replay) => {
          const [[existing], [sameKey], [catalog], [owned]] = await Promise.all([
            tx
              .select()
              .from(learningBuddyRedemptions)
              .where(
                and(
                  eq(learningBuddyRedemptions.accountId, accountId),
                  eq(learningBuddyRedemptions.buddyId, buddyId),
                ),
              )
              .limit(1),
            tx
              .select({ buddyId: learningBuddyRedemptions.buddyId })
              .from(learningBuddyRedemptions)
              .where(
                and(
                  eq(learningBuddyRedemptions.accountId, accountId),
                  eq(learningBuddyRedemptions.idempotencyKey, key),
                ),
              )
              .limit(1),
            tx
              .select()
              .from(learningBuddyCatalog)
              .where(eq(learningBuddyCatalog.buddyId, buddyId))
              .limit(1),
            tx
              .select({ buddyId: learningBuddyOwnership.buddyId })
              .from(learningBuddyOwnership)
              .where(
                and(
                  eq(learningBuddyOwnership.accountId, accountId),
                  eq(learningBuddyOwnership.buddyId, buddyId),
                ),
              )
              .limit(1),
          ])
          if (sameKey && sameKey.buddyId !== buddyId) {
            throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
          }
          // Legacy second-key successes retain validated command replays; the
          // original redemption key also survives the command record's expiry.
          if ((owned || existing) && !replay && existing?.idempotencyKey !== key) {
            throw new LearningFactsError('已经拥有该伙伴', 'BUDDY_ALREADY_OWNED')
          }
          let redemption = existing
          const badgesGranted: string[] = []
          if (!redemption) {
            if (catalog && !catalog.enabled) {
              throw new LearningFactsError('伙伴不可兑换', 'BUDDY_NOT_AVAILABLE')
            }
            const pricePoints = catalog?.pricePoints ?? definition.initialPricePoints
            const balance = (await readRewardSnapshot(tx, accountId, now())).pointsBalance
            if (balance < pricePoints)
              throw new LearningFactsError('积分不足', 'INSUFFICIENT_POINTS')
            const at = now()
            const [created] = await tx
              .insert(learningBuddyRedemptions)
              .values({
                accountId,
                buddyId,
                pointsSpent: pricePoints,
                idempotencyKey: key,
                redeemedAt: at,
              })
              .returning()
            if (!created) throw new TypeError('Failed to create buddy redemption')
            redemption = created
            await tx.insert(learningRewardTransactions).values({
              accountId,
              unit: 'points',
              amount: -pricePoints,
              reason: 'buddyRedemption',
              sourceType: 'pointRedemption',
              sourceId: created.id,
              occurredAt: at,
            })
            await tx
              .insert(learningBuddyOwnership)
              .values({ accountId, buddyId, acquisition: 'points', acquiredAt: at })
              .onConflictDoNothing()
            await tx
              .insert(learningBuddySelections)
              .values({ accountId, currentBuddyId: buddyId, updatedAt: at })
              .onConflictDoNothing()
            if (await grantBadge(tx, accountId, 'firstBuddyRedemption', at)) {
              badgesGranted.push('firstBuddyRedemption')
            }
          }
          await synchronize(tx, accountId)
          return {
            redemption: {
              redemptionId: redemption.id,
              buddyId: redemption.buddyId,
              pointsSpent: redemption.pointsSpent,
              redeemedAt: redemption.redeemedAt,
            },
            buddies: await buddyState(tx, accountId),
            pointsBalance: (await readRewardSnapshot(tx, accountId, now())).pointsBalance,
            badgesGranted,
          }
        },
      })
    },
  }
}
