import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  type ClientIdentityRuntime,
  handleGetLearnerAvatar,
  handleUploadAvatar,
} from '@/modules/client-api/identity-handlers'
import { processLearnerAvatarImage } from '@/modules/learner-identity/avatar-image'
import type {
  LearnerAvatarRepository,
  StoredLearnerAvatarObject,
} from '@/modules/learner-identity/avatar-repository'
import { createLearnerAvatarService } from '@/modules/learner-identity/avatar-service'
import type {
  ClientChannel,
  LearnerAccessPrincipal,
  LearnerAccount,
  LearnerIdentityService,
  LearnerProfile,
} from '@/modules/learner-identity/contracts'
import { learnerAvatarMaxUploadBytes } from '@/modules/learner-identity/profile'
import { FakeObjectStorageProvider } from '@/modules/object-storage'
import { createInMemoryUserAgreementAcceptanceRepository } from '@/modules/user-agreements/memory-repository'
import { createUserAgreementService } from '@/modules/user-agreements/service'

const now = new Date('2026-10-18T00:00:00.000Z')
const account: LearnerAccount = {
  id: 'account-1',
  status: 'active',
  securityVersion: 1,
  nickname: 'Luna·晨星',
  avatarPresetId: 'anonymous-avatar-03',
  customAvatarId: null,
  lastAuthenticatedAt: now,
  suspendedAt: null,
  closurePendingAt: null,
  closedAt: null,
  createdAt: now,
  updatedAt: now,
}

class MemoryAvatarRepository implements LearnerAvatarRepository {
  current: string | null = null
  readonly avatars = new Map<string, StoredLearnerAvatarObject & { superseded: boolean }>()
  readonly keys = new Map<string, string>()

  async findUploadRequestDigest(_accountId: string, keyDigest: string) {
    return this.keys.get(keyDigest) ?? null
  }
  async countUploadsSince() {
    return this.avatars.size
  }
  async commitUpload(input: Parameters<LearnerAvatarRepository['commitUpload']>[0]) {
    const previous = this.keys.get(input.idempotencyKeyDigest)
    if (previous) return previous === input.requestDigest ? 'replayed' : 'idempotencyConflict'
    this.keys.set(input.idempotencyKeyDigest, input.requestDigest)
    for (const avatar of this.avatars.values()) avatar.superseded = true
    this.avatars.set(input.avatar.id, { ...input.avatar, superseded: false })
    this.current = input.avatar.id
    return 'committed' as const
  }
  async findCurrentAvatar(avatarId: string) {
    const avatar = this.avatars.get(avatarId)
    return avatar && !avatar.superseded ? avatar : null
  }
  async resetToPreset() {
    return null
  }
  async listPurgeable() {
    return []
  }
  async markObjectDeleted() {}
  async detachForClosure() {
    return []
  }
  async deleteAccountAvatars() {}
}

function setup(options: { channel?: ClientChannel; uploadsEnabled?: boolean } = {}) {
  const repository = new MemoryAvatarRepository()
  const principal: LearnerAccessPrincipal = {
    account,
    session: {
      id: 'session-1',
      accountId: account.id,
      channel: options.channel ?? 'wechat',
      familyId: 'family-1',
      securityVersion: 1,
      client: null,
      issuedAt: now,
      lastUsedAt: now,
      revokedAt: null,
    },
  }
  const identity: Partial<LearnerIdentityService> = {
    async authenticateAccessToken() {
      return principal
    },
    async getProfile(): Promise<LearnerProfile> {
      return {
        accountId: account.id,
        nickname: 'Luna·晨星',
        avatarPresetId: 'anonymous-avatar-03',
        customAvatarId: repository.current,
        loginProviders: ['wechat'],
        maskedPhone: null,
      }
    },
  }
  const service = identity as LearnerIdentityService
  const runtime: ClientIdentityRuntime = {
    service,
    userAgreements: createUserAgreementService({
      repository: createInMemoryUserAgreementAcceptanceRepository(),
      currentVersion: () => '2026-11-27',
    }),
    avatars: createLearnerAvatarService({
      identity: service,
      repository,
      storage: new FakeObjectStorageProvider(),
      credentialKey: Buffer.alloc(32, 3).toString('base64'),
      processImage: processLearnerAvatarImage,
      uploadsEnabled: options.uploadsEnabled ?? true,
    }),
    qqProvider: null,
    qqProviderCallbackUrl: null,
    h5QqCallbackUrl: null,
    publicAssetOrigin: 'https://api.example.com',
    secureCookies: true,
  }
  return { runtime, repository }
}

async function photo(): Promise<Blob> {
  const bytes = await sharp({
    create: { width: 300, height: 200, channels: 3, background: '#4477aa' },
  })
    .png()
    .toBuffer()
  return new Blob([new Uint8Array(bytes)], { type: 'image/png' })
}

function upload(file: Blob | string, headers: Record<string, string> = {}) {
  const form = new FormData()
  form.set('file', file)
  return new Request('https://api.example.com/api/v1/me/avatar', {
    method: 'POST',
    headers: { authorization: 'Bearer token', 'idempotency-key': 'avatar-key-0001', ...headers },
    body: form,
  })
}

describe('learner avatar Client API handlers', () => {
  it('uploads a multipart image and returns the custom avatar URL', async () => {
    const { runtime, repository } = setup()
    const response = await handleUploadAvatar(upload(await photo()), runtime)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json()
    expect(body.account.avatar).toEqual({
      type: 'custom',
      avatarId: repository.current,
      url: `https://api.example.com/api/v1/learner-avatars/${repository.current}`,
    })
  })

  it('serves the current avatar with an immutable cache and hides replaced ones', async () => {
    const { runtime, repository } = setup()
    await handleUploadAvatar(upload(await photo()), runtime)
    const firstId = repository.current ?? ''
    const image = await handleGetLearnerAvatar(
      new Request(`https://api.example.com/api/v1/learner-avatars/${firstId}`),
      { avatarId: firstId },
      runtime,
    )
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/webp')
    expect(image.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const metadata = await sharp(Buffer.from(await image.arrayBuffer())).metadata()
    expect(metadata).toMatchObject({ width: 256, height: 256, format: 'webp' })

    await handleUploadAvatar(
      upload(await photo(), { 'idempotency-key': 'avatar-key-0002' }),
      runtime,
    )
    const replaced = await handleGetLearnerAvatar(
      new Request(`https://api.example.com/api/v1/learner-avatars/${firstId}`),
      { avatarId: firstId },
      runtime,
    )
    expect(replaced.status).toBe(404)
    expect(replaced.headers.get('cache-control')).toBe('no-store')
    expect(await replaced.json()).toMatchObject({ code: 'AVATAR_NOT_FOUND' })
  })

  it('rejects uploads outside WeChat sessions or before uploads are opened', async () => {
    for (const options of [{ channel: 'qq' as const }, { uploadsEnabled: false }]) {
      const { runtime } = setup(options)
      const response = await handleUploadAvatar(upload(await photo()), runtime)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'AVATAR_UPLOAD_NOT_AVAILABLE' })
    }
  })

  it('validates the idempotency key, multipart body, size and image content', async () => {
    const { runtime } = setup()
    const missingKey = new Request('https://api.example.com/api/v1/me/avatar', {
      method: 'POST',
      headers: { authorization: 'Bearer token' },
      body: new FormData(),
    })
    expect(await (await handleUploadAvatar(missingKey, runtime)).json()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
    })

    const json = new Request('https://api.example.com/api/v1/me/avatar', {
      method: 'POST',
      headers: {
        authorization: 'Bearer token',
        'idempotency-key': 'avatar-key-0003',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    const jsonResponse = await handleUploadAvatar(json, runtime)
    expect(jsonResponse.status).toBe(422)
    expect(await jsonResponse.json()).toMatchObject({ code: 'INVALID_REQUEST' })

    const oversized = new Blob([new Uint8Array(learnerAvatarMaxUploadBytes + 1)], {
      type: 'image/png',
    })
    expect(await (await handleUploadAvatar(upload(oversized), runtime)).json()).toMatchObject({
      code: 'AVATAR_IMAGE_INVALID',
    })

    const notAnImage = new Blob([new TextEncoder().encode('not an image')], { type: 'image/png' })
    const invalid = await handleUploadAvatar(upload(notAnImage), runtime)
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ code: 'AVATAR_IMAGE_INVALID' })
  })

  it('rejects animated images', async () => {
    const { runtime } = setup()
    const frame = (background: string) =>
      sharp({ create: { width: 32, height: 32, channels: 4, background } })
        .png()
        .toBuffer()
    const animated = await sharp([await frame('#ff0000'), await frame('#00ff00')], {
      join: { animated: true },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer()
    expect((await sharp(animated, { animated: true }).metadata()).pages).toBe(2)
    const response = await handleUploadAvatar(
      upload(new Blob([new Uint8Array(animated)], { type: 'image/webp' })),
      runtime,
    )
    expect(await response.json()).toMatchObject({ code: 'AVATAR_IMAGE_INVALID' })
  })
})
