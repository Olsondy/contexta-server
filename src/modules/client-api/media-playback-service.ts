import { createHmac } from 'node:crypto'
import type {
  AudioPlaybackAsset,
  AudioPlaybackRateLimitScope,
  AudioPlaybackRepository,
} from '@/modules/client-api/media-playback-repository'
import type { GovernanceEnvironment } from '@/modules/content/generation/governance-contracts'
import {
  TTS_AUDIO_MAX_BYTES,
  TTS_AUDIO_MAX_DURATION_MS,
} from '@/modules/content/tts/audio-validation'
import {
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
} from '@/modules/object-storage'

export const MEDIA_PLAYBACK_URL_TTL_SECONDS = 300
export const MEDIA_PLAYBACK_RATE_LIMIT_WINDOW_MS = 60_000
export const MEDIA_PLAYBACK_RATE_LIMITS = {
  account: 120,
  client_session: 90,
  network: 180,
} as const satisfies Record<AudioPlaybackRateLimitScope, number>

export type MediaPlaybackErrorCode =
  | 'MEDIA_NOT_AVAILABLE'
  | 'MEDIA_TEMPORARILY_UNAVAILABLE'
  | 'RELEASE_REVOKED'
  | 'RATE_LIMITED'

export class MediaPlaybackError extends Error {
  constructor(
    message: string,
    readonly code: MediaPlaybackErrorCode,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'MediaPlaybackError'
  }
}

export type IssuedAudioPlayback = {
  audioAssetId: string
  playbackUrl: string
  expiresAt: Date
}

export interface MediaPlaybackService {
  issueAudioPlayback(input: {
    accountId: string
    clientSessionId: string
    networkSource: string
    audioAssetId: string
  }): Promise<IssuedAudioPlayback>
}

type MediaPlaybackDependencies = {
  environment: GovernanceEnvironment
  rateLimitDigestKey: string
  repository: AudioPlaybackRepository
  storage?: ObjectStorageProvider
  now?: () => Date
  rateLimits?: Record<AudioPlaybackRateLimitScope, number>
}

function digestSubject(key: string, scope: string, value: string): string {
  return createHmac('sha256', key).update(`audio-playback:${scope}:${value}`).digest('hex')
}

function safeReference(key: string, kind: string, value: string): string {
  return digestSubject(key, `security-reference:${kind}`, value).slice(0, 24)
}

function assetFactsAreValid(asset: AudioPlaybackAsset, backend: string): boolean {
  return (
    asset.storageBackend === backend &&
    ['local', 's3', 'fake'].includes(backend) &&
    asset.bucketRole === 'media' &&
    /^[a-f0-9]{64}$/u.test(asset.sha256) &&
    (asset.mimeType === 'audio/mpeg' || asset.mimeType === 'audio/wav') &&
    Number.isInteger(asset.byteSize) &&
    asset.byteSize > 0 &&
    asset.byteSize <= TTS_AUDIO_MAX_BYTES &&
    Number.isInteger(asset.durationMs) &&
    asset.durationMs > 0 &&
    asset.durationMs <= TTS_AUDIO_MAX_DURATION_MS
  )
}

export function createMediaPlaybackService(
  dependencies: MediaPlaybackDependencies,
): MediaPlaybackService {
  if (!dependencies.rateLimitDigestKey) {
    throw new TypeError('Audio playback rate-limit digest key is required')
  }
  const now = dependencies.now ?? (() => new Date())
  const rateLimits = dependencies.rateLimits ?? MEDIA_PLAYBACK_RATE_LIMITS

  async function recordSecurityEvent(input: {
    action: string
    reason: string
    accountId: string
    clientSessionId: string
    networkSource: string
    audioAssetId: string
  }) {
    try {
      await dependencies.repository.recordSecurityEvent({
        action: input.action,
        reason: input.reason,
        references: {
          accountRef: safeReference(dependencies.rateLimitDigestKey, 'account', input.accountId),
          clientSessionRef: safeReference(
            dependencies.rateLimitDigestKey,
            'client-session',
            input.clientSessionId,
          ),
          networkRef: safeReference(
            dependencies.rateLimitDigestKey,
            'network',
            input.networkSource,
          ),
          audioAssetRef: safeReference(
            dependencies.rateLimitDigestKey,
            'audio-asset',
            input.audioAssetId,
          ),
        },
      })
    } catch {
      // Security-event persistence must not replace the stable playback error.
    }
  }

  return {
    async issueAudioPlayback(input) {
      const requestedAt = now()
      const rateLimit = await dependencies.repository.consumeRateLimits({
        at: requestedAt,
        windowMs: MEDIA_PLAYBACK_RATE_LIMIT_WINDOW_MS,
        subjects: [
          {
            scope: 'account',
            digest: digestSubject(dependencies.rateLimitDigestKey, 'account', input.accountId),
            limit: rateLimits.account,
          },
          {
            scope: 'client_session',
            digest: digestSubject(
              dependencies.rateLimitDigestKey,
              'client-session',
              input.clientSessionId,
            ),
            limit: rateLimits.client_session,
          },
          {
            scope: 'network',
            digest: digestSubject(dependencies.rateLimitDigestKey, 'network', input.networkSource),
            limit: rateLimits.network,
          },
        ],
      })
      if (!rateLimit.allowed) {
        await recordSecurityEvent({
          action: 'client.audio_playback.rate_limited',
          reason: rateLimit.scope,
          ...input,
        })
        throw new MediaPlaybackError('请求过于频繁', 'RATE_LIMITED', rateLimit.retryAfterSeconds)
      }

      const authorization = await dependencies.repository.authorize({
        accountId: input.accountId,
        environment: dependencies.environment,
        audioAssetId: input.audioAssetId,
      })
      if (authorization.status === 'revoked') {
        await recordSecurityEvent({
          action: 'client.audio_playback.denied',
          reason: 'release_revoked',
          ...input,
        })
        throw new MediaPlaybackError('当前发布已吊销', 'RELEASE_REVOKED')
      }
      if (authorization.status === 'unavailable') {
        await recordSecurityEvent({
          action: 'client.audio_playback.denied',
          reason: 'not_authorized',
          ...input,
        })
        throw new MediaPlaybackError('音频不可用', 'MEDIA_NOT_AVAILABLE')
      }
      if (
        authorization.status === 'media_unavailable' ||
        !assetFactsAreValid(
          authorization.asset,
          dependencies.storage?.adapterKey ?? authorization.asset.storageBackend,
        )
      ) {
        await recordSecurityEvent({
          action: 'client.audio_playback.storage_unavailable',
          reason: 'asset_facts_invalid',
          ...input,
        })
        throw new MediaPlaybackError('音频服务暂时不可用', 'MEDIA_TEMPORARILY_UNAVAILABLE')
      }

      try {
        const storage =
          dependencies.storage ?? getObjectStorageProvider(authorization.asset.storageBackend)
        const metadata = await storage.getMetadata({
          bucketRole: 'media',
          objectKey: authorization.asset.objectKey,
        })
        if (
          metadata.storageBackend !== authorization.asset.storageBackend ||
          metadata.bucketRole !== authorization.asset.bucketRole ||
          metadata.sha256 !== authorization.asset.sha256 ||
          metadata.mimeType !== authorization.asset.mimeType ||
          metadata.byteSize !== authorization.asset.byteSize
        ) {
          throw new ObjectStorageError({
            message: 'Published audio metadata does not match object storage',
            category: 'integrity',
          })
        }
        const access = await storage.presignGet({
          bucketRole: 'media',
          objectKey: authorization.asset.objectKey,
          expiresInSeconds: MEDIA_PLAYBACK_URL_TTL_SECONDS,
        })
        const validatedAt = now()
        const latestAllowedExpiry =
          requestedAt.getTime() + MEDIA_PLAYBACK_URL_TTL_SECONDS * 1_000 + 1_000
        const parsedUrl = new URL(access.url)
        if (
          !['http:', 'https:'].includes(parsedUrl.protocol) ||
          parsedUrl.username ||
          parsedUrl.password ||
          access.expiresAt.getTime() <= validatedAt.getTime() ||
          access.expiresAt.getTime() > latestAllowedExpiry ||
          ((dependencies.environment === 'staging' || dependencies.environment === 'production') &&
            parsedUrl.protocol !== 'https:')
        ) {
          throw new ObjectStorageError({
            message: 'Object storage returned an invalid playback credential',
            category: 'integrity',
          })
        }
        return {
          audioAssetId: input.audioAssetId,
          playbackUrl: access.url,
          expiresAt: access.expiresAt,
        }
      } catch {
        await recordSecurityEvent({
          action: 'client.audio_playback.storage_unavailable',
          reason: 'storage_or_signing_failed',
          ...input,
        })
        throw new MediaPlaybackError('音频服务暂时不可用', 'MEDIA_TEMPORARILY_UNAVAILABLE')
      }
    },
  }
}
