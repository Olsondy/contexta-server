import { and, asc, count, eq, gte, isNotNull, isNull, ne } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  learnerAccounts,
  learnerCustomAvatars,
  learnerIdempotencyKeys,
  learnerIdentityEvents,
  learnerProfiles,
} from '@/db/schema/learner-identity'
import { eventValues, type LearnerEventInput } from '@/modules/learner-identity/repository'

export const learnerAvatarUploadOperation = 'profile.avatar.upload'

export type StoredLearnerAvatarObject = {
  id: string
  objectKey: string
  sha256: string
  storageBackend: string
}

export type CommitAvatarUploadResult =
  | 'committed'
  | 'replayed'
  | 'idempotencyConflict'
  | 'rateLimited'
  | 'accountUnavailable'

export interface LearnerAvatarRepository {
  findUploadRequestDigest(accountId: string, keyDigest: string): Promise<string | null>
  countUploadsSince(accountId: string, since: Date): Promise<number>
  commitUpload(input: {
    accountId: string
    avatar: StoredLearnerAvatarObject & { byteSize: number }
    idempotencyKeyDigest: string
    requestDigest: string
    idempotencyExpiresAt: Date
    uploadLimit: number
    uploadWindowStart: Date
    uploadedAt: Date
    event: LearnerEventInput
  }): Promise<CommitAvatarUploadResult>
  /** The avatar an account currently shows; replaced ones and closed accounts resolve to null. */
  findCurrentAvatar(avatarId: string): Promise<StoredLearnerAvatarObject | null>
  /** Returns the avatar that stopped being current, or null when the preset was already shown. */
  resetToPreset(input: {
    accountId: string
    resetAt: Date
    event: LearnerEventInput
  }): Promise<string | null>
  listPurgeable(limit: number): Promise<StoredLearnerAvatarObject[]>
  markObjectDeleted(avatarId: string, deletedAt: Date): Promise<void>
  /** Detaches every avatar of a closing account and returns those whose objects still exist. */
  detachForClosure(accountId: string, detachedAt: Date): Promise<StoredLearnerAvatarObject[]>
  deleteAccountAvatars(accountId: string): Promise<void>
}

class UploadRejected extends Error {
  constructor(readonly result: Exclude<CommitAvatarUploadResult, 'committed'>) {
    super(result)
  }
}

const objectColumns = {
  id: learnerCustomAvatars.id,
  objectKey: learnerCustomAvatars.objectKey,
  sha256: learnerCustomAvatars.sha256,
  storageBackend: learnerCustomAvatars.storageBackend,
}

export function createDrizzleLearnerAvatarRepository(): LearnerAvatarRepository {
  return {
    async findUploadRequestDigest(accountId, keyDigest) {
      const [row] = await db
        .select({ requestDigest: learnerIdempotencyKeys.requestDigest })
        .from(learnerIdempotencyKeys)
        .where(
          and(
            eq(learnerIdempotencyKeys.accountId, accountId),
            eq(learnerIdempotencyKeys.operation, learnerAvatarUploadOperation),
            eq(learnerIdempotencyKeys.keyDigest, keyDigest),
          ),
        )
        .limit(1)
      return row?.requestDigest ?? null
    },

    async countUploadsSince(accountId, since) {
      const [row] = await db
        .select({ total: count() })
        .from(learnerCustomAvatars)
        .where(
          and(
            eq(learnerCustomAvatars.accountId, accountId),
            gte(learnerCustomAvatars.createdAt, since),
          ),
        )
      return row?.total ?? 0
    },

    async commitUpload(input) {
      try {
        return await db.transaction(async (tx) => {
          const [account] = await tx
            .select({ status: learnerAccounts.status })
            .from(learnerAccounts)
            .where(eq(learnerAccounts.id, input.accountId))
            .limit(1)
            .for('update')
          if (account?.status !== 'active') throw new UploadRejected('accountUnavailable')

          const [idempotencyKey] = await tx
            .insert(learnerIdempotencyKeys)
            .values({
              accountId: input.accountId,
              operation: learnerAvatarUploadOperation,
              keyDigest: input.idempotencyKeyDigest,
              requestDigest: input.requestDigest,
              createdAt: input.uploadedAt,
              expiresAt: input.idempotencyExpiresAt,
            })
            .onConflictDoNothing()
            .returning({ id: learnerIdempotencyKeys.id })
          if (!idempotencyKey) {
            const [existing] = await tx
              .select({ requestDigest: learnerIdempotencyKeys.requestDigest })
              .from(learnerIdempotencyKeys)
              .where(
                and(
                  eq(learnerIdempotencyKeys.accountId, input.accountId),
                  eq(learnerIdempotencyKeys.operation, learnerAvatarUploadOperation),
                  eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                ),
              )
              .limit(1)
            throw new UploadRejected(
              existing?.requestDigest === input.requestDigest ? 'replayed' : 'idempotencyConflict',
            )
          }

          const [uploads] = await tx
            .select({ total: count() })
            .from(learnerCustomAvatars)
            .where(
              and(
                eq(learnerCustomAvatars.accountId, input.accountId),
                gte(learnerCustomAvatars.createdAt, input.uploadWindowStart),
              ),
            )
          if ((uploads?.total ?? 0) >= input.uploadLimit) throw new UploadRejected('rateLimited')

          await tx.insert(learnerCustomAvatars).values({
            id: input.avatar.id,
            accountId: input.accountId,
            objectKey: input.avatar.objectKey,
            storageBackend: input.avatar.storageBackend,
            sha256: input.avatar.sha256,
            byteSize: input.avatar.byteSize,
            createdAt: input.uploadedAt,
          })
          await tx
            .update(learnerCustomAvatars)
            .set({ supersededAt: input.uploadedAt })
            .where(
              and(
                eq(learnerCustomAvatars.accountId, input.accountId),
                isNull(learnerCustomAvatars.supersededAt),
                ne(learnerCustomAvatars.id, input.avatar.id),
              ),
            )
          const [profile] = await tx
            .update(learnerProfiles)
            .set({ customAvatarId: input.avatar.id, updatedAt: input.uploadedAt })
            .where(eq(learnerProfiles.accountId, input.accountId))
            .returning({ accountId: learnerProfiles.accountId })
          if (!profile) throw new UploadRejected('accountUnavailable')
          await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
          return 'committed' as const
        })
      } catch (error) {
        if (error instanceof UploadRejected) return error.result
        throw error
      }
    },

    async findCurrentAvatar(avatarId) {
      const [row] = await db
        .select(objectColumns)
        .from(learnerCustomAvatars)
        .innerJoin(
          learnerProfiles,
          and(
            eq(learnerProfiles.accountId, learnerCustomAvatars.accountId),
            eq(learnerProfiles.customAvatarId, learnerCustomAvatars.id),
          ),
        )
        .innerJoin(learnerAccounts, eq(learnerAccounts.id, learnerCustomAvatars.accountId))
        .where(
          and(
            eq(learnerCustomAvatars.id, avatarId),
            isNull(learnerCustomAvatars.supersededAt),
            ne(learnerAccounts.status, 'closed'),
          ),
        )
        .limit(1)
      return row ?? null
    },

    async resetToPreset(input) {
      return db.transaction(async (tx) => {
        const [profile] = await tx
          .select({ customAvatarId: learnerProfiles.customAvatarId })
          .from(learnerProfiles)
          .where(eq(learnerProfiles.accountId, input.accountId))
          .limit(1)
          .for('update')
        const avatarId = profile?.customAvatarId
        if (!avatarId) return null
        await tx
          .update(learnerProfiles)
          .set({ customAvatarId: null, updatedAt: input.resetAt })
          .where(eq(learnerProfiles.accountId, input.accountId))
        await tx
          .update(learnerCustomAvatars)
          .set({ supersededAt: input.resetAt })
          .where(
            and(eq(learnerCustomAvatars.id, avatarId), isNull(learnerCustomAvatars.supersededAt)),
          )
        await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
        return avatarId
      })
    },

    async listPurgeable(limit) {
      return db
        .select(objectColumns)
        .from(learnerCustomAvatars)
        .where(
          and(
            isNotNull(learnerCustomAvatars.supersededAt),
            isNull(learnerCustomAvatars.objectDeletedAt),
          ),
        )
        .orderBy(asc(learnerCustomAvatars.supersededAt))
        .limit(limit)
    },

    async markObjectDeleted(avatarId, deletedAt) {
      await db
        .update(learnerCustomAvatars)
        .set({ objectDeletedAt: deletedAt })
        .where(
          and(eq(learnerCustomAvatars.id, avatarId), isNull(learnerCustomAvatars.objectDeletedAt)),
        )
    },

    async detachForClosure(accountId, detachedAt) {
      return db.transaction(async (tx) => {
        await tx
          .update(learnerProfiles)
          .set({ customAvatarId: null, updatedAt: detachedAt })
          .where(
            and(
              eq(learnerProfiles.accountId, accountId),
              isNotNull(learnerProfiles.customAvatarId),
            ),
          )
        await tx
          .update(learnerCustomAvatars)
          .set({ supersededAt: detachedAt })
          .where(
            and(
              eq(learnerCustomAvatars.accountId, accountId),
              isNull(learnerCustomAvatars.supersededAt),
            ),
          )
        return tx
          .select(objectColumns)
          .from(learnerCustomAvatars)
          .where(
            and(
              eq(learnerCustomAvatars.accountId, accountId),
              isNull(learnerCustomAvatars.objectDeletedAt),
            ),
          )
      })
    },

    async deleteAccountAvatars(accountId) {
      await db.delete(learnerCustomAvatars).where(eq(learnerCustomAvatars.accountId, accountId))
    },
  }
}
