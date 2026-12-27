import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDeterministicFakeWav } from '@/lib/fakes/deterministic-audio'
import { logger } from '@/lib/logger'
import { validateAudioMedia } from '@/modules/content/tts/audio-validation'
import { defaultFakeTtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { TtsProviderError } from '@/modules/content/tts/iflytek-webapi-provider'
import { encodeWavToMp3 } from '@/modules/content/tts/mp3-encoder'
import { processNextTtsJob, type TtsProcessorRepository } from '@/modules/content/tts/processor'
import {
  FakeObjectStorageProvider,
  FakeTtsProvider,
  type ObjectStorageProvider,
  type TtsProvider,
} from '@/modules/content/tts/providers'
import type { ClaimedTtsJob } from '@/modules/content/tts/repository'
import { ObjectStorageError, sha256Bytes } from '@/modules/object-storage'
import { resetFakeObjectStorage } from '@/modules/object-storage/fake-provider'

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

const claim: ClaimedTtsJob = {
  jobId: '00000000-0000-4000-8000-000000000001',
  workerId: 'tts-test-worker',
  attempt: 1,
  maxAttempts: 3,
  requestedByAdminUserId: 'fixture-admin',
  trigger: 'manual',
  execution: defaultFakeTtsExecutionSnapshot,
  items: [
    {
      id: '00000000-0000-4000-8000-000000000002',
      revisionId: '00000000-0000-4000-8000-000000000003',
      slotKey: 'word.pronunciation.us',
      slotInstanceKey: 'word.pronunciation.us',
      contentRef: null,
      sourceText: 'ubiquitous',
      sourceTextHash: 'a'.repeat(64),
      language: 'en',
      accent: 'american',
      capabilityHash: 'b'.repeat(64),
      bindingMode: 'fill_missing',
      expectedBindingVersion: 0,
    },
  ],
}

function fakeRepository(): TtsProcessorRepository & {
  callStatus: string
  itemFailure: { code: string; retryable: boolean } | null
  persisted: boolean
} {
  return {
    callStatus: 'none',
    itemFailure: null,
    persisted: false,
    async claimNext() {
      return claim
    },
    async startProviderCall() {
      this.callStatus = 'running'
      return { id: '00000000-0000-4000-8000-000000000004', startedAt: new Date() }
    },
    async completeProviderCall() {
      this.callStatus = 'succeeded'
    },
    async failProviderCall(_callId, failure) {
      this.callStatus = failure.code
    },
    async persistSuccess() {
      this.persisted = true
      return { audioAssetId: '00000000-0000-4000-8000-000000000005' }
    },
    async failItem(_claim, _itemId, error) {
      this.itemFailure =
        typeof error === 'string'
          ? { code: 'TTS_ITEM_FAILED', retryable: false }
          : { code: error.code, retryable: error.retryable }
      return true
    },
    async deferUnavailable() {
      return true
    },
    async completeJob() {
      return this.itemFailure?.retryable ? 'rescheduled' : this.itemFailure ? 'failed' : 'succeeded'
    },
  }
}

class ThrowingTtsProvider implements TtsProvider {
  readonly adapterKey = 'fake'
  readonly providerCode = 'contexta-fake-tts'

  constructor(private readonly error: TtsProviderError) {}

  async synthesize(): Promise<never> {
    throw this.error
  }
}

class InvalidAudioTtsProvider implements TtsProvider {
  readonly adapterKey = 'fake'
  readonly providerCode = 'contexta-fake-tts'

  async synthesize() {
    const now = new Date().toISOString()
    return {
      bytes: new TextEncoder().encode('not a wav'),
      mimeType: 'audio/wav' as const,
      durationMs: 240,
      providerRequestId: 'invalid-audio',
      startedAt: now,
      completedAt: now,
      latencyMs: 0,
      usage: { inputCharacters: 10, inputBytes: 10, providerReportedTextBytes: null },
    }
  }
}

describe('TTS job processor', () => {
  beforeEach(() => resetFakeObjectStorage())

  it.each(['v3', 'v4'] as const)(
    'executes %s snapshots using the frozen voice',
    async (version) => {
      const item = claim.items[0]
      if (!item) throw new Error('Missing claim item')
      const voiceVersionId = '00000000-0000-4000-8000-000000000006'
      const voice = {
        voiceCode: 'reader',
        voiceVersionId,
        supplierVoiceId: 'supplier-reader',
        mode: 'direct' as const,
        synthesisModel: null,
        reference: null,
      }
      const shared = {
        provider: {
          adapterKey: 'fake',
          providerCode: 'contexta-fake-tts',
          providerVersionId: '00000000-0000-4000-8000-000000000007',
        },
        storage: { adapterKey: 'fake' },
      }
      const repository = fakeRepository()
      repository.claimNext = async () => ({
        ...claim,
        execution:
          version === 'v3'
            ? {
                ...shared,
                schemaVersion: 'tts-execution-snapshot.v3',
                voices: [{ ...voice, accent: item.accent }],
              }
            : { ...shared, schemaVersion: 'tts-execution-snapshot.v4', voices: [voice] },
        items: [{ ...item, voiceVersionId: version === 'v4' ? voiceVersionId : null }],
      })
      const provider = new FakeTtsProvider()
      const synthesize = vi.spyOn(provider, 'synthesize')
      await expect(
        processNextTtsJob({
          workerId: claim.workerId,
          repository,
          provider,
          storage: new FakeObjectStorageProvider(),
        }),
      ).resolves.toMatchObject({ status: 'succeeded' })
      expect(synthesize.mock.calls[0]?.[0]).toMatchObject({
        voiceCode: 'supplier-reader',
        voiceIdentity: { providerCode: provider.providerCode, voiceCode: 'reader', voiceVersionId },
      })
      expect(synthesize.mock.calls[0]?.[0]).not.toHaveProperty('accent')
    },
  )

  it('does not claim work while the storage capacity gate is closed', async () => {
    const repository = fakeRepository()
    let claimed = false
    repository.claimNext = async () => {
      claimed = true
      return claim
    }
    const storage: ObjectStorageProvider = Object.assign(new FakeObjectStorageProvider(), {
      async assertWritable() {
        throw new ObjectStorageError({
          message: 'capacity blocked',
          category: 'unavailable',
          retryable: true,
        })
      },
    })
    await expect(
      processNextTtsJob({ workerId: 'tts-test-worker', storage, repository }),
    ).resolves.toEqual({ status: 'idle' })
    expect(claimed).toBe(false)
  })

  it('records a provider call before binding the generated asset', async () => {
    const repository = fakeRepository()
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new FakeTtsProvider(),
      storage: new FakeObjectStorageProvider(),
      repository,
    })
    expect(result).toEqual({ status: 'succeeded', ttsJobId: claim.jobId })
    expect(repository.callStatus).toBe('succeeded')
    expect(repository.persisted).toBe(true)
    expect(repository.itemFailure).toBeNull()
  })

  it('stores WAV provider output as a validated MP3 with its own hash and unchanged source identity', async () => {
    const repository = fakeRepository()
    const persistSuccess = vi.spyOn(repository, 'persistSuccess')
    const completeProviderCall = vi.spyOn(repository, 'completeProviderCall')
    const storage = new FakeObjectStorageProvider()
    const putImmutable = vi.spyOn(storage, 'putImmutable')
    const result = await processNextTtsJob({
      workerId: claim.workerId,
      provider: new FakeTtsProvider(),
      storage,
      repository,
    })
    expect(result.status).toBe('succeeded')
    const written = putImmutable.mock.calls[0]?.[0]
    if (!written) throw new Error('expected an MP3 object write')
    expect(written).toMatchObject({ bucketRole: 'media', mimeType: 'audio/mpeg' })
    expect(written.objectKey).toMatch(/^tts\/fake\/[a-f0-9]{64}\.mp3$/)
    const media = validateAudioMedia({ bytes: written.bytes, mimeType: 'audio/mpeg' })
    const source = completeProviderCall.mock.calls[0]?.[1]
    expect(source?.mimeType).toBe('audio/wav')
    expect(source?.durationMs).toBe(240)
    expect(sha256Bytes(written.bytes)).not.toBe(sha256Bytes(source?.bytes ?? new Uint8Array()))
    expect(persistSuccess).toHaveBeenCalledWith({
      claim,
      item: claim.items[0],
      stored: expect.objectContaining({
        objectKey: written.objectKey,
        mimeType: 'audio/mpeg',
        byteSize: written.bytes.length,
        sha256: sha256Bytes(written.bytes),
      }),
      durationMs: media.durationMs,
      voiceCode: 'contexta-fake-en-v1',
    })
  })

  it('stores provider MP3 bytes as-is without re-encoding', async () => {
    const bytes = encodeWavToMp3(createDeterministicFakeWav('mp3-provider', 44_100))
    const { durationMs } = validateAudioMedia({ bytes, mimeType: 'audio/mpeg' })
    class Mp3Provider extends FakeTtsProvider {
      override async synthesize(...args: Parameters<FakeTtsProvider['synthesize']>) {
        return {
          ...(await super.synthesize(...args)),
          bytes,
          mimeType: 'audio/mpeg' as const,
          durationMs,
        }
      }
    }
    const storage = new FakeObjectStorageProvider()
    const putImmutable = vi.spyOn(storage, 'putImmutable')
    const result = await processNextTtsJob({
      workerId: claim.workerId,
      provider: new Mp3Provider(),
      storage,
      repository: fakeRepository(),
    })
    expect(result.status).toBe('succeeded')
    expect(putImmutable.mock.calls[0]?.[0].bytes).toBe(bytes)
    expect(putImmutable.mock.calls[0]?.[0].mimeType).toBe('audio/mpeg')
  })

  it('fails unsupported WAV parameters as a terminal media error before any object write', async () => {
    class UnsupportedWavProvider extends FakeTtsProvider {
      override async synthesize(...args: Parameters<FakeTtsProvider['synthesize']>) {
        return { ...(await super.synthesize(...args)), bytes: createDeterministicFakeWav('8-khz') }
      }
    }
    const repository = fakeRepository()
    const storage = new FakeObjectStorageProvider()
    const putImmutable = vi.spyOn(storage, 'putImmutable')
    const result = await processNextTtsJob({
      workerId: claim.workerId,
      provider: new UnsupportedWavProvider(),
      storage,
      repository,
    })
    expect(result.status).toBe('failed')
    expect(repository.itemFailure).toEqual({
      code: 'WAV_SAMPLE_RATE_UNSUPPORTED',
      retryable: false,
    })
    expect(repository.callStatus).toBe('WAV_SAMPLE_RATE_UNSUPPORTED')
    expect(repository.persisted).toBe(false)
    expect(putImmutable).not.toHaveBeenCalled()
  })

  it('does not expose SQL or invoke the provider if recording its call fails', async () => {
    vi.mocked(logger.error).mockClear()
    const repository = fakeRepository()
    const cause = Object.assign(new Error('private constraint detail'), {
      code: '23505',
      constraint_name: 'tts_provider_calls_item_attempt_idx',
    })
    repository.startProviderCall = async () => {
      throw new Error('Failed query: insert private SQL\nparams: private values', { cause })
    }
    const provider = new FakeTtsProvider()
    const synthesize = vi.spyOn(provider, 'synthesize')
    let failure: unknown
    const failItem = repository.failItem.bind(repository)
    repository.failItem = async (...args) => {
      failure = args[2]
      return failItem(...args)
    }
    const result = await processNextTtsJob({
      workerId: claim.workerId,
      repository,
      provider,
      storage: new FakeObjectStorageProvider(),
    })
    expect(result.status).toBe('failed')
    expect(synthesize).not.toHaveBeenCalled()
    expect(failure).toMatchObject({
      code: 'TTS_DATABASE_ERROR',
      category: 'database',
      retryable: false,
    })
    expect(JSON.stringify(failure)).not.toMatch(/private|insert|params/)
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        sqlState: '23505',
        constraint: 'tts_provider_calls_item_attempt_idx',
        ttsJobItemId: claim.items[0]?.id,
      }),
      'TTS database operation failed',
    )
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toMatch(/private|params/)
  })

  it('asks the provider for the take that follows the audio a slot already has', async () => {
    const takes: Array<number | undefined> = []
    class RecordingProvider extends FakeTtsProvider {
      override async synthesize(...args: Parameters<FakeTtsProvider['synthesize']>) {
        takes.push(args[0].take)
        return super.synthesize(...args)
      }
    }
    const [item] = claim.items
    if (!item) throw new Error('fixture item missing')
    for (const expectedBindingVersion of [0, 2]) {
      const repository = fakeRepository()
      repository.claimNext = async () => ({
        ...claim,
        items: [{ ...item, bindingMode: 'replace', expectedBindingVersion }],
      })
      await processNextTtsJob({
        workerId: 'tts-test-worker',
        provider: new RecordingProvider(),
        storage: new FakeObjectStorageProvider(),
        repository,
      })
    }
    // The first audio of a slot is take 0; replacing its second audio asks for take 2.
    expect(takes).toEqual([0, 2])
  })

  it('reschedules a retryable rate-limit failure with its stable code', async () => {
    const repository = fakeRepository()
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new ThrowingTtsProvider(
        new TtsProviderError({
          message: '讯飞 TTS 当前已达到调用频率或并发限制',
          category: 'rate_limited',
          code: 'IFLYTEK_11202',
          retryable: true,
          supplierRequestId: 'tts_rate_limited',
        }),
      ),
      storage: new FakeObjectStorageProvider(),
      repository,
    })
    expect(result).toEqual({ status: 'rescheduled', ttsJobId: claim.jobId })
    expect(repository.callStatus).toBe('IFLYTEK_11202')
    expect(repository.itemFailure).toEqual({ code: 'IFLYTEK_11202', retryable: true })
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'IFLYTEK_11202',
        reason: '讯飞 TTS 当前已达到调用频率或并发限制',
      }),
      'Audio item failed',
    )
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ ttsJobId: claim.jobId, attempt: 1, retryInMs: 2_000 }),
      'Audio job will retry',
    )
  })

  it('defers the job after a connection failure without trying the remaining items', async () => {
    const repository = fakeRepository()
    const first = claim.items[0]
    if (!first) throw new Error('fixture item missing')
    repository.claimNext = async () => ({ ...claim, items: [first, { ...first, id: 'second' }] })
    let calls = 0
    let deferred = 0
    repository.startProviderCall = async () => {
      calls += 1
      return { id: 'call', startedAt: new Date() }
    }
    repository.deferUnavailable = async () => {
      deferred += 1
      return true
    }
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      repository,
      storage: new FakeObjectStorageProvider(),
      provider: new ThrowingTtsProvider(
        new TtsProviderError({
          message: '无法连接本地语音服务',
          code: 'TTS_PROVIDER_UNREACHABLE',
          category: 'unavailable',
          retryable: true,
        }),
      ),
    })
    expect(result.status).toBe('rescheduled')
    expect(calls).toBe(1)
    expect(deferred).toBe(1)
    expect(repository.itemFailure).toBeNull()
  })

  it('keeps quota failures terminal and does not persist an asset', async () => {
    const repository = fakeRepository()
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new ThrowingTtsProvider(
        new TtsProviderError({
          message: '讯飞 TTS 当前授权用量或会话额度不足',
          category: 'quota_exhausted',
          code: 'IFLYTEK_11201',
          retryable: false,
        }),
      ),
      storage: new FakeObjectStorageProvider(),
      repository,
    })
    expect(result).toEqual({ status: 'failed', ttsJobId: claim.jobId })
    expect(repository.itemFailure).toEqual({ code: 'IFLYTEK_11201', retryable: false })
    expect(logger.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ ttsJobId: claim.jobId }),
      'Audio job failed',
    )
    expect(repository.persisted).toBe(false)
  })

  it('rejects malformed provider audio before storing or binding it', async () => {
    const repository = fakeRepository()
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new InvalidAudioTtsProvider(),
      storage: new FakeObjectStorageProvider(),
      repository,
    })
    expect(result).toEqual({ status: 'failed', ttsJobId: claim.jobId })
    expect(repository.callStatus).toBe('WAV_INVALID')
    expect(repository.itemFailure).toEqual({ code: 'WAV_INVALID', retryable: false })
    expect(repository.persisted).toBe(false)
  })

  it('does not rewrite a successful Provider Call when object persistence fails', async () => {
    const repository = fakeRepository()
    const unavailableStorage: ObjectStorageProvider = {
      adapterKey: 'fake',
      async putImmutable() {
        throw new Error('storage unavailable')
      },
      async getObject() {
        throw new Error('storage unavailable')
      },
      async getMetadata() {
        throw new Error('storage unavailable')
      },
      async presignGet() {
        throw new Error('storage unavailable')
      },
      async presignPut() {
        throw new Error('storage unavailable')
      },
      async deleteIfMatch() {
        throw new Error('storage unavailable')
      },
      async healthCheck() {
        throw new Error('storage unavailable')
      },
    }
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new FakeTtsProvider(),
      storage: unavailableStorage,
      repository,
    })
    expect(result).toEqual({ status: 'failed', ttsJobId: claim.jobId })
    expect(repository.callStatus).toBe('succeeded')
    expect(repository.itemFailure).toEqual({
      code: 'AUDIO_PERSISTENCE_FAILED',
      retryable: false,
    })
  })

  it('reschedules a storage outage that begins after the Provider succeeds', async () => {
    const repository = fakeRepository()
    const unavailableStorage: ObjectStorageProvider = {
      adapterKey: 'fake',
      async putImmutable() {
        throw new ObjectStorageError({
          message: 'storage temporarily unavailable',
          category: 'unavailable',
          retryable: true,
        })
      },
      async getObject() {
        throw new Error('unused')
      },
      async getMetadata() {
        throw new Error('unused')
      },
      async presignGet() {
        throw new Error('unused')
      },
      async presignPut() {
        throw new Error('unused')
      },
      async deleteIfMatch() {
        throw new Error('unused')
      },
      async healthCheck() {},
    }
    const result = await processNextTtsJob({
      workerId: 'tts-test-worker',
      provider: new FakeTtsProvider(),
      storage: unavailableStorage,
      repository,
    })
    expect(result).toEqual({ status: 'rescheduled', ttsJobId: claim.jobId })
    expect(repository.callStatus).toBe('succeeded')
    expect(repository.itemFailure).toEqual({
      code: 'AUDIO_PERSISTENCE_FAILED',
      retryable: true,
    })
  })
})
