import { randomUUID } from 'node:crypto'
import type { LearnerAvatarRepository } from '@/modules/learner-identity/avatar-repository'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type {
  LearnerAccessPrincipal,
  LearnerAdminActor,
  LearnerIdentityService,
  LearnerProfile,
} from '@/modules/learner-identity/contracts'
import { digestClientCredential } from '@/modules/learner-identity/credentials'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import {
  assertLearnerAdminPermission,
  clientIdempotencyLifetimeMs,
  learnerRecordRetentionMs,
  normalizeAdminReason,
} from '@/modules/learner-identity/service'
import {
  getObjectStorageProvider,
  getResourceStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'
import { avatarUploadLimitParameter } from '@/modules/system-parameters/registry'

export const learnerAvatarDailyUploadLimit = avatarUploadLimitParameter.defaultValue
export const learnerAvatarClosureParticipantKey = 'learner-avatars'

const uploadWindowMs = 24 * 60 * 60_000
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type LearnerAvatarImage = { bytes: Uint8Array; mimeType: 'image/webp' }

export interface LearnerAvatarService {
  uploadAvatar(input: {
    principal: LearnerAccessPrincipal
    bytes: Uint8Array
    idempotencyKey: string
    requestId?: string
  }): Promise<LearnerProfile>
  readAvatar(avatarId: string): Promise<LearnerAvatarImage>
  resetAvatar(accountId: string, reason: string, actor: LearnerAdminActor): Promise<void>
}

type LearnerAvatarServiceDependencies = {
  identity: LearnerIdentityService
  repository: LearnerAvatarRepository
  storage?: ObjectStorageProvider
  credentialKey: string
  processImage: (bytes: Uint8Array) => Promise<Uint8Array>
  uploadsEnabled: boolean
  dailyUploadLimit?: number
  getDailyUploadLimit?: () => Promise<number>
  now?: () => Date
  newAvatarId?: () => string
}

export function learnerAvatarObjectKey(avatarId: string): string {
  return `learner-avatars/${avatarId}.webp`
}

function storageUnavailable(): LearnerIdentityError {
  return new LearnerIdentityError('头像服务暂时不可用', 'AVATAR_STORAGE_UNAVAILABLE')
}

async function deleteStoredObject(
  storage: ObjectStorageProvider,
  avatar: { objectKey: string; sha256: string },
): Promise<void> {
  try {
    await storage.deleteIfMatch({
      bucketRole: 'media',
      objectKey: avatar.objectKey,
      expectedSha256: avatar.sha256,
    })
  } catch (error) {
    if (error instanceof ObjectStorageError && error.category === 'not_found') return
    throw error
  }
}

function storedAvatarStorage(avatar: { storageBackend: string }, injected?: ObjectStorageProvider) {
  return injected ?? getObjectStorageProvider(avatar.storageBackend)
}

export function createLearnerAvatarService(
  dependencies: LearnerAvatarServiceDependencies,
): LearnerAvatarService {
  const now = dependencies.now ?? (() => new Date())
  const newAvatarId = dependencies.newAvatarId ?? randomUUID

  return {
    async uploadAvatar(input) {
      if (!dependencies.uploadsEnabled || input.principal.session.channel !== 'wechat') {
        throw new LearnerIdentityError('当前不支持上传头像', 'AVATAR_UPLOAD_NOT_AVAILABLE')
      }
      // Rejects stale, revoked or restricted sessions before any work is done.
      await dependencies.identity.getProfile(input.principal)
      const accountId = input.principal.account.id
      const keyDigest = digestClientCredential(
        `avatar-key\0${input.idempotencyKey}`,
        dependencies.credentialKey,
      )
      const requestDigest = digestClientCredential(
        `avatar-upload\0${sha256Bytes(input.bytes)}`,
        dependencies.credentialKey,
      )
      const previousDigest = await dependencies.repository.findUploadRequestDigest(
        accountId,
        keyDigest,
      )
      if (previousDigest !== null) {
        if (previousDigest !== requestDigest) {
          throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
        }
        return dependencies.identity.getProfile(input.principal)
      }

      const uploadedAt = now()
      const uploadLimit = dependencies.getDailyUploadLimit
        ? await dependencies.getDailyUploadLimit()
        : (dependencies.dailyUploadLimit ?? learnerAvatarDailyUploadLimit)
      const uploadWindowStart = new Date(uploadedAt.getTime() - uploadWindowMs)
      if (
        (await dependencies.repository.countUploadsSince(accountId, uploadWindowStart)) >=
        uploadLimit
      ) {
        throw new LearnerIdentityError('今天上传头像的次数已用完', 'AVATAR_RATE_LIMITED')
      }

      const image = await dependencies.processImage(input.bytes)
      const avatarId = newAvatarId()
      const objectKey = learnerAvatarObjectKey(avatarId)
      let stored: { sha256: string; byteSize: number; storageBackend: string }
      let storage: ObjectStorageProvider
      try {
        storage = dependencies.storage ?? (await getResourceStorageProvider('learner_avatar'))
        stored = await storage.putImmutable({
          bucketRole: 'media',
          objectKey,
          bytes: image,
          mimeType: 'image/webp',
        })
      } catch {
        throw storageUnavailable()
      }

      let result: Awaited<ReturnType<LearnerAvatarRepository['commitUpload']>>
      try {
        result = await dependencies.repository.commitUpload({
          accountId,
          avatar: {
            id: avatarId,
            objectKey,
            sha256: stored.sha256,
            byteSize: stored.byteSize,
            storageBackend: stored.storageBackend,
          },
          idempotencyKeyDigest: keyDigest,
          requestDigest,
          idempotencyExpiresAt: new Date(uploadedAt.getTime() + clientIdempotencyLifetimeMs),
          uploadLimit,
          uploadWindowStart,
          uploadedAt,
          event: {
            accountId,
            actor: 'learner',
            action: 'learner.profile.avatar_uploaded',
            sessionId: input.principal.session.id,
            requestId: input.requestId,
            occurredAt: uploadedAt,
            retainUntil: new Date(uploadedAt.getTime() + learnerRecordRetentionMs),
          },
        })
      } catch (error) {
        await deleteStoredObject(storage, { objectKey, ...stored }).catch(() => {})
        throw error
      }
      if (result !== 'committed') {
        // Nothing references the new object, so it never becomes reachable.
        await deleteStoredObject(storage, { objectKey, ...stored }).catch(() => {})
      }
      if (result === 'idempotencyConflict') {
        throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
      }
      if (result === 'rateLimited') {
        throw new LearnerIdentityError('今天上传头像的次数已用完', 'AVATAR_RATE_LIMITED')
      }
      // A replay returns the current profile; an account that changed state fails here instead.
      return dependencies.identity.getProfile(input.principal)
    },

    async readAvatar(avatarId) {
      if (!uuidPattern.test(avatarId)) {
        throw new LearnerIdentityError('头像不存在', 'AVATAR_NOT_FOUND')
      }
      const avatar = await dependencies.repository.findCurrentAvatar(avatarId)
      if (!avatar) throw new LearnerIdentityError('头像不存在', 'AVATAR_NOT_FOUND')
      try {
        const object = await storedAvatarStorage(avatar, dependencies.storage).getObject({
          bucketRole: 'media',
          objectKey: avatar.objectKey,
          expectedSha256: avatar.sha256,
        })
        if (object.mimeType !== 'image/webp') throw storageUnavailable()
        return { bytes: object.bytes, mimeType: 'image/webp' }
      } catch (error) {
        if (error instanceof ObjectStorageError && error.category === 'not_found') {
          throw new LearnerIdentityError('头像不存在', 'AVATAR_NOT_FOUND')
        }
        if (error instanceof LearnerIdentityError) throw error
        throw storageUnavailable()
      }
    },

    async resetAvatar(accountId, reason, actor) {
      assertLearnerAdminPermission(actor, 'manage')
      const internalReason = normalizeAdminReason(reason)
      const resetAt = now()
      const avatarId = await dependencies.repository.resetToPreset({
        accountId,
        resetAt,
        event: {
          accountId,
          actor: 'admin',
          actorAdminUserId: actor.adminUserId,
          action: 'learner.profile.avatar_reset',
          internalReason,
          requestId: actor.requestId,
          occurredAt: resetAt,
          retainUntil: new Date(resetAt.getTime() + learnerRecordRetentionMs),
        },
      })
      if (!avatarId) {
        throw new LearnerIdentityError('该学习者当前使用默认头像', 'INVALID_STATE')
      }
    },
  }
}

/** Deletes the objects of replaced or reset avatars by exact key and SHA-256. */
export async function purgeSupersededLearnerAvatars(input: {
  repository: LearnerAvatarRepository
  storage?: ObjectStorageProvider
  now?: () => Date
  limit?: number
}): Promise<number> {
  const now = input.now ?? (() => new Date())
  const candidates = await input.repository.listPurgeable(input.limit ?? 500)
  let deleted = 0
  for (const avatar of candidates) {
    await deleteStoredObject(storedAvatarStorage(avatar, input.storage), avatar)
    await input.repository.markObjectDeleted(avatar.id, now())
    deleted += 1
  }
  return deleted
}

/** Removes every avatar object and record of a closing account (ADR 0026, ADR 0076). */
export function createLearnerAvatarClosureParticipant(input: {
  repository: LearnerAvatarRepository
  storage?: ObjectStorageProvider
  now?: () => Date
}): ClosureParticipant {
  const now = input.now ?? (() => new Date())
  return {
    key: learnerAvatarClosureParticipantKey,
    async finalize({ accountId }) {
      const remaining = await input.repository.detachForClosure(accountId, now())
      for (const avatar of remaining) {
        await deleteStoredObject(storedAvatarStorage(avatar, input.storage), avatar)
        await input.repository.markObjectDeleted(avatar.id, now())
      }
      await input.repository.deleteAccountAvatars(accountId)
    },
  }
}
