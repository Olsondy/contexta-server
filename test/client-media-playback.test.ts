import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import {
  type ClientMediaRuntime,
  clientNetworkSource,
  handleIssueAudioPlayback,
} from '@/modules/client-api/media-handlers'
import type {
  AudioPlaybackAuthorization,
  AudioPlaybackRepository,
} from '@/modules/client-api/media-playback-repository'
import {
  createMediaPlaybackService,
  MediaPlaybackError,
  type MediaPlaybackService,
} from '@/modules/client-api/media-playback-service'
import type { LearnerAccessPrincipal } from '@/modules/learner-identity/contracts'
import {
  FakeObjectStorageProvider,
  type ObjectStorageProvider,
  resetFakeObjectStorage,
} from '@/modules/object-storage'

const accountId = randomUUID()
const clientSessionId = randomUUID()
const audioAssetId = randomUUID()
const networkSource = '203.0.113.24'
const digestKey = 'media-playback-test-digest-key'

type RepositoryHarness = {
  repository: AudioPlaybackRepository
  events: Array<{ action: string; reason: string; references: Record<string, string> }>
  setAuthorization(value: AudioPlaybackAuthorization): void
  setRateLimit(
    value:
      | { allowed: true }
      | {
          allowed: false
          scope: 'account' | 'client_session' | 'network'
          retryAfterSeconds: number
        },
  ): void
}

function repositoryHarness(): RepositoryHarness {
  let authorization: AudioPlaybackAuthorization = { status: 'unavailable' }
  let rateLimit:
    | { allowed: true }
    | {
        allowed: false
        scope: 'account' | 'client_session' | 'network'
        retryAfterSeconds: number
      } = { allowed: true }
  const events: RepositoryHarness['events'] = []
  return {
    repository: {
      async consumeRateLimits() {
        return rateLimit
      },
      async authorize() {
        return authorization
      },
      async recordSecurityEvent(event) {
        events.push(event)
      },
    },
    events,
    setAuthorization(value) {
      authorization = value
    },
    setRateLimit(value) {
      rateLimit = value
    },
  }
}

async function playableStorage() {
  resetFakeObjectStorage()
  const storage = new FakeObjectStorageProvider()
  const bytes = createDeterministicFakeWav('client-media-playback')
  const stored = await storage.putImmutable({
    bucketRole: 'media',
    objectKey: `tts/fake/${randomUUID()}.wav`,
    bytes,
    mimeType: 'audio/wav',
  })
  return {
    storage,
    asset: {
      id: audioAssetId,
      ...stored,
      durationMs: 240,
    },
  }
}

function service(
  repository: AudioPlaybackRepository,
  storage: ObjectStorageProvider,
): MediaPlaybackService {
  return createMediaPlaybackService({
    environment: 'test',
    rateLimitDigestKey: digestKey,
    repository,
    storage,
  })
}

function issue(mediaPlayback: MediaPlaybackService) {
  return mediaPlayback.issueAudioPlayback({
    accountId,
    clientSessionId,
    networkSource,
    audioAssetId,
  })
}

beforeEach(() => resetFakeObjectStorage())

describe('Client media playback service', () => {
  it('issues a bounded direct-storage URL for an authorized and intact Audio Asset', async () => {
    const harness = repositoryHarness()
    const playable = await playableStorage()
    harness.setAuthorization({
      status: 'authorized',
      source: 'active_release',
      asset: playable.asset,
    })

    const result = await issue(service(harness.repository, playable.storage))

    expect(result.audioAssetId).toBe(audioAssetId)
    expect(new URL(result.playbackUrl).hostname).toBe('object-storage.invalid')
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now() + 298_000)
    expect(harness.events).toEqual([])
  })

  it('uses the same non-leaking error for an unknown or unauthorized Asset ID', async () => {
    const harness = repositoryHarness()
    const playable = await playableStorage()

    for (const inaccessibleId of [audioAssetId, randomUUID()]) {
      await expect(
        service(harness.repository, playable.storage).issueAudioPlayback({
          accountId,
          clientSessionId,
          networkSource,
          audioAssetId: inaccessibleId,
        }),
      ).rejects.toMatchObject({ code: 'MEDIA_NOT_AVAILABLE', message: '音频不可用' })
    }
    expect(JSON.stringify(harness.events)).not.toContain(audioAssetId)
    expect(JSON.stringify(harness.events)).not.toContain(accountId)
    expect(JSON.stringify(harness.events)).not.toContain(clientSessionId)
    expect(JSON.stringify(harness.events)).not.toContain(networkSource)
  })

  it('returns stable revocation, storage, expiry, and rate-limit failures', async () => {
    const harness = repositoryHarness()
    const playable = await playableStorage()
    const mediaPlayback = service(harness.repository, playable.storage)

    harness.setAuthorization({ status: 'revoked' })
    await expect(issue(mediaPlayback)).rejects.toMatchObject({ code: 'RELEASE_REVOKED' })

    harness.setAuthorization({ status: 'media_unavailable' })
    await expect(issue(mediaPlayback)).rejects.toMatchObject({
      code: 'MEDIA_TEMPORARILY_UNAVAILABLE',
    })

    class ExpiredStorage extends FakeObjectStorageProvider {
      override async presignGet() {
        return { url: 'https://objects.example.com/audio?signature=secret', expiresAt: new Date(0) }
      }
    }
    harness.setAuthorization({
      status: 'authorized',
      source: 'training_session',
      asset: playable.asset,
    })
    await expect(issue(service(harness.repository, new ExpiredStorage()))).rejects.toMatchObject({
      code: 'MEDIA_TEMPORARILY_UNAVAILABLE',
    })

    harness.setRateLimit({ allowed: false, scope: 'client_session', retryAfterSeconds: 17 })
    await expect(issue(mediaPlayback)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 17,
    })
    expect(harness.events.at(-1)).toMatchObject({
      action: 'client.audio_playback.rate_limited',
      reason: 'client_session',
    })
  })
})

describe('Client media playback HTTP handler', () => {
  function runtime(mediaPlayback: MediaPlaybackService): ClientMediaRuntime {
    return {
      allowedH5Origin: 'https://h5.example.com',
      learnerIdentity: {
        async authenticateAccessToken() {
          return {
            account: { id: accountId },
            session: { id: clientSessionId },
          } as LearnerAccessPrincipal
        },
      },
      mediaPlayback,
    }
  }

  it('authenticates before returning a no-store playback credential', async () => {
    const issueAudioPlayback = vi.fn(async () => ({
      audioAssetId,
      playbackUrl: 'https://objects.example.com/audio?signature=secret',
      expiresAt: new Date('2026-09-16T08:05:00.000Z'),
    }))
    const response = await handleIssueAudioPlayback(
      new Request(`https://api.example.com/api/v1/audio-assets/${audioAssetId}/playback`, {
        headers: {
          authorization: 'Bearer credential',
          origin: 'https://h5.example.com',
          'x-forwarded-for': `198.51.100.2, ${networkSource}`,
        },
      }),
      { audioAssetId },
      runtime({ issueAudioPlayback }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('access-control-allow-origin')).toBe('https://h5.example.com')
    expect(await response.json()).toMatchObject({ audioAssetId, playbackUrl: expect.any(String) })
    expect(issueAudioPlayback).toHaveBeenCalledWith({
      accountId,
      clientSessionId,
      networkSource,
      audioAssetId,
    })
  })

  it('rejects missing authentication without calling the playback service', async () => {
    const issueAudioPlayback = vi.fn()
    const response = await handleIssueAudioPlayback(
      new Request(`https://api.example.com/api/v1/audio-assets/${audioAssetId}/playback`),
      { audioAssetId },
      runtime({ issueAudioPlayback }),
    )
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
    expect(issueAudioPlayback).not.toHaveBeenCalled()
  })

  it('returns a stable 429 with no signed URL and an explicit retry interval', async () => {
    const response = await handleIssueAudioPlayback(
      new Request(`https://api.example.com/api/v1/audio-assets/${audioAssetId}/playback`, {
        headers: { authorization: 'Bearer credential' },
      }),
      { audioAssetId },
      runtime({
        async issueAudioPlayback() {
          throw new MediaPlaybackError('请求过于频繁', 'RATE_LIMITED', 23)
        },
      }),
    )
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('23')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(await response.json())).not.toContain('playbackUrl')
  })

  it('uses the trusted rightmost proxy address and rejects unparseable sources', () => {
    expect(
      clientNetworkSource(
        new Request('https://api.example.com', {
          headers: { 'x-forwarded-for': 'attacker-value, 2001:db8::1' },
        }),
      ),
    ).toBe('2001:db8::1')
    expect(
      clientNetworkSource(
        new Request('https://api.example.com', { headers: { 'x-forwarded-for': 'not-an-ip' } }),
      ),
    ).toBe('unknown')
  })
})
