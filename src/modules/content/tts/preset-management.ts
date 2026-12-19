import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { ttsProviderVersions } from '@/db/schema'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  createTtsProviderVersion,
  saveTtsVoice,
  updateTtsProviderSettings,
} from './governance-service'
import {
  type SpeechPreset,
  speechPresetBaseUrl,
  speechPresetForAdapter,
  speechPresetModels,
  speechPresets,
} from './speech-presets'

const voiceFormSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  mode: z.enum(['direct', 'reference']),
  supplierVoiceId: z.string().trim().max(240).optional(),
  referenceAssetId: z.uuid().optional(),
  referenceText: z.string().trim().max(500).optional(),
  synthesisModel: z.string().trim().max(120).optional(),
})
function invalid(message: string): never {
  throw new ContentServiceError(message, 'VALIDATION_FAILED')
}
function presetVoice(preset: SpeechPreset, raw: unknown) {
  const parsed = voiceFormSchema.safeParse(raw)
  if (!parsed.success) return invalid('请填写音色名称和音色来源')
  const voice = parsed.data
  if (voice.mode === 'reference' && (!preset.reference || !voice.referenceAssetId))
    return invalid('请上传参考音频')
  if (voice.mode === 'direct' && !voice.supplierVoiceId) return invalid('请填写供应商音色 ID')
  const usesText = voice.mode === 'reference' && preset.referenceText
  if (usesText && !voice.referenceText) return invalid('请填写参考音频的原文')
  const models = speechPresetModels(preset, voice.mode)
  const synthesisModel = voice.synthesisModel || models[0] || null
  if (models.length > 0 && !models.includes(synthesisModel ?? ''))
    return invalid('请选择支持的型号')
  return {
    voiceCode: `voice-${randomUUID()}`,
    displayName: voice.displayName,
    language: 'en' as const,
    mode: voice.mode,
    supplierVoiceId:
      voice.mode === 'direct' ? (voice.supplierVoiceId as string) : `reference-${randomUUID()}`,
    referenceAssetId: voice.mode === 'reference' ? (voice.referenceAssetId as string) : null,
    referenceText: usesText ? (voice.referenceText as string) : null,
    synthesisModel,
    preparationId: null,
  }
}
const connectionSchema = z.object({
  presetId: z.string(),
  remark: z.string().trim().max(120).default(''),
  workspace: z.string().trim().optional(),
  baseUrl: z.string().optional(),
  credentials: z.string().trim().min(8).max(4096).optional(),
})

export async function createSpeechService(raw: unknown, actor: ContentActor) {
  const parsed = connectionSchema.extend({ voice: z.unknown() }).safeParse(raw)
  if (!parsed.success || !parsed.data.credentials) return invalid('连接配置不完整')
  const input = parsed.data
  const preset = speechPresets.find((row) => row.id === input.presetId)
  if (!preset) return invalid('请选择支持的语音服务')
  let baseUrl: string
  try {
    baseUrl = speechPresetBaseUrl(preset, input)
  } catch {
    return invalid('请填写正确的工作空间 ID')
  }
  return createTtsProviderVersion(
    {
      code: `speech-${preset.id}-${randomUUID()}`,
      displayName: preset.name,
      remark: input.remark || null,
      adapterKey: preset.adapterKey,
      baseUrl,
      credentials: input.credentials,
      allowedEnvironments: [getServerEnvironment().APP_ENV],
      voices: [presetVoice(preset, input.voice)],
    },
    actor,
  )
}

export async function updateSpeechConnection(
  providerVersionId: string,
  raw: unknown,
  actor: ContentActor,
) {
  const parsed = connectionSchema.safeParse(raw)
  if (!parsed.success) return invalid('连接配置不正确')
  const [provider] = await db
    .select()
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, providerVersionId))
  if (!provider) return invalid('语音服务不存在')
  const preset = speechPresetForAdapter(provider.adapterKey)
  if (!preset || preset.id !== parsed.data.presetId) return invalid('连接设置不能更换供应商')
  let baseUrl: string
  try {
    baseUrl = speechPresetBaseUrl(preset, parsed.data)
  } catch {
    return invalid('请填写正确的工作空间 ID')
  }
  return updateTtsProviderSettings(
    {
      providerVersionId,
      displayName: preset.name,
      remark: parsed.data.remark || null,
      adapterKey: provider.adapterKey,
      baseUrl,
      allowedEnvironments: [getServerEnvironment().APP_ENV],
      ...(parsed.data.credentials ? { credentials: parsed.data.credentials } : {}),
    },
    actor,
  )
}

export async function saveSpeechVoice(
  providerVersionId: string,
  raw: unknown,
  actor: ContentActor,
  voiceVersionId?: string,
) {
  const [provider] = await db
    .select()
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, providerVersionId))
  const preset = provider && speechPresetForAdapter(provider.adapterKey)
  if (!preset) return invalid('此服务不支持在这里添加音色')
  return saveTtsVoice(providerVersionId, presetVoice(preset, raw), actor, voiceVersionId)
}

/**
 * Saves the service drawer: the connection when anything in it changed, then the voice the
 * operator added, on the version the connection save produced. The voice is validated before
 * anything is written, so an invalid voice never leaves a half-saved connection behind.
 */
export async function saveSpeechService(
  providerVersionId: string,
  raw: { connection: unknown; voice?: unknown },
  actor: ContentActor,
) {
  const parsed = connectionSchema.safeParse(raw.connection)
  if (!parsed.success) return invalid('连接配置不正确')
  const [provider] = await db
    .select()
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, providerVersionId))
  if (!provider) return invalid('语音服务不存在')
  const preset = speechPresetForAdapter(provider.adapterKey)
  if (!preset || preset.id !== parsed.data.presetId) return invalid('连接设置不能更换供应商')
  let baseUrl: string
  try {
    baseUrl = speechPresetBaseUrl(preset, parsed.data)
  } catch {
    return invalid('请填写正确的工作空间 ID')
  }
  const voice = raw.voice === undefined ? null : presetVoice(preset, raw.voice)
  const connectionChanged =
    (parsed.data.remark || null) !== provider.remark ||
    baseUrl !== provider.baseUrl ||
    Boolean(parsed.data.credentials)
  if (!connectionChanged && !voice) return invalid('没有需要保存的变更')
  const saved = connectionChanged
    ? await updateSpeechConnection(providerVersionId, raw.connection, actor)
    : { id: providerVersionId, requiresCheck: false }
  // Adding a voice appends another version; the caller acts on the newest one.
  const latest = voice ? await saveTtsVoice(saved.id, voice, actor) : saved
  return {
    id: latest.id,
    requiresCheck: saved.requiresCheck,
    wasActive: provider.status === 'active',
  }
}
