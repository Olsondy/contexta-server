import { startJobLockRenewal } from '@/lib/job-lock-renewal'
import { logger } from '@/lib/logger'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  assertObjectStorageWritable,
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'
import { AudioMediaValidationError, validateAudioMedia } from './audio-validation'
import { ttsDatabaseErrorDetails, ttsDatabaseFailureMessage } from './failure-presentation'
import { encodeWavToMp3 } from './mp3-encoder'
import { TtsProviderError } from './provider-error'
import type { StoredAudioObject, TtsProvider, TtsSynthesisResult } from './providers'
import type { ClaimedTtsJob, ClaimedTtsJobItem, TtsItemFailure } from './repository'
import { TTS_UNAVAILABLE_RETRY_MS, ttsRetryDelayMs } from './retry-policy'

export type TtsProcessorRepository = {
  claimNext(workerId: string, now: Date): Promise<ClaimedTtsJob | null>
  renewLock?(claim: ClaimedTtsJob): Promise<boolean>
  startProviderCall(input: {
    claim: ClaimedTtsJob
    item: ClaimedTtsJobItem
    voiceCode: string
    voiceVersionId: string | null
    supplierVoiceId: string
  }): Promise<{ id: string; startedAt: Date }>
  completeProviderCall(callId: string, result: TtsSynthesisResult): Promise<void>
  failProviderCall(
    callId: string,
    failure: TtsItemFailure & { supplierRequestId?: string | null },
  ): Promise<void>
  persistSuccess(input: {
    claim: ClaimedTtsJob
    item: ClaimedTtsJobItem
    stored: StoredAudioObject
    durationMs: number
    voiceCode: string
  }): Promise<{ audioAssetId: string }>
  failItem(claim: ClaimedTtsJob, itemId: string, error: string | TtsItemFailure): Promise<boolean>
  deferUnavailable(claim: ClaimedTtsJob, reason?: string): Promise<boolean>
  completeJob(claim: ClaimedTtsJob): Promise<'succeeded' | 'failed' | 'rescheduled'>
}

async function loadDatabaseRepository(): Promise<TtsProcessorRepository> {
  const repository = await import('./repository')
  return {
    claimNext: (workerId, now) => repository.claimNextTtsJob(workerId, now),
    renewLock: repository.renewTtsJobLock,
    startProviderCall: repository.startTtsProviderCall,
    completeProviderCall: repository.completeTtsProviderCall,
    failProviderCall: repository.failTtsProviderCall,
    persistSuccess: repository.persistTtsJobItemSuccess,
    failItem: repository.failTtsJobItem,
    deferUnavailable: repository.deferUnavailableTtsJob,
    completeJob: repository.completeTtsJob,
  }
}

async function loadExecutionProvider(claim: ClaimedTtsJob): Promise<TtsProvider> {
  const runtime = await import('./provider-runtime')
  return runtime.resolveTtsProviderForExecution(claim.execution)
}

export type TtsProcessorResult =
  | { status: 'idle' }
  | { status: 'succeeded' | 'failed' | 'rescheduled'; ttsJobId: string }

function executionFailure(error: unknown): {
  code: string
  message: string
  retryable: boolean
  category: string
  supplierRequestId?: string | null
} {
  if (error instanceof TtsProviderError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      category: error.category,
      supplierRequestId: error.supplierRequestId,
    }
  }
  if (error instanceof AudioMediaValidationError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
      category: 'invalid_response',
    }
  }
  if (ttsDatabaseErrorDetails(error)) {
    return {
      code: 'TTS_DATABASE_ERROR',
      message: ttsDatabaseFailureMessage,
      retryable: false,
      category: 'database',
    }
  }
  return {
    code: 'TTS_EXECUTION_FAILED',
    message: error instanceof Error ? error.message : '音频生成失败',
    retryable: false,
    category: 'unknown',
  }
}

export async function processNextTtsJob(input: {
  workerId: string
  provider?: TtsProvider
  storage?: ObjectStorageProvider
  repository?: TtsProcessorRepository
  providerResolver?: (claim: ClaimedTtsJob) => Promise<TtsProvider>
  now?: Date
  signal?: AbortSignal
}): Promise<TtsProcessorResult> {
  if (input.storage) {
    try {
      await assertObjectStorageWritable(input.storage)
    } catch {
      return { status: 'idle' }
    }
  }
  const repository = input.repository ?? (await loadDatabaseRepository())
  const claim = await repository.claimNext(input.workerId, input.now ?? new Date())
  if (!claim) return { status: 'idle' }
  const startedAt = Date.now()
  const jobContext = {
    ttsJobId: claim.jobId,
    workerId: claim.workerId,
    provider: claim.execution.provider.providerCode,
    itemCount: claim.items.length,
    attempt: claim.attempt,
    maxAttempts: claim.maxAttempts,
  }
  const outcomeContext = () => ({ ...jobContext, durationMs: Date.now() - startedAt })
  logger.info(jobContext, 'Audio job started')
  const failItem = async (item: ClaimedTtsJobItem, failure: TtsItemFailure) => {
    const owned = await repository.failItem(claim, item.id, failure)
    logger.warn(
      {
        ttsJobId: claim.jobId,
        ttsJobItemId: item.id,
        slot: item.slotInstanceKey,
        attempt: claim.attempt,
        code: failure.code,
        reason: failure.message,
        retryable: failure.retryable,
      },
      'Audio item failed',
    )
    return owned
  }
  const complete = async () => {
    const status = await repository.completeJob(claim)
    if (status === 'succeeded') logger.info(outcomeContext(), 'Audio job succeeded')
    else if (status === 'failed') logger.error(outcomeContext(), 'Audio job failed')
    else {
      logger.warn(
        { ...outcomeContext(), retryInMs: ttsRetryDelayMs(claim.attempt) },
        'Audio job will retry',
      )
    }
    return status
  }
  const defer = async (
    failure: { code: string; message: string },
    reason?: string,
  ): Promise<TtsProcessorResult> => {
    const deferred = await repository.deferUnavailable(claim, reason)
    const fields = { ...outcomeContext(), code: failure.code, reason: failure.message }
    if (deferred) {
      logger.warn({ ...fields, retryInMs: TTS_UNAVAILABLE_RETRY_MS }, 'Audio job will retry')
    } else logger.error(fields, 'Audio job lost its lock before it could be deferred')
    return { status: deferred ? 'rescheduled' : 'failed', ttsJobId: claim.jobId }
  }
  const renewLock = repository.renewLock
  const stopRenewal = renewLock
    ? startJobLockRenewal({
        renew: () => renewLock(claim),
        context: { ttsJobId: claim.jobId },
      })
    : () => {}
  try {
    let storage: ObjectStorageProvider
    let provider: TtsProvider
    try {
      storage = input.storage ?? getObjectStorageProvider(claim.execution.storage.adapterKey)
      await assertObjectStorageWritable(storage)
      provider = input.provider ?? (await (input.providerResolver ?? loadExecutionProvider)(claim))
    } catch (error) {
      if (error instanceof ObjectStorageError && error.retryable) {
        return await defer(
          { code: 'OBJECT_STORAGE_UNAVAILABLE', message: error.message },
          '等待对象存储恢复',
        )
      }
      const database = ttsDatabaseErrorDetails(error)
      if (database)
        logger.error(
          { ttsJobId: claim.jobId, ...database },
          'TTS configuration database read failed',
        )
      const failure = executionFailure(error)
      for (const item of claim.items) await failItem(item, failure)
      return { status: await complete(), ttsJobId: claim.jobId }
    }
    if (
      claim.execution.provider.adapterKey !== provider.adapterKey ||
      claim.execution.provider.providerCode !== provider.providerCode ||
      claim.execution.storage.adapterKey !== storage.adapterKey
    ) {
      for (const item of claim.items) {
        await failItem(item, {
          code: 'TTS_ITEM_FAILED',
          message: '冻结的 TTS 执行适配器不可用',
          retryable: false,
        })
      }
      await complete()
      return { status: 'failed', ttsJobId: claim.jobId }
    }
    for (const item of claim.items) {
      if (input.signal?.aborted) {
        await failItem(item, {
          code: 'TTS_ITEM_FAILED',
          message: 'TTS Worker 已停止',
          retryable: false,
        })
        continue
      }
      let providerCallId: string | null = null
      let providerCallCompleted = false
      try {
        const voice =
          claim.execution.schemaVersion === 'tts-execution-snapshot.v1'
            ? {
                voiceCode: claim.execution.provider.voiceCode,
                voiceVersionId: null,
                supplierVoiceId: claim.execution.provider.voiceCode,
              }
            : claim.execution.schemaVersion === 'tts-execution-snapshot.v4'
              ? claim.execution.voices.find(
                  (candidate) => candidate.voiceVersionId === item.voiceVersionId,
                )
              : claim.execution.voices.find((candidate) => candidate.accent === item.accent)
        if (!voice) throw new Error(`没有满足 ${item.accent} 要求的冻结音色`)
        const phonetic = provider.adapterKey === 'contexta-tts-provider' ? item.phonetic : undefined
        const audioSeed = stableGenerationHash({
          itemId: item.id,
          sourceTextHash: item.sourceTextHash,
          accent: item.accent,
          voiceCode: voice.voiceCode,
          ...(phonetic ? { phonetic } : {}),
        })
        const providerCall = await repository.startProviderCall({
          claim,
          item,
          voiceCode: voice.voiceCode,
          voiceVersionId: voice.voiceVersionId,
          supplierVoiceId: voice.supplierVoiceId ?? voice.voiceCode,
        })
        providerCallId = providerCall.id
        const synthesized = await provider.synthesize(
          {
            requestId: audioSeed,
            text: item.sourceText,
            ...(phonetic ? { phonetic } : {}),
            language: item.language,
            ...(voice.voiceVersionId
              ? {
                  voiceIdentity: {
                    providerCode: provider.providerCode,
                    voiceCode: voice.voiceCode,
                    voiceVersionId: voice.voiceVersionId,
                  },
                }
              : {}),
            voiceCode: voice.supplierVoiceId ?? voice.voiceCode,
            // Each audio this slot has had bound advances the take, so replacing a
            // slot asks for a new result while a retry of this item repeats its own.
            take: item.expectedBindingVersion,
          },
          { signal: input.signal },
        )
        const sourceMedia = validateAudioMedia({
          bytes: synthesized.bytes,
          mimeType: synthesized.mimeType,
          reportedDurationMs: synthesized.durationMs,
        })
        const bytes =
          synthesized.mimeType === 'audio/wav'
            ? encodeWavToMp3(synthesized.bytes)
            : synthesized.bytes
        const media =
          synthesized.mimeType === 'audio/wav'
            ? validateAudioMedia({ bytes, mimeType: 'audio/mpeg' })
            : sourceMedia
        await repository.completeProviderCall(providerCall.id, synthesized)
        providerCallCompleted = true
        const stored = await storage.putImmutable({
          bucketRole: 'media',
          objectKey: `tts/${provider.adapterKey}/${audioSeed}.mp3`,
          bytes,
          mimeType: 'audio/mpeg',
        })
        if (
          stored.bucketRole !== 'media' ||
          stored.mimeType !== 'audio/mpeg' ||
          stored.byteSize !== bytes.byteLength ||
          stored.sha256 !== sha256Bytes(bytes)
        ) {
          throw new Error('对象存储返回了不兼容的音频元数据')
        }
        const storedAudio: StoredAudioObject = {
          ...stored,
          bucketRole: stored.bucketRole,
          mimeType: stored.mimeType,
        }
        await repository.persistSuccess({
          claim,
          item,
          stored: storedAudio,
          durationMs: media.durationMs,
          voiceCode: voice.voiceCode,
        })
      } catch (error) {
        const database = ttsDatabaseErrorDetails(error)
        if (database)
          logger.error(
            {
              ttsJobId: claim.jobId,
              ttsJobItemId: item.id,
              jobAttempt: claim.attempt,
              phase: providerCallCompleted ? 'persist_audio' : 'provider_call',
              ...database,
            },
            'TTS database operation failed',
          )
        const failure = database
          ? executionFailure(error)
          : providerCallCompleted
            ? {
                code: 'AUDIO_PERSISTENCE_FAILED',
                message: error instanceof Error ? error.message : '音频保存失败',
                retryable: error instanceof ObjectStorageError && error.retryable,
                category: 'storage',
              }
            : executionFailure(error)
        if (providerCallId && !providerCallCompleted) {
          await repository.failProviderCall(providerCallId, failure)
        }
        if (failure.code === 'TTS_PROVIDER_UNREACHABLE' && !providerCallCompleted) {
          return await defer(failure)
        }
        const stillOwned = await failItem(item, failure)
        if (!stillOwned) return { status: 'failed', ttsJobId: claim.jobId }
      }
    }
    return { status: await complete(), ttsJobId: claim.jobId }
  } finally {
    stopRenewal()
  }
}
