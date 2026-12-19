import { and, asc, desc, eq, getTableColumns, max, ne, sql } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  ttsConnectionChecks,
  ttsProviderVersions,
  ttsReferenceAssets,
  ttsVoicePreparations,
  ttsVoiceVersions,
} from '@/db/schema'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  decryptProviderApiKey,
  encryptProviderApiKey,
  providerApiKeyHint,
} from '@/modules/content/generation/provider-secret'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { getResourceStorageProvider } from '@/modules/object-storage'
import { resolveAccentVoices } from '@/modules/system-parameters/service'
import {
  type BatchAudioOptions,
  type BatchAudioSelection,
  defaultAudioKinds,
  defaultBatchAudioSelection,
} from './batch-audio-selection'
import { probeCloudSpeechConnection } from './cloud-speech-provider'
import {
  assertContextaTtsApiKey,
  assertContextaTtsBaseUrl,
  isPlainHttpTtsBaseUrl,
  probeContextaTtsConnection,
} from './contexta-tts-provider'
import {
  type ActiveTtsExecutionPreview,
  defaultFakeTtsExecutionSnapshot,
  type TtsExecutionSnapshot,
  ttsExecutionSnapshotSchema,
} from './contracts'
import { assertFishAudioBaseUrl, probeFishAudioConnection } from './fish-audio-provider'
import {
  type TtsConnectionProbe,
  type TtsGovernanceEnvironment,
  type TtsProviderVersionInput,
  ttsConnectionCheckInputSchema,
  ttsProviderArchiveInputSchema,
  ttsProviderAvailabilityInputSchema,
  ttsProviderSettingsInputSchema,
  ttsProviderVersionInputSchema,
  ttsVoiceRemovalInputSchema,
} from './governance-contracts'
import {
  assertIflytekBaseUrl,
  iflytekCredentialsHint,
  parseIflytekCredentials,
  probeIflytekConnection,
} from './iflytek-webapi-provider'
import { isTakeAwareTtsAdapter } from './provider-capabilities'
import { assertCloudSpeechUrl, speechPresetForAdapter, speechPresetModels } from './speech-presets'
import {
  assertTencentCloudTtsBaseUrl,
  parseTencentCloudTtsCredentials,
  probeTencentCloudTtsConnection,
  tencentCloudTtsCredentialsHint,
} from './tencent-cloud-tts-provider'

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { generationConfig: ['read'] })) {
    throw new ContentServiceError('没有查看模型服务的权限', 'INSUFFICIENT_PERMISSION')
  }
}

function assertWrite(actor: ContentActor): void {
  if (actor.role !== 'admin' || !hasAdminPermission(actor.role, { generationConfig: ['write'] })) {
    throw new ContentServiceError('只有管理员可以修改 TTS Provider', 'INSUFFICIENT_PERMISSION')
  }
}

function assertSelect(actor: ContentActor): void {
  if (
    !hasAdminPermission(actor.role, { generationConfig: ['read'] }) &&
    !hasAdminPermission(actor.role, { content: ['update'] })
  ) {
    throw new ContentServiceError('没有选择 TTS Provider 的权限', 'INSUFFICIENT_PERMISSION')
  }
}

function validationFailure(message: string): ContentServiceError {
  return new ContentServiceError(message, 'VALIDATION_FAILED')
}

function nextVersion(rows: Array<{ value: number | null }>): number {
  return Number(rows[0]?.value ?? 0) + 1
}

const defaultProbe: TtsConnectionProbe = (input) => {
  if (input.adapterKey === 'fake') return Promise.resolve({ status: 'passed', latencyMs: 0 })
  if (input.adapterKey === 'iflytek-webapi') return probeIflytekConnection(input)
  if (input.adapterKey === 'contexta-tts-provider') return probeContextaTtsConnection(input)
  if (input.adapterKey === 'mimo-tts' || input.adapterKey === 'qwen-audio-tts')
    return probeCloudSpeechConnection(input)
  if (input.adapterKey === 'fish-audio-tts') return probeFishAudioConnection(input)
  return probeTencentCloudTtsConnection(input)
}

function validateProviderInput(input: TtsProviderVersionInput) {
  if (input.adapterKey === 'mimo-tts' || input.adapterKey === 'qwen-audio-tts') {
    try {
      assertCloudSpeechUrl(input.adapterKey, input.baseUrl)
    } catch {
      throw validationFailure('连接地址与供应商预设不一致')
    }
    if (/[\r\n]/u.test(input.credentials)) throw validationFailure('API Key 格式不正确')
  }
  if (input.adapterKey === 'fish-audio-tts') {
    try {
      assertFishAudioBaseUrl(input.baseUrl)
    } catch {
      throw validationFailure('连接地址与供应商预设不一致')
    }
    if (/[\r\n]/u.test(input.credentials)) throw validationFailure('API Key 格式不正确')
  }
  const preset = speechPresetForAdapter(input.adapterKey)
  for (const voice of input.voices) {
    if (voice.mode === 'reference' && (!preset?.reference || !voice.referenceAssetId))
      throw validationFailure('该服务不支持上传参考音频')
    if (voice.mode === 'direct' && (voice.referenceAssetId || voice.preparationId))
      throw validationFailure('直接使用音色不能绑定参考音频')
    const wantsText = voice.mode === 'reference' && Boolean(preset?.referenceText)
    if (wantsText && !voice.referenceText) throw validationFailure('请填写参考音频的原文')
    if (!wantsText && voice.referenceText) throw validationFailure('该音色不使用参考原文')
    const models = preset ? speechPresetModels(preset, voice.mode) : []
    if (models.length > 0 && !models.includes(voice.synthesisModel ?? ''))
      throw validationFailure('音色型号与预设不一致')
  }
  if (input.adapterKey === 'iflytek-webapi') {
    try {
      assertIflytekBaseUrl(input.baseUrl)
      parseIflytekCredentials(input.credentials)
    } catch {
      throw validationFailure('讯飞 Provider 地址或凭证格式不正确')
    }
  }
  if (input.adapterKey === 'tencent-cloud-tts') {
    try {
      assertTencentCloudTtsBaseUrl(input.baseUrl)
      parseTencentCloudTtsCredentials(input.credentials)
    } catch {
      throw validationFailure('腾讯云 TTS Provider 地址或凭证格式不正确')
    }
  }
  if (input.adapterKey === 'contexta-tts-provider') {
    try {
      assertContextaTtsBaseUrl(input.baseUrl)
      assertContextaTtsApiKey(input.credentials)
    } catch {
      throw validationFailure('本地语音服务地址或密钥格式不正确')
    }
    if (
      isPlainHttpTtsBaseUrl(input.baseUrl) &&
      input.allowedEnvironments.some(
        (environment) => environment === 'staging' || environment === 'production',
      )
    ) {
      throw validationFailure('使用 HTTP 地址的语音服务只能开放给本地或测试环境')
    }
  }
  const voiceCodes = new Set(input.voices.map((voice) => voice.voiceCode))
  const supplierVoiceIds = new Set(input.voices.map((voice) => voice.supplierVoiceId))
  if (voiceCodes.size !== input.voices.length || supplierVoiceIds.size !== input.voices.length) {
    throw validationFailure('音色 Code 与供应商音色 ID 不能重复')
  }
}

export async function createTtsProviderVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = ttsProviderVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('TTS Provider 字段不正确')
  const input = parsed.data
  validateProviderInput(input)
  return db.transaction(async (tx) => {
    await lockProviderCode(input.code, tx)
    await retireProvider(input.code, tx)
    return insertProviderVersion(input, actor, tx)
  })
}

async function lockProviderCode(code: string, tx: DbTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tts-provider:${code}`}))`)
}

async function insertProviderVersion(
  input: TtsProviderVersionInput,
  actor: ContentActor,
  tx: DbTransaction,
  action = 'tts.provider_version.created',
  previousVersionId?: string,
  metadata: Record<string, unknown> = {},
) {
  const version = nextVersion(
    await tx
      .select({ value: max(ttsProviderVersions.version) })
      .from(ttsProviderVersions)
      .where(eq(ttsProviderVersions.code, input.code)),
  )
  const [provider] = await tx
    .insert(ttsProviderVersions)
    .values({
      code: input.code,
      version,
      // Speech services have only two operator-facing states: enabled or disabled.
      // Keep the shared governance enum for compatibility, but never create a TTS
      // version in its generic `draft` state.
      status: 'inactive',
      displayName: input.displayName,
      remark: input.remark,
      adapterKey: input.adapterKey,
      baseUrl: input.baseUrl,
      allowedEnvironments: [...new Set(input.allowedEnvironments)],
      capabilities: {
        synthesis: true,
        languages: ['en'],
      },
      encryptedCredentials: encryptProviderApiKey(input.credentials),
      credentialsHint:
        input.adapterKey === 'iflytek-webapi'
          ? iflytekCredentialsHint(input.credentials)
          : input.adapterKey === 'tencent-cloud-tts'
            ? tencentCloudTtsCredentialsHint(input.credentials)
            : providerApiKeyHint(input.credentials),
      createdByAdminUserId: actor.adminUserId,
    })
    .returning()
  if (!provider) throw new Error('TTS Provider version insert failed')
  const voices = []
  for (const voice of input.voices) {
    let preparationId = voice.preparationId
    if (voice.referenceAssetId) {
      const [asset] = await tx
        .select()
        .from(ttsReferenceAssets)
        .where(eq(ttsReferenceAssets.id, voice.referenceAssetId))
      if (!asset) throw validationFailure('参考音频不存在，请重新上传')
      if (preparationId) {
        const [preparation] = await tx
          .select()
          .from(ttsVoicePreparations)
          .where(eq(ttsVoicePreparations.id, preparationId))
        if (
          !preparation ||
          preparation.referenceAssetId !== asset.id ||
          preparation.targetModel !== voice.synthesisModel
        )
          throw validationFailure('音色准备任务与参考音频不一致')
      } else if (input.adapterKey === 'qwen-audio-tts') {
        const [preparation] = await tx
          .insert(ttsVoicePreparations)
          .values({
            providerVersionId: provider.id,
            referenceAssetId: asset.id,
            targetModel: voice.synthesisModel as string,
            prefix: `el${asset.id.replaceAll('-', '').slice(0, 8)}`,
            createdByAdminUserId: actor.adminUserId,
          })
          .returning()
        preparationId = preparation?.id ?? null
      }
    }
    const voiceVersion = nextVersion(
      await tx
        .select({ value: max(ttsVoiceVersions.version) })
        .from(ttsVoiceVersions)
        .where(
          and(
            eq(ttsVoiceVersions.providerCode, provider.code),
            eq(ttsVoiceVersions.voiceCode, voice.voiceCode),
          ),
        ),
    )
    const [created] = await tx
      .insert(ttsVoiceVersions)
      .values({
        ...voice,
        status: 'inactive',
        preparationId,
        version: voiceVersion,
        providerCode: provider.code,
        providerVersionId: provider.id,
        allowedEnvironments: provider.allowedEnvironments,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning(voiceColumns)
    if (!created) throw new Error('TTS Voice version insert failed')
    voices.push(created)
  }
  await appendAuditLog(
    actor,
    {
      action,
      targetType: 'tts_provider_version',
      targetId: provider.id,
      metadata: {
        code: provider.code,
        version: provider.version,
        adapterKey: provider.adapterKey,
        voiceCount: voices.length,
        ...(previousVersionId ? { previousVersionId } : {}),
        ...metadata,
      },
    },
    tx,
  )
  return { id: provider.id, provider, voices }
}

function voiceInput(voice: TtsVoice): TtsProviderVersionInput['voices'][number] {
  return {
    voiceCode: voice.voiceCode,
    supplierVoiceId: voice.supplierVoiceId,
    displayName: voice.displayName,
    language: 'en',
    mode: voice.mode,
    synthesisModel: voice.synthesisModel,
    referenceAssetId: voice.referenceAssetId,
    referenceText: voice.referenceText,
    preparationId: voice.preparationId,
  }
}

/** Voice edits create a new service/voice version; previously frozen executions remain intact. */
export async function saveTtsVoice(
  providerVersionId: string,
  rawVoice: unknown,
  actor: ContentActor,
  voiceVersionId?: string,
) {
  assertWrite(actor)
  return db.transaction(async (tx) => {
    const provider = await loadManageableProvider(providerVersionId, tx)
    const voices = await tx
      .select(voiceColumns)
      .from(ttsVoiceVersions)
      .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
    const previous = voiceVersionId ? voices.find((voice) => voice.id === voiceVersionId) : null
    if (voiceVersionId && !previous)
      throw new ContentServiceError('音色已更新，请刷新后重试', 'INVALID_STATE')
    const newVoice =
      typeof rawVoice === 'object' && rawVoice ? (rawVoice as Record<string, unknown>) : {}
    const reusablePreparation =
      previous?.mode === 'reference' &&
      newVoice.mode === 'reference' &&
      previous.referenceAssetId === newVoice.referenceAssetId &&
      previous.synthesisModel === newVoice.synthesisModel
        ? previous.preparationId
        : null
    const parsed = ttsProviderVersionInputSchema.safeParse({
      code: provider.code,
      displayName: provider.displayName,
      remark: provider.remark,
      adapterKey: provider.adapterKey,
      baseUrl: provider.baseUrl,
      allowedEnvironments: provider.allowedEnvironments,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
      voices: [
        ...voices.filter((voice) => voice.id !== previous?.id).map(voiceInput),
        {
          ...newVoice,
          preparationId: reusablePreparation,
          ...(previous ? { voiceCode: previous.voiceCode } : {}),
        },
      ],
    })
    if (!parsed.success) throw validationFailure('音色配置不正确')
    validateProviderInput(parsed.data)
    await retireProvider(provider.code, tx)
    const created = await insertProviderVersion(
      parsed.data,
      actor,
      tx,
      previous ? 'tts.voice.updated' : 'tts.voice.created',
      provider.id,
    )
    await carryProviderValidation(provider, created, tx)
    return { id: created.id }
  })
}

async function loadManageableProvider(providerVersionId: string, tx: DbTransaction) {
  const [identity] = await tx
    .select({ code: ttsProviderVersions.code })
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, providerVersionId))
  if (!identity) throw new ContentServiceError('语音服务不存在', 'NOT_FOUND')
  await lockProviderCode(identity.code, tx)
  const [provider] = await tx
    .select()
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.id, providerVersionId))
    .for('update')
  if (!provider || provider.archivedAt)
    throw new ContentServiceError('语音服务已删除', 'INVALID_STATE')
  const [latest] = await tx
    .select({ version: max(ttsProviderVersions.version) })
    .from(ttsProviderVersions)
    .where(eq(ttsProviderVersions.code, provider.code))
  if (latest?.version !== provider.version) {
    throw new ContentServiceError('语音服务已更新，请刷新后重试', 'INVALID_STATE')
  }
  return provider
}

/** Snapshot a current connection for an explicit preview; inactive connections are allowed. */
export async function loadTtsPreviewConnection(providerVersionId: string, actor: ContentActor) {
  assertWrite(actor)
  return db.transaction(async (tx) => {
    const provider = await loadManageableProvider(providerVersionId, tx)
    if (!provider.allowedEnvironments.includes(getServerEnvironment().APP_ENV))
      throw new ContentServiceError('该语音服务不可用于当前环境', 'INVALID_STATE')
    return {
      adapterKey: provider.adapterKey,
      providerCode: provider.code,
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
    }
  })
}

async function retireProvider(code: string, tx: DbTransaction) {
  await tx
    .update(ttsProviderVersions)
    .set({ status: 'inactive' })
    .where(eq(ttsProviderVersions.code, code))
  await tx
    .update(ttsVoiceVersions)
    .set({ status: 'inactive' })
    .where(eq(ttsVoiceVersions.providerCode, code))
}

export async function updateTtsProviderSettings(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = ttsProviderSettingsInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('语音服务配置不正确')
  return db.transaction(async (tx) => {
    const provider = await loadManageableProvider(parsed.data.providerVersionId, tx)
    const voices = await tx
      .select(voiceColumns)
      .from(ttsVoiceVersions)
      .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
    const input = {
      ...parsed.data,
      code: provider.code,
      credentials: parsed.data.credentials ?? decryptProviderApiKey(provider.encryptedCredentials),
      voices: voices.map(voiceInput),
    }
    if (input.adapterKey !== provider.adapterKey && !parsed.data.credentials) {
      throw validationFailure('更换接入协议时请填写新凭证')
    }
    validateProviderInput(input)
    const connectionChanged =
      input.adapterKey !== provider.adapterKey ||
      input.baseUrl !== provider.baseUrl ||
      Boolean(parsed.data.credentials) ||
      [...input.allowedEnvironments].sort().join() !==
        [...provider.allowedEnvironments].sort().join()
    const enrollmentChanged =
      input.adapterKey !== provider.adapterKey ||
      input.baseUrl !== provider.baseUrl ||
      Boolean(parsed.data.credentials)
    if (enrollmentChanged && input.adapterKey === 'qwen-audio-tts') {
      // A changed account/workspace must enroll its own voices. Historic identities remain frozen.
      input.voices = input.voices.map((voice) =>
        voice.mode === 'reference' ? { ...voice, preparationId: null } : voice,
      )
    }
    await retireProvider(provider.code, tx)
    const created = await insertProviderVersion(
      input,
      actor,
      tx,
      'tts.provider.updated',
      provider.id,
    )
    if (!connectionChanged) await carryProviderValidation(provider, created, tx)
    return { id: created.id, requiresCheck: connectionChanged }
  })
}

async function carryProviderValidation(
  provider: typeof ttsProviderVersions.$inferSelect,
  created: Awaited<ReturnType<typeof insertProviderVersion>>,
  tx: DbTransaction,
) {
  const validation = {
    // A copied TTS version is either enabled with the previous active service or
    // disabled. The shared governance enum still contains `draft` for other
    // domains, but it is not a TTS lifecycle state.
    status: provider.status === 'active' ? ('active' as const) : ('inactive' as const),
    validationStatus: provider.validationStatus,
    validationSummary: provider.validationSummary,
    validatedAt: provider.validatedAt,
    validatedByAdminUserId: provider.validatedByAdminUserId,
    activatedAt: provider.activatedAt,
    activatedByAdminUserId: provider.activatedByAdminUserId,
  }
  await tx.update(ttsProviderVersions).set(validation).where(eq(ttsProviderVersions.id, created.id))
  await tx
    .update(ttsVoiceVersions)
    .set(validation)
    .where(eq(ttsVoiceVersions.providerVersionId, created.id))
  const checks = await tx
    .select()
    .from(ttsConnectionChecks)
    .where(eq(ttsConnectionChecks.providerVersionId, provider.id))
  if (checks.length)
    await tx.insert(ttsConnectionChecks).values(
      checks.map(({ id: _id, ...check }) => ({
        ...check,
        providerVersionId: created.id,
        summary: { ...check.summary, inheritedFromProviderVersionId: provider.id },
      })),
    )
}

export async function removeTtsVoice(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = ttsVoiceRemovalInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('音色删除参数不正确')
  return db.transaction(async (tx) => {
    const provider = await loadManageableProvider(parsed.data.providerVersionId, tx)
    const voices = await tx
      .select(voiceColumns)
      .from(ttsVoiceVersions)
      .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
    const removed = voices.find((voice) => voice.id === parsed.data.voiceVersionId)
    if (!removed) throw new ContentServiceError('音色不属于当前语音服务', 'NOT_FOUND')
    await retireProvider(provider.code, tx)
    const created = await insertProviderVersion(
      {
        code: provider.code,
        displayName: provider.displayName,
        remark: provider.remark,
        adapterKey: provider.adapterKey as TtsProviderVersionInput['adapterKey'],
        baseUrl: provider.baseUrl,
        allowedEnvironments: provider.allowedEnvironments as TtsGovernanceEnvironment[],
        credentials: decryptProviderApiKey(provider.encryptedCredentials),
        voices: voices.filter((voice) => voice.id !== removed.id).map(voiceInput),
      },
      actor,
      tx,
      'tts.voice.removed',
      provider.id,
      {
        removedVoiceVersionId: removed.id,
        removedVoiceCode: removed.voiceCode,
        removedVoiceName: removed.displayName,
      },
    )
    await carryProviderValidation(provider, created, tx)
    return { id: created.id }
  })
}

export async function archiveTtsProvider(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = ttsProviderArchiveInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('语音服务删除参数不正确')
  return db.transaction(async (tx) => {
    const provider = await loadManageableProvider(parsed.data.providerVersionId, tx)
    await retireProvider(provider.code, tx)
    await tx
      .update(ttsProviderVersions)
      .set({ archivedAt: new Date() })
      .where(eq(ttsProviderVersions.id, provider.id))
    await appendAuditLog(
      actor,
      {
        action: 'tts.provider.archived',
        targetType: 'tts_provider_version',
        targetId: provider.id,
        metadata: { code: provider.code, version: provider.version },
      },
      tx,
    )
    return { id: provider.id }
  })
}

export async function checkTtsProviderConnection(
  rawInput: unknown,
  actor: ContentActor,
  probe: TtsConnectionProbe = defaultProbe,
) {
  assertWrite(actor)
  const parsed = ttsConnectionCheckInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('TTS 连接检查参数不正确')
  const provider = await db.transaction((tx) =>
    loadManageableProvider(parsed.data.providerVersionId, tx),
  )
  if (!provider.allowedEnvironments.includes(parsed.data.environment)) {
    throw new ContentServiceError('TTS Provider 未向当前环境开放', 'INVALID_STATE')
  }
  const voices = await db
    .select({
      supplierVoiceId: ttsVoiceVersions.supplierVoiceId,
    })
    .from(ttsVoiceVersions)
    .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
  const startedAt = Date.now()
  let result: Awaited<ReturnType<TtsConnectionProbe>>
  try {
    result = await probe({
      adapterKey: provider.adapterKey as TtsProviderVersionInput['adapterKey'],
      baseUrl: provider.baseUrl,
      credentials: decryptProviderApiKey(provider.encryptedCredentials),
      environment: parsed.data.environment,
      voices,
    })
  } catch {
    result = { status: 'failed', errorCode: 'CONNECTION_FAILED' }
  }
  const checkedAt = new Date()
  const latencyMs = result.latencyMs ?? Math.max(0, Date.now() - startedAt)
  return db.transaction(async (tx) => {
    await loadManageableProvider(provider.id, tx)
    await tx.insert(ttsConnectionChecks).values({
      providerVersionId: provider.id,
      environment: parsed.data.environment,
      status: result.status,
      latencyMs,
      errorCode: result.errorCode,
      summary: {
        adapterKey: provider.adapterKey,
        voiceCount: voices.length,
        validationScope: 'protocol_and_registered_voices',
        productionAcceptance: 'pending',
      },
      checkedByAdminUserId: actor.adminUserId,
      checkedAt,
    })
    await tx
      .update(ttsProviderVersions)
      .set({
        validationStatus: result.status,
        validationSummary: {
          environment: parsed.data.environment,
          errorCode: result.errorCode ?? null,
          voiceCount: voices.length,
          validationScope: 'protocol_and_registered_voices',
          productionAcceptance: 'pending',
        },
        validatedAt: checkedAt,
        validatedByAdminUserId: actor.adminUserId,
      })
      .where(eq(ttsProviderVersions.id, provider.id))
    await tx
      .update(ttsVoiceVersions)
      .set({
        validationStatus: result.status,
        validationSummary: { providerCheck: result.status },
        validatedAt: checkedAt,
        validatedByAdminUserId: actor.adminUserId,
      })
      .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
    await appendAuditLog(
      actor,
      {
        action: 'tts.provider_connection.checked',
        targetType: 'tts_provider_version',
        targetId: provider.id,
        metadata: {
          environment: parsed.data.environment,
          status: result.status,
          errorCode: result.errorCode ?? null,
          latencyMs,
        },
      },
      tx,
    )
    return { id: provider.id, ...result, latencyMs }
  })
}

export async function setTtsProviderAvailability(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = ttsProviderAvailabilityInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationFailure('TTS Provider 状态参数不正确')
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tts-provider:active'))`)
    const provider = await loadManageableProvider(parsed.data.providerVersionId, tx)
    if (parsed.data.enabled && provider.validationStatus !== 'passed') {
      throw new ContentServiceError('TTS Provider 通过连接检查后才能启用', 'INVALID_STATE')
    }
    // One service is active at a time (ADR 0077): enabling this one retires whichever was active.
    const replaced = parsed.data.enabled
      ? await tx
          .update(ttsProviderVersions)
          .set({ status: 'inactive' })
          .where(
            and(eq(ttsProviderVersions.status, 'active'), ne(ttsProviderVersions.id, provider.id)),
          )
          .returning({ id: ttsProviderVersions.id, code: ttsProviderVersions.code })
      : []
    if (parsed.data.enabled) {
      await tx
        .update(ttsVoiceVersions)
        .set({ status: 'inactive' })
        .where(
          and(
            eq(ttsVoiceVersions.status, 'active'),
            ne(ttsVoiceVersions.providerVersionId, provider.id),
          ),
        )
    }
    const status = parsed.data.enabled ? 'active' : 'inactive'
    const now = new Date()
    await tx
      .update(ttsProviderVersions)
      .set({
        status,
        ...(parsed.data.enabled
          ? { activatedAt: now, activatedByAdminUserId: actor.adminUserId }
          : {}),
      })
      .where(eq(ttsProviderVersions.id, provider.id))
    await tx
      .update(ttsVoiceVersions)
      .set({
        status,
        ...(parsed.data.enabled
          ? { activatedAt: now, activatedByAdminUserId: actor.adminUserId }
          : {}),
      })
      .where(eq(ttsVoiceVersions.providerVersionId, provider.id))
    await appendAuditLog(
      actor,
      {
        action: parsed.data.enabled ? 'tts.provider.activated' : 'tts.provider.deactivated',
        targetType: 'tts_provider_version',
        targetId: provider.id,
        metadata: {
          code: provider.code,
          version: provider.version,
          ...(replaced.length ? { replacedProviderVersions: replaced } : {}),
        },
      },
      tx,
    )
    return { id: provider.id, status, displayName: provider.displayName }
  })
}

const { accent: _historicalAccent, ...voiceColumns } = getTableColumns(ttsVoiceVersions)
type TtsVoice = Omit<typeof ttsVoiceVersions.$inferSelect, 'accent'>

export async function loadBatchAudioOptions(
  environment: TtsGovernanceEnvironment,
  actor: ContentActor,
  handle: DbHandle = db,
): Promise<BatchAudioOptions | null> {
  assertSelect(actor)
  if (getServerEnvironment().TTS_FAKE_AUDIO_ENABLED) {
    return {
      providerName: '模拟音频',
      accents: { american: { voiceName: '模拟音色' } },
    }
  }
  const { provider, accents } = await resolveAccentVoices(handle, environment)
  if (!provider) return null
  const options: BatchAudioOptions['accents'] = {}
  for (const accent of ['american', 'british'] as const) {
    const result = accents[accent]
    if (result.status === 'usable') options[accent] = { voiceName: result.voice.displayName }
  }
  return { providerName: provider.displayName, accents: options }
}

/**
 * A batch confirmed before the card has no choice of its own. It takes the card defaults for
 * every accent given a voice, so an unusable voice fails as it does on a confirmed selection.
 */
export async function loadHistoricalBatchAudioSelection(
  environment: TtsGovernanceEnvironment,
  actor: ContentActor,
  handle: DbHandle = db,
): Promise<BatchAudioSelection> {
  if (getServerEnvironment().TTS_FAKE_AUDIO_ENABLED)
    return defaultBatchAudioSelection(await loadBatchAudioOptions(environment, actor, handle))
  assertSelect(actor)
  const { accents } = await resolveAccentVoices(handle, environment)
  return {
    enabled: true,
    accents: {
      ...(accents.american.status === 'unset'
        ? {}
        : { american: { ...defaultAudioKinds.american } }),
      ...(accents.british.status === 'unset' ? {} : { british: { ...defaultAudioKinds.british } }),
    },
  }
}

export async function validateBatchAudioSelection(
  selection: BatchAudioSelection,
  environment: TtsGovernanceEnvironment,
  actor: ContentActor,
  handle: DbHandle,
): Promise<BatchAudioSelection> {
  await handle.execute(sql`select pg_advisory_xact_lock(hashtext('tts-provider:active'))`)
  const options = await loadBatchAudioOptions(environment, actor, handle)
  if (!options) return { enabled: false, accents: {} }
  for (const accent of ['american', 'british'] as const) {
    if (selection.enabled && selection.accents[accent] && !options.accents[accent]) {
      throw new ContentServiceError(
        '语音服务或口音音色已更新，请刷新后重新确认',
        'VALIDATION_FAILED',
      )
    }
  }
  return selection
}

/** Read-only summary for confirmation dialogs; carries names only, never codes or ids. */
export async function getActiveTtsExecutionPreview(
  environment: TtsGovernanceEnvironment,
  actor: ContentActor,
): Promise<ActiveTtsExecutionPreview> {
  assertSelect(actor)
  if (getServerEnvironment().TTS_FAKE_AUDIO_ENABLED) return { mode: 'fake' }
  const { provider, accents } = await resolveAccentVoices(db, environment)
  if (!provider) return { mode: 'unavailable' }
  return {
    mode: 'service',
    providerName: provider.displayName,
    takeAware: isTakeAwareTtsAdapter(provider.adapterKey),
    voices: Object.fromEntries(
      Object.entries(accents).flatMap(([accent, result]) => {
        if (result.status !== 'usable') return []
        const voice = result.voice
        return [
          [
            accent,
            voice.synthesisModel
              ? `${voice.displayName} · ${voice.synthesisModel}`
              : voice.displayName,
          ],
        ]
      }),
    ),
  }
}

export const TTS_ACCENT_VOICE_UNAVAILABLE = 'TTS_ACCENT_VOICE_UNAVAILABLE'

type AccentVoiceFailure = { accent: TtsAccentRequirement; message: string }

type ActiveTtsExecutionPlan = (
  | {
      ok: true
      snapshot: TtsExecutionSnapshot
      coveredAccents: TtsAccentRequirement[]
      voiceVersionIds: Partial<Record<TtsAccentRequirement, string>>
      skippedAccents: TtsAccentRequirement[]
    }
  | { ok: false }
) & { voiceFailures: AccentVoiceFailure[] }

/** Freeze the service and voice versions selected by current business parameters. */
export async function planActiveTtsExecution(
  environment: TtsGovernanceEnvironment,
  requiredAccents: TtsAccentRequirement[],
  actor: ContentActor,
  handle: DbHandle = db,
  configuration?: Awaited<ReturnType<typeof resolveAccentVoices>>,
): Promise<ActiveTtsExecutionPlan> {
  assertSelect(actor)
  await handle.execute(sql`select pg_advisory_xact_lock(hashtext('tts-provider:active'))`)
  const accents = [...new Set(requiredAccents)]
  if (getServerEnvironment().TTS_FAKE_AUDIO_ENABLED) {
    const storage = { adapterKey: (await getResourceStorageProvider('content', handle)).adapterKey }
    return {
      ok: true,
      snapshot: ttsExecutionSnapshotSchema.parse({ ...defaultFakeTtsExecutionSnapshot, storage }),
      coveredAccents: accents,
      voiceVersionIds: {},
      skippedAccents: [],
      voiceFailures: [],
    }
  }
  const { provider, accents: configured } =
    configuration ?? (await resolveAccentVoices(handle, environment))
  const voiceFailures: AccentVoiceFailure[] = []
  const covered = accents.flatMap((accent) => {
    const result = configured[accent]
    if (result.status === 'unavailable') {
      const label = accent === 'american' ? '美音' : '英音'
      voiceFailures.push({
        accent,
        message: `${label}音色「${result.displayName}」已不可用（${result.reason}）。请在「系统参数 · 口音音色」重新设置后重试。`,
      })
    }
    return result.status === 'usable' ? [{ accent, voice: result.voice }] : []
  })
  if (!provider || !covered.length) return { ok: false, voiceFailures }
  const coveredAccents = covered.map(({ accent }) => accent)
  const storage = { adapterKey: (await getResourceStorageProvider('content', handle)).adapterKey }
  const references = await handle
    .select({ id: ttsReferenceAssets.id, sha256: ttsReferenceAssets.sha256 })
    .from(ttsReferenceAssets)
  return {
    ok: true,
    snapshot: ttsExecutionSnapshotSchema.parse({
      schemaVersion: 'tts-execution-snapshot.v4',
      provider: {
        adapterKey: provider.adapterKey,
        providerCode: provider.code,
        providerVersionId: provider.id,
        displayName: provider.displayName,
      },
      voices: [...new Set(covered.map(({ voice }) => voice))].map((voice) => ({
        voiceCode: voice.voiceCode,
        voiceVersionId: voice.id,
        displayName: voice.displayName,
        supplierVoiceId:
          speechPresetForAdapter(provider.adapterKey)?.referencePerRequest &&
          voice.mode === 'reference'
            ? null
            : voice.supplierVoiceId,
        synthesisModel: voice.synthesisModel,
        mode: voice.mode,
        reference: voice.referenceAssetId
          ? {
              ...freezeReference(voice.referenceAssetId, references),
              ...(voice.referenceText ? { text: voice.referenceText } : {}),
            }
          : null,
      })),
      storage,
    }),
    coveredAccents,
    voiceVersionIds: Object.fromEntries(covered.map(({ accent, voice }) => [accent, voice.id])),
    skippedAccents: accents.filter((accent) => configured[accent].status === 'unset'),
    voiceFailures,
  }
}

function freezeReference(id: string, references: Array<{ id: string; sha256: string }>) {
  const reference = references.find((row) => row.id === id)
  if (!reference) throw new ContentServiceError('音色参考音频不存在', 'INVALID_STATE')
  return { assetId: reference.id, sha256: reference.sha256 }
}

export class NoUsableTtsVoiceError extends ContentServiceError {
  constructor(
    message: string,
    readonly skippedAccents: boolean,
  ) {
    super(message, 'INVALID_STATE')
  }
}

/** Explicit requests need at least one usable voice. */
export async function resolveActiveTtsExecution(
  environment: TtsGovernanceEnvironment,
  requiredAccents: TtsAccentRequirement[],
  actor: ContentActor,
  handle: DbHandle = db,
  configuration?: Awaited<ReturnType<typeof resolveAccentVoices>>,
) {
  const plan = await planActiveTtsExecution(
    environment,
    requiredAccents,
    actor,
    handle,
    configuration,
  )
  if (plan.ok) return plan
  throw new NoUsableTtsVoiceError(
    plan.voiceFailures[0]?.message ?? '所需口音未设置音色，请在「系统参数 · 口音音色」中设置',
    plan.voiceFailures.length === 0,
  )
}

export async function getTtsGovernanceWorkbench(
  environment: TtsGovernanceEnvironment,
  actor: ContentActor,
) {
  assertRead(actor)
  const providers = await db
    .select()
    .from(ttsProviderVersions)
    .orderBy(asc(ttsProviderVersions.code), desc(ttsProviderVersions.version))
  const voices = await db
    .select(voiceColumns)
    .from(ttsVoiceVersions)
    .orderBy(asc(ttsVoiceVersions.providerCode), asc(ttsVoiceVersions.voiceCode))
  const checks = await db
    .select()
    .from(ttsConnectionChecks)
    .where(eq(ttsConnectionChecks.environment, environment))
    .orderBy(desc(ttsConnectionChecks.checkedAt))
  const latest = new Map<string, (typeof providers)[number]>()
  for (const provider of providers) {
    if (!latest.has(provider.code)) latest.set(provider.code, provider)
  }
  const currentProviders = [...latest.values()].filter((provider) => !provider.archivedAt)
  const currentIds = new Set(currentProviders.map((provider) => provider.id))
  const preparations = await db.select().from(ttsVoicePreparations)
  const references = await db
    .select({
      id: ttsReferenceAssets.id,
      fileName: ttsReferenceAssets.fileName,
      durationMs: ttsReferenceAssets.durationMs,
      sha256: ttsReferenceAssets.sha256,
    })
    .from(ttsReferenceAssets)
  return {
    environment,
    canWrite:
      actor.role === 'admin' && hasAdminPermission(actor.role, { generationConfig: ['write'] }),
    providers: currentProviders.map(({ encryptedCredentials: _secret, ...provider }) => ({
      ...provider,
      capabilities: {
        synthesis: provider.capabilities.synthesis,
        languages: provider.capabilities.languages,
      },
      credentialsConfigured: true,
      latestConnection: checks.find((check) => check.providerVersionId === provider.id) ?? null,
    })),
    voices: voices
      .filter((voice) => currentIds.has(voice.providerVersionId))
      .map((voice) => ({
        ...voice,
        preparationState: voice.preparationId
          ? (preparations.find((row) => row.id === voice.preparationId)?.state ?? 'failed')
          : ('ready' as const),
        preparationError:
          preparations.find((row) => row.id === voice.preparationId)?.errorCode ?? null,
        reference: references.find((row) => row.id === voice.referenceAssetId) ?? null,
      })),
  }
}
