import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { CloudSpeechProvider } from './cloud-speech-provider'
import { FishAudioProvider } from './fish-audio-provider'
import { loadTtsPreviewConnection } from './governance-service'
import { TtsProviderError } from './provider-error'
import type { TtsSynthesisResult } from './providers'
import { loadTtsReference } from './reference-audio'
import { referencePreviewText } from './reference-preview-contract'
import { speechPresetModels, speechPresets } from './speech-presets'

const previewSchema = z.object({
  presetId: z.string(),
  referenceAssetId: z.uuid(),
  confirmed: z.literal(true),
  providerVersionId: z.uuid().optional(),
  credentials: z.string().trim().min(8).max(4096).optional(),
  referenceText: z.string().trim().min(1).max(500).optional(),
  synthesisModel: z.string().trim().max(120).optional(),
})

export async function previewTtsReference(raw: unknown, actor: ContentActor, signal?: AbortSignal) {
  if (actor.role !== 'admin' || !hasAdminPermission(actor.role, { generationConfig: ['write'] }))
    throw new ContentServiceError('没有测试语音服务的权限', 'INSUFFICIENT_PERMISSION')
  const parsed = previewSchema.safeParse(raw)
  if (!parsed.success)
    throw new ContentServiceError('请上传参考音频并确认测试费用提示', 'VALIDATION_FAILED')
  const input = parsed.data
  const preset = speechPresets.find((entry) => entry.id === input.presetId)
  if (
    !preset?.instantReferencePreview ||
    (preset.adapterKey !== 'mimo-tts' && preset.adapterKey !== 'fish-audio-tts')
  )
    throw new ContentServiceError('该语音服务不支持即时参考克隆试听', 'VALIDATION_FAILED')
  if (preset.referenceText && !input.referenceText)
    throw new ContentServiceError('请先填写参考音频的原文，再测试试听', 'VALIDATION_FAILED')
  const models = speechPresetModels(preset, 'reference')
  const synthesisModel = input.synthesisModel || models[0]
  if (!synthesisModel || !models.includes(synthesisModel))
    throw new ContentServiceError('请选择支持的型号', 'VALIDATION_FAILED')
  const connection = input.providerVersionId
    ? await loadTtsPreviewConnection(input.providerVersionId, actor)
    : {
        adapterKey: preset.adapterKey,
        providerCode: 'reference-preview',
        baseUrl: preset.baseUrl,
        credentials: input.credentials ?? '',
      }
  if (connection.adapterKey !== preset.adapterKey)
    throw new ContentServiceError('语音服务与所选供应商不一致，请刷新后重试', 'INVALID_STATE')
  if (!connection.credentials)
    throw new ContentServiceError('请先填写访问凭证，再测试试听', 'VALIDATION_FAILED')
  const reference = await loadTtsReference(input.referenceAssetId)
  const previewId = randomUUID()
  const metadata = {
    previewId,
    providerVersionId: input.providerVersionId ?? null,
    presetId: preset.id,
    synthesisModel,
    referenceAssetId: reference.asset.id,
    referenceSha256: reference.asset.sha256,
    inputCharacters: [...referencePreviewText].length,
  }
  await appendAuditLog(actor, {
    action: 'tts.reference_preview.requested',
    targetType: 'tts_reference_asset',
    targetId: reference.asset.id,
    metadata,
  })
  let result: TtsSynthesisResult
  try {
    // Exactly one synthesis attempt. A retry must be explicitly confirmed by the operator.
    const request = {
      requestId: previewId,
      text: referencePreviewText,
      language: 'en' as const,
      voiceCode: 'reference-preview',
      synthesisModel,
    }
    result =
      preset.adapterKey === 'fish-audio-tts'
        ? await new FishAudioProvider(connection).synthesize(
            {
              ...request,
              reference: { audio: reference.bytes, text: input.referenceText as string },
            },
            { signal },
          )
        : await new CloudSpeechProvider({
            ...connection,
            adapterKey: preset.adapterKey,
          }).synthesize({ ...request, referenceAudio: reference.dataUri }, { signal })
  } catch (error) {
    await appendAuditLog(actor, {
      action: 'tts.reference_preview.failed',
      targetType: 'tts_reference_asset',
      targetId: reference.asset.id,
      metadata: {
        ...metadata,
        errorCode: error instanceof TtsProviderError ? error.code : 'TTS_PREVIEW_FAILED',
      },
    })
    throw error
  }
  await appendAuditLog(actor, {
    action: 'tts.reference_preview.completed',
    targetType: 'tts_reference_asset',
    targetId: reference.asset.id,
    metadata: {
      ...metadata,
      providerRequestId: result.providerRequestId,
      durationMs: result.durationMs,
      latencyMs: result.latencyMs,
      usage: result.usage,
    },
  })
  return result
}
