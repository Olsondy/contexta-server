import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { ttsProviderVersions, ttsVoicePreparations, ttsVoiceVersions } from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { decryptProviderApiKey } from '@/modules/content/generation/provider-secret'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { CloudSpeechClient } from './cloud-speech-provider'
import { TtsProviderError } from './provider-error'
import { loadTtsReference } from './reference-audio'

/** A lost create response is never retried automatically: enrollment may have charged/created. */
export async function processNextTtsVoicePreparation(
  options: {
    signal?: AbortSignal
    client?: (
      provider: typeof ttsProviderVersions.$inferSelect,
    ) => Pick<CloudSpeechClient, 'createVoice' | 'queryVoice'>
  } = {},
) {
  if (options.signal?.aborted) return { status: 'idle' as const }
  const claim = await db.transaction(async (tx) => {
    await tx.execute(
      sql`update tts_voice_preparations set state = 'unknown', error_code = 'TTS_ENROLLMENT_UNCONFIRMED', lease_token = null, lease_until = null, updated_at = now() where state = 'submitting' and lease_until < now()`,
    )
    const rows = await tx.execute<{ id: string }>(sql`
      select p.id from tts_voice_preparations p
      where p.state in ('pending', 'preparing') and p.next_attempt_at <= now()
      and (p.lease_until is null or p.lease_until < now())
      and exists (select 1 from tts_voice_versions v join tts_provider_versions s on s.id = v.provider_version_id
        where v.preparation_id = p.id and s.archived_at is null
        and s.allowed_environments @> ${JSON.stringify([getServerEnvironment().APP_ENV])}::jsonb
        and not exists (select 1 from tts_provider_versions newer where newer.code = s.code and newer.version > s.version))
      order by p.next_attempt_at, p.created_at for update of p skip locked limit 1`)
    if (!rows[0]) return null
    const token = randomUUID()
    const [preparation] = await tx
      .update(ttsVoicePreparations)
      .set({ leaseToken: token, leaseUntil: new Date(Date.now() + 180_000), updatedAt: new Date() })
      .where(eq(ttsVoicePreparations.id, rows[0].id))
      .returning()
    if (!preparation) return null
    const [provider] = await tx
      .select()
      .from(ttsProviderVersions)
      .where(eq(ttsProviderVersions.id, preparation.providerVersionId))
    return provider ? { preparation, provider, token } : null
  })
  if (!claim) return { status: 'idle' as const }
  const { preparation, provider, token } = claim
  let state: typeof preparation.state = preparation.state
  let supplierVoiceId = preparation.supplierVoiceId
  let errorCode: string | null = null
  let creating = false
  try {
    const client =
      options.client?.(provider) ??
      new CloudSpeechClient({
        adapterKey: 'qwen-audio-tts',
        providerCode: provider.code,
        baseUrl: provider.baseUrl,
        credentials: decryptProviderApiKey(provider.encryptedCredentials),
      })
    if (!supplierVoiceId) {
      const reference = await loadTtsReference(preparation.referenceAssetId)
      const [owned] = await db
        .update(ttsVoicePreparations)
        .set({ state: 'submitting' })
        .where(
          and(
            eq(ttsVoicePreparations.id, preparation.id),
            eq(ttsVoicePreparations.leaseToken, token),
          ),
        )
        .returning({ id: ttsVoicePreparations.id })
      if (!owned) return { status: 'superseded' as const, preparationId: preparation.id }
      creating = true
      supplierVoiceId = await client.createVoice(
        { model: preparation.targetModel, prefix: preparation.prefix, audio: reference.dataUri },
        options.signal,
      )
      // Persist the remote identity before polling, so restart can only query this identity.
      const [saved] = await db
        .update(ttsVoicePreparations)
        .set({ state: 'preparing', supplierVoiceId })
        .where(
          and(
            eq(ttsVoicePreparations.id, preparation.id),
            eq(ttsVoicePreparations.leaseToken, token),
          ),
        )
        .returning({ id: ttsVoicePreparations.id })
      if (!saved) return { status: 'superseded' as const, preparationId: preparation.id }
      creating = false
    }
    const result = await client.queryVoice(supplierVoiceId, options.signal)
    if (result.target_model && result.target_model !== preparation.targetModel) {
      state = 'failed'
      errorCode = 'TTS_ENROLLMENT_MODEL_MISMATCH'
    } else if (result.status === 'OK') state = 'ready'
    else if (result.status === 'UNDEPLOYED') {
      state = 'failed'
      errorCode = 'TTS_ENROLLMENT_UNDEPLOYED'
    } else if (Date.now() - preparation.createdAt.getTime() > 24 * 60 * 60_000) {
      state = 'failed'
      errorCode = 'TTS_ENROLLMENT_NOT_READY'
    } else state = 'preparing'
  } catch (error) {
    errorCode = error instanceof TtsProviderError ? error.code : 'TTS_PREPARATION_FAILED'
    // Only an explicit 4xx (except timeout/rate-limit) proves that create was rejected.
    const definiteRejection =
      error instanceof TtsProviderError &&
      /^TTS_HTTP_4\d\d$/u.test(error.code) &&
      !['TTS_HTTP_408', 'TTS_HTTP_429'].includes(error.code)
    state = creating
      ? definiteRejection
        ? 'failed'
        : 'unknown'
      : supplierVoiceId &&
          error instanceof TtsProviderError &&
          error.retryable &&
          Date.now() - preparation.createdAt.getTime() < 24 * 60 * 60_000
        ? 'preparing'
        : 'failed'
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`tts-provider:${provider.code}`}))`,
    )
    const [saved] = await tx
      .update(ttsVoicePreparations)
      .set({
        state,
        supplierVoiceId,
        errorCode,
        leaseToken: null,
        leaseUntil: null,
        updatedAt: new Date(),
        nextAttemptAt: new Date(Date.now() + 30_000),
      })
      .where(
        and(
          eq(ttsVoicePreparations.id, preparation.id),
          eq(ttsVoicePreparations.leaseToken, token),
        ),
      )
      .returning()
    if (!saved) return
    if (state !== 'preparing')
      await appendAuditLog(
        {
          adminUserId: preparation.createdByAdminUserId,
          requestId: `tts-preparation-${preparation.id}`,
        },
        {
          action: `tts.voice_preparation.${state}`,
          targetType: 'tts_voice_preparation',
          targetId: preparation.id,
          metadata: { state, errorCode, supplierVoiceId },
        },
        tx,
      )
  })
  return { status: state, preparationId: preparation.id }
}

export async function retryTtsVoicePreparation(
  voiceVersionId: string,
  supplierVoiceId: string | undefined,
  actor: ContentActor,
) {
  if (actor.role !== 'admin' || !hasAdminPermission(actor.role, { generationConfig: ['write'] }))
    throw new ContentServiceError('没有修改音色的权限', 'INSUFFICIENT_PERMISSION')
  if (supplierVoiceId && (supplierVoiceId.length > 240 || /[\r\n]/u.test(supplierVoiceId)))
    throw new ContentServiceError('供应商音色 ID 不正确', 'VALIDATION_FAILED')
  return db.transaction(async (tx) => {
    const [voice] = await tx
      .select()
      .from(ttsVoiceVersions)
      .where(eq(ttsVoiceVersions.id, voiceVersionId))
    if (!voice?.preparationId) throw new ContentServiceError('该音色不需要准备', 'INVALID_STATE')
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`tts-provider:${voice.providerCode}`}))`,
    )
    const [current] = await tx
      .select()
      .from(ttsProviderVersions)
      .where(eq(ttsProviderVersions.code, voice.providerCode))
      .orderBy(sql`${ttsProviderVersions.version} desc`)
      .limit(1)
    if (!current || current.archivedAt || current.id !== voice.providerVersionId)
      throw new ContentServiceError('音色已更新，请刷新后重试', 'INVALID_STATE')
    const [preparation] = await tx
      .select()
      .from(ttsVoicePreparations)
      .where(eq(ttsVoicePreparations.id, voice.preparationId))
      .for('update')
    if (!preparation || !['failed', 'unknown'].includes(preparation.state))
      throw new ContentServiceError('当前音色无需重试', 'INVALID_STATE')
    if (preparation.state === 'unknown' && !supplierVoiceId && !preparation.supplierVoiceId)
      throw new ContentServiceError(
        '提交结果未确认，请先从供应商查到音色 ID 后填写',
        'INVALID_STATE',
      )
    const identity = preparation.supplierVoiceId ?? supplierVoiceId ?? null
    await tx
      .update(ttsVoicePreparations)
      .set({
        state: identity ? 'preparing' : 'pending',
        supplierVoiceId: identity,
        errorCode: null,
        nextAttemptAt: new Date(),
        leaseToken: null,
        leaseUntil: null,
      })
      .where(eq(ttsVoicePreparations.id, preparation.id))
    await appendAuditLog(
      actor,
      {
        action: 'tts.voice_preparation.retried',
        targetType: 'tts_voice_preparation',
        targetId: preparation.id,
        metadata: { supplierVoiceId: identity },
      },
      tx,
    )
  })
}
