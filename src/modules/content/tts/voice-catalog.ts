import { and, asc, desc, eq, getTableColumns, isNull } from 'drizzle-orm'
import { ttsProviderVersions, ttsVoicePreparations, ttsVoiceVersions } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import type { TtsGovernanceEnvironment } from './governance-contracts'

const { accent: _historicalAccent, ...voiceColumns } = getTableColumns(ttsVoiceVersions)

export type TtsCatalogueVoice = Omit<typeof ttsVoiceVersions.$inferSelect, 'accent'>
export type TtsVoiceIdentity = { providerCode: string; voiceCode: string }

type VoiceStatus =
  | { status: 'usable'; voice: TtsCatalogueVoice }
  | { status: 'unavailable'; displayName: string; reason: string }

export async function loadTtsVoiceCatalogue(
  environment: TtsGovernanceEnvironment,
  handle: DbHandle,
) {
  const rows = await handle
    .select({
      provider: {
        id: ttsProviderVersions.id,
        code: ttsProviderVersions.code,
        displayName: ttsProviderVersions.displayName,
        adapterKey: ttsProviderVersions.adapterKey,
        validationStatus: ttsProviderVersions.validationStatus,
        allowedEnvironments: ttsProviderVersions.allowedEnvironments,
      },
      voice: voiceColumns,
      preparationState: ttsVoicePreparations.state,
      enrolledVoiceId: ttsVoicePreparations.supplierVoiceId,
    })
    .from(ttsProviderVersions)
    .leftJoin(ttsVoiceVersions, eq(ttsVoiceVersions.providerVersionId, ttsProviderVersions.id))
    .leftJoin(ttsVoicePreparations, eq(ttsVoicePreparations.id, ttsVoiceVersions.preparationId))
    .where(and(eq(ttsProviderVersions.status, 'active'), isNull(ttsProviderVersions.archivedAt)))
    .orderBy(asc(ttsVoiceVersions.displayName), asc(ttsVoiceVersions.voiceCode))
  const active = rows[0]?.provider
  const provider =
    active?.validationStatus === 'passed' && active.allowedEnvironments.includes(environment)
      ? active
      : null
  const statuses = new Map<string, VoiceStatus>()
  for (const { voice, preparationState, enrolledVoiceId } of rows) {
    if (!voice) continue
    const reason =
      voice.status !== 'active'
        ? '音色已停用'
        : !provider || voice.validationStatus !== 'passed'
          ? '校验未通过'
          : voice.language !== 'en' || !voice.allowedEnvironments.includes(environment)
            ? '当前环境不可用'
            : voice.preparationId && preparationState !== 'ready'
              ? '音色尚未就绪'
              : null
    statuses.set(
      voice.voiceCode,
      reason
        ? { status: 'unavailable', displayName: voice.displayName, reason }
        : {
            status: 'usable',
            voice: { ...voice, supplierVoiceId: enrolledVoiceId ?? voice.supplierVoiceId },
          },
    )
  }
  return {
    provider,
    voices: [...statuses.values()].flatMap((status) =>
      status.status === 'usable' ? [status.voice] : [],
    ),
    async resolve(identity: TtsVoiceIdentity): Promise<VoiceStatus> {
      const current =
        active?.code === identity.providerCode ? statuses.get(identity.voiceCode) : undefined
      if (current) return current
      const [[latestProvider], [historicalVoice]] = await Promise.all([
        handle
          .select({ archivedAt: ttsProviderVersions.archivedAt })
          .from(ttsProviderVersions)
          .where(eq(ttsProviderVersions.code, identity.providerCode))
          .orderBy(desc(ttsProviderVersions.version))
          .limit(1),
        handle
          .select({ displayName: ttsVoiceVersions.displayName })
          .from(ttsVoiceVersions)
          .where(
            and(
              eq(ttsVoiceVersions.providerCode, identity.providerCode),
              eq(ttsVoiceVersions.voiceCode, identity.voiceCode),
            ),
          )
          .orderBy(desc(ttsVoiceVersions.version))
          .limit(1),
      ])
      const reason = latestProvider?.archivedAt
        ? '语音服务已归档'
        : active && active.code !== identity.providerCode
          ? '语音服务已切换'
          : !active
            ? '语音服务已停用'
            : historicalVoice
              ? '音色已归档'
              : '音色不存在'
      return {
        status: 'unavailable',
        displayName: historicalVoice?.displayName ?? identity.voiceCode,
        reason,
      }
    },
  }
}
