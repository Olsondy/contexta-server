'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import {
  archiveTtsProvider,
  checkTtsProviderConnection,
  removeTtsVoice,
  setTtsProviderAvailability,
} from '@/modules/content/tts/governance-service'

import {
  createSpeechService,
  saveSpeechService,
  saveSpeechVoice,
} from '@/modules/content/tts/preset-management'
import { retryTtsVoicePreparation } from '@/modules/content/tts/voice-preparation'

export type TtsGovernanceActionState = { success?: string; error?: string }

async function actor() {
  const session = await requireAdminPermission({ generationConfig: ['write'] })
  return { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() }
}

function value(formData: FormData, key: string): string {
  return String(formData.get(key) ?? '').trim()
}

function errorState(error: unknown): TtsGovernanceActionState {
  unstable_rethrow(error)
  return {
    error: error instanceof ContentServiceError ? error.message : 'TTS Provider 操作暂时不可用',
  }
}

export async function createTtsProviderAction(
  _state: TtsGovernanceActionState,
  formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    await createSpeechService(
      { ...connectionInput(formData), voice: voiceInput(formData) },
      await actor(),
    )
    revalidatePath('/dashboard/settings/generation')
    return { success: '语音服务已保存，启用时将自动检查连接' }
  } catch (error) {
    return errorState(error)
  }
}

export async function checkTtsProviderAction(
  providerVersionId: string,
  environment: 'local' | 'test' | 'staging' | 'production',
  _state: TtsGovernanceActionState,
  _formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    const result = await checkTtsProviderConnection(
      { providerVersionId, environment },
      await actor(),
    )
    revalidatePath('/dashboard/settings/generation')
    return result.status === 'passed'
      ? { success: 'TTS Provider 连接检查通过' }
      : { error: `连接检查失败：${result.errorCode ?? 'UNKNOWN'}` }
  } catch (error) {
    return errorState(error)
  }
}

export async function setTtsProviderAvailabilityAction(
  providerVersionId: string,
  enabled: boolean,
  _state: TtsGovernanceActionState,
  _formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    const operator = await actor()
    if (enabled) {
      const result = await checkTtsProviderConnection(
        { providerVersionId, environment: getServerEnvironment().APP_ENV },
        operator,
      )
      revalidatePath('/dashboard/settings/generation')
      if (result.status !== 'passed')
        return { error: `连接检查失败，未启用：${result.errorCode ?? 'UNKNOWN'}` }
    }
    const updated = await setTtsProviderAvailability({ providerVersionId, enabled }, operator)
    revalidatePath('/dashboard/settings/generation')
    return { success: `${updated.displayName}已${enabled ? '启用' : '停用'}` }
  } catch (error) {
    return errorState(error)
  }
}

/** Saves the edit drawer: the connection and, when the operator added one, a new voice. */
export async function saveSpeechServiceAction(
  providerVersionId: string,
  _state: TtsGovernanceActionState,
  formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    const operator = await actor()
    const saved = await saveSpeechService(
      providerVersionId,
      {
        connection: connectionInput(formData),
        // The voice section is optional: any filled voice field means a voice is being added.
        ...(['voiceName', 'supplierVoiceId', 'referenceAssetId', 'referenceText'].some((key) =>
          value(formData, key),
        )
          ? { voice: voiceInput(formData) }
          : {}),
      },
      operator,
    )
    // A new connection for the service in use is checked right away and stays in use when it
    // passes, so editing never leaves the system without a speech service by surprise.
    if (saved.wasActive && saved.requiresCheck) {
      const check = await checkTtsProviderConnection(
        { providerVersionId: saved.id, environment: getServerEnvironment().APP_ENV },
        operator,
      )
      if (check.status === 'passed')
        await setTtsProviderAvailability({ providerVersionId: saved.id, enabled: true }, operator)
      revalidatePath('/dashboard/settings/generation')
      if (check.status !== 'passed')
        return {
          success: `已保存，但连接检查未通过，语音服务暂停使用：${check.errorCode ?? 'UNKNOWN'}`,
        }
    }
    revalidatePath('/dashboard/settings/generation')
    return { success: '语音服务已保存' }
  } catch (error) {
    return errorState(error)
  }
}

export async function archiveTtsProviderAction(
  providerVersionId: string,
  _state: TtsGovernanceActionState,
  _formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    await archiveTtsProvider({ providerVersionId }, await actor())
    revalidatePath('/dashboard/settings/generation')
    return { success: '语音服务已删除' }
  } catch (error) {
    return errorState(error)
  }
}

export async function removeTtsVoiceAction(
  providerVersionId: string,
  voiceVersionId: string,
  _state: TtsGovernanceActionState,
  _formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    await removeTtsVoice({ providerVersionId, voiceVersionId }, await actor())
    revalidatePath('/dashboard/settings/generation')
    return { success: '音色已删除' }
  } catch (error) {
    return errorState(error)
  }
}

function connectionInput(formData: FormData) {
  const preset = value(formData, 'presetId')
  let credentials = value(formData, 'credentials')
  if (preset === 'tencent' && (value(formData, 'secretId') || value(formData, 'secretKey')))
    credentials = JSON.stringify({
      secretId: value(formData, 'secretId'),
      secretKey: value(formData, 'secretKey'),
      ...(value(formData, 'region') ? { region: value(formData, 'region') } : {}),
    })
  if (
    preset === 'iflytek' &&
    ['appId', 'apiPassword', 'apiKey', 'apiSecret'].some((key) => value(formData, key))
  )
    credentials = JSON.stringify({
      authType: value(formData, 'authType'),
      appId: value(formData, 'appId'),
      ...(value(formData, 'authType') === 'hmac'
        ? { apiKey: value(formData, 'apiKey'), apiSecret: value(formData, 'apiSecret') }
        : { apiPassword: value(formData, 'apiPassword') }),
    })
  return {
    presetId: value(formData, 'presetId'),
    remark: value(formData, 'remark'),
    workspace: value(formData, 'workspace'),
    baseUrl: value(formData, 'baseUrl'),
    ...(credentials ? { credentials } : {}),
  }
}
function voiceInput(formData: FormData) {
  return {
    displayName: value(formData, 'voiceName'),
    mode: value(formData, 'mode'),
    ...(value(formData, 'supplierVoiceId')
      ? { supplierVoiceId: value(formData, 'supplierVoiceId') }
      : {}),
    ...(value(formData, 'referenceAssetId')
      ? { referenceAssetId: value(formData, 'referenceAssetId') }
      : {}),
    ...(value(formData, 'referenceText')
      ? { referenceText: value(formData, 'referenceText') }
      : {}),
    ...(value(formData, 'synthesisModel')
      ? { synthesisModel: value(formData, 'synthesisModel') }
      : {}),
  }
}
export async function saveSpeechVoiceAction(
  providerVersionId: string,
  voiceVersionId: string | null,
  _state: TtsGovernanceActionState,
  formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    await saveSpeechVoice(
      providerVersionId,
      voiceInput(formData),
      await actor(),
      voiceVersionId ?? undefined,
    )
    revalidatePath('/dashboard/settings/generation')
    return { success: '音色已保存' }
  } catch (error) {
    return errorState(error)
  }
}
export async function retrySpeechVoiceAction(
  voiceVersionId: string,
  _state: TtsGovernanceActionState,
  formData: FormData,
): Promise<TtsGovernanceActionState> {
  try {
    await retryTtsVoicePreparation(
      voiceVersionId,
      value(formData, 'supplierVoiceId') || undefined,
      await actor(),
    )
    revalidatePath('/dashboard/settings/generation')
    return { success: '音色准备已继续' }
  } catch (error) {
    return errorState(error)
  }
}
