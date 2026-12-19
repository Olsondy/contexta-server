import { eq } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { ttsProviderVersions } from '@/db/schema'
import { decryptProviderApiKey } from '@/modules/content/generation/provider-secret'
import {
  ContextaTtsProvider,
  isPlainHttpTtsBaseUrl,
} from '@/modules/content/tts/contexta-tts-provider'
import type { TtsExecutionSnapshot } from '@/modules/content/tts/contracts'
import { IflytekWebApiTtsProvider } from '@/modules/content/tts/iflytek-webapi-provider'
import { TtsProviderError } from '@/modules/content/tts/provider-error'
import { FakeTtsProvider, type TtsProvider } from '@/modules/content/tts/providers'
import { TencentCloudTtsProvider } from '@/modules/content/tts/tencent-cloud-tts-provider'
import { CloudSpeechProvider } from './cloud-speech-provider'
import { FishAudioProvider } from './fish-audio-provider'
import { loadTtsReference } from './reference-audio'

function unavailable(message: string, code: string): TtsProviderError {
  return new TtsProviderError({
    message,
    category: 'invalid_request',
    code,
    retryable: false,
  })
}

export async function resolveTtsProviderForExecution(
  execution: TtsExecutionSnapshot,
): Promise<TtsProvider> {
  if (execution.schemaVersion === 'tts-execution-snapshot.v1') {
    if (execution.provider.adapterKey !== 'fake') {
      throw unavailable('旧版 TTS 执行快照只支持 Fake Adapter', 'TTS_LEGACY_ADAPTER_INVALID')
    }
    if (getServerEnvironment().APP_ENV === 'production') {
      throw unavailable('生产环境不能运行 Fake TTS', 'TTS_FAKE_PRODUCTION_FORBIDDEN')
    }
    return new FakeTtsProvider(execution.provider.providerCode)
  }

  const [provider] = await db
    .select()
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, execution.provider.providerVersionId))
    .limit(1)
  if (!provider) {
    throw unavailable('冻结的 TTS Provider 版本不存在', 'TTS_PROVIDER_VERSION_NOT_FOUND')
  }
  if (
    provider.code !== execution.provider.providerCode ||
    provider.adapterKey !== execution.provider.adapterKey
  ) {
    throw unavailable('冻结的 TTS Provider 身份不一致', 'TTS_PROVIDER_IDENTITY_MISMATCH')
  }

  if (provider.adapterKey === 'fake') {
    if (getServerEnvironment().APP_ENV === 'production') {
      throw unavailable('生产环境不能运行 Fake TTS', 'TTS_FAKE_PRODUCTION_FORBIDDEN')
    }
    return new FakeTtsProvider(provider.code)
  }
  if (provider.adapterKey === 'mimo-tts' || provider.adapterKey === 'qwen-audio-tts') {
    if (execution.schemaVersion === 'tts-execution-snapshot.v2')
      throw unavailable('云语音服务需要完整的音色执行快照', 'TTS_REFERENCE_SNAPSHOT_REQUIRED')
    const cloud = new CloudSpeechProvider({
      adapterKey: provider.adapterKey,
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    })
    return {
      adapterKey: cloud.adapterKey,
      providerCode: cloud.providerCode,
      async synthesize(request, options) {
        const identity = request.voiceIdentity
        const voice = execution.voices.find(
          (item) =>
            identity?.providerCode === provider.code &&
            item.voiceVersionId === identity.voiceVersionId &&
            item.voiceCode === identity.voiceCode &&
            (item.supplierVoiceId ?? item.voiceCode) === request.voiceCode,
        )
        if (!voice) throw unavailable('冻结音色与请求不一致', 'TTS_VOICE_IDENTITY_MISMATCH')
        const reference = voice.reference
          ? await loadTtsReference(voice.reference.assetId, voice.reference.sha256)
          : null
        return cloud.synthesize(
          {
            ...request,
            synthesisModel: voice.synthesisModel,
            ...(reference && provider.adapterKey === 'mimo-tts'
              ? { referenceAudio: reference.dataUri }
              : {}),
          },
          options,
        )
      },
    }
  }
  if (provider.adapterKey === 'fish-audio-tts') {
    if (execution.schemaVersion === 'tts-execution-snapshot.v2')
      throw unavailable('云语音服务需要完整的音色执行快照', 'TTS_REFERENCE_SNAPSHOT_REQUIRED')
    const fish = new FishAudioProvider({
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    })
    return {
      adapterKey: fish.adapterKey,
      providerCode: fish.providerCode,
      async synthesize(request, options) {
        const identity = request.voiceIdentity
        const voice = execution.voices.find(
          (item) =>
            identity?.providerCode === provider.code &&
            item.voiceVersionId === identity.voiceVersionId &&
            item.voiceCode === identity.voiceCode &&
            (item.supplierVoiceId ?? item.voiceCode) === request.voiceCode,
        )
        if (!voice) throw unavailable('冻结音色与请求不一致', 'TTS_VOICE_IDENTITY_MISMATCH')
        if (voice.reference && !voice.reference.text)
          throw unavailable('冻结音色缺少参考原文', 'TTS_REFERENCE_TEXT_MISSING')
        const reference = voice.reference
          ? await loadTtsReference(voice.reference.assetId, voice.reference.sha256)
          : null
        return fish.synthesize(
          {
            ...request,
            synthesisModel: voice.synthesisModel,
            ...(reference && voice.reference?.text
              ? { reference: { audio: reference.bytes, text: voice.reference.text } }
              : {}),
          },
          options,
        )
      },
    }
  }
  if (provider.adapterKey === 'iflytek-webapi') {
    return new IflytekWebApiTtsProvider({
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    })
  }
  if (provider.adapterKey === 'tencent-cloud-tts') {
    return new TencentCloudTtsProvider({
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    })
  }
  if (provider.adapterKey === 'contexta-tts-provider') {
    const appEnvironment = getServerEnvironment().APP_ENV
    if (
      (appEnvironment === 'staging' || appEnvironment === 'production') &&
      isPlainHttpTtsBaseUrl(provider.baseUrl)
    ) {
      throw unavailable('部署环境不能调用 HTTP 语音服务', 'TTS_PLAIN_HTTP_DEPLOYED_FORBIDDEN')
    }
    return new ContextaTtsProvider({
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    })
  }
  throw unavailable('冻结的 TTS Adapter 尚未实现', 'TTS_ADAPTER_NOT_IMPLEMENTED')
}
