import { randomInt } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { systemParameterOverrides } from '@/db/schema/system-parameters'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import { loadTtsVoiceCatalogue } from '@/modules/content/tts/voice-catalog'
import {
  type StorageBackend,
  type StorageRoutingOverrides,
  storageBackendSchema,
  storageRoutingOverridesSchema,
} from '@/modules/object-storage/routing-policy'
import {
  type StoreConfiguration,
  storeConfigurationParameter,
  storeConfigurationSchema,
} from '@/modules/purchases/domain'
import {
  type AccentVoiceSettings,
  accentVoicesParameter,
  avatarUploadLimitParameter as definition,
  storageRoutingParameter,
  trialWordCountParameter,
} from './registry'

type Actor = { adminUserId: string; role: AdminRole; requestId?: string }

const parameterSnapshot = {
  // postgres-js already decodes JSON; preserve scalar strings instead of parsing them twice.
  value: sql<unknown>`${systemParameterOverrides.value}`,
  revision: systemParameterOverrides.revision,
}

export class SystemParameterError extends Error {}

function authorize(actor: Actor) {
  if (!hasAdminPermission(actor.role, { rewardRule: ['write'] }))
    throw new SystemParameterError('当前角色无权管理系统参数')
}

type IntegerParameter = {
  key: string
  defaultValue: number
  minimum: number
  maximum: number
  step?: number
}

function checkedInteger(parameter: IntegerParameter, value: unknown) {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < parameter.minimum ||
    value > parameter.maximum
  )
    throw new SystemParameterError(`请输入 ${parameter.minimum}–${parameter.maximum} 的整数`)
  if (parameter.step && value % parameter.step !== 0)
    throw new SystemParameterError(
      `请输入 ${parameter.minimum}–${parameter.maximum} 之间 ${parameter.step} 的倍数`,
    )
  return value
}

function checkedValue(value: unknown) {
  return checkedInteger(definition, value)
}

async function readIntegerParameter(parameter: IntegerParameter, handle: DbHandle = db) {
  const [row] = await handle
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, parameter.key))
  return {
    value: checkedInteger(parameter, row ? row.value : parameter.defaultValue),
    revision: row?.revision ?? null,
  }
}

export async function getStoreConfiguration(handle: DbHandle = db): Promise<StoreConfiguration> {
  const [row] = await handle
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storeConfigurationParameter.key))
  return storeConfigurationSchema.parse(row ? row.value : storeConfigurationParameter.defaultValue)
}

export async function listStoreConfiguration(actor: Actor) {
  authorize(actor)
  const [row] = await db
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storeConfigurationParameter.key))
  return {
    value: storeConfigurationSchema.parse(row ? row.value : {}),
    revision: row?.revision ?? null,
  }
}

export async function saveStoreConfiguration(
  actor: Actor,
  value: StoreConfiguration,
  revision: number | null,
) {
  authorize(actor)
  await saveOverride(
    actor,
    storeConfigurationParameter.key,
    storeConfigurationSchema.parse(value),
    revision,
  )
}

/** System-only cleanup: callers hold the wordbook locks and own the surrounding transaction. */
export async function clearWordbookTierAssignments(
  tx: DbTransaction,
  actor: Actor,
  wordbookIds: string[],
) {
  const [row] = await tx
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storeConfigurationParameter.key))
    .for('update')
  if (!row) return
  const value = storeConfigurationSchema.parse(row.value)
  const removed = wordbookIds.filter((id) => Object.hasOwn(value.wordbookTiers, id))
  if (!removed.length) return
  for (const id of removed) delete value.wordbookTiers[id]
  await writeLockedStoreConfiguration(tx, actor, value, row.revision)
}

async function writeLockedStoreConfiguration(
  tx: DbTransaction,
  actor: Actor,
  value: StoreConfiguration,
  previousRevision: number,
) {
  const revision = previousRevision === 2_147_483_647 ? 1 : previousRevision + 1
  await tx
    .update(systemParameterOverrides)
    .set({ value, revision, updatedAt: new Date() })
    .where(eq(systemParameterOverrides.key, storeConfigurationParameter.key))
  await appendAuditLog(
    actor,
    {
      action: 'systemParameter.save',
      targetType: 'systemParameter',
      targetId: storeConfigurationParameter.key,
      metadata: { value, revision },
    },
    tx,
  )
}

/** Unchanged assignments are independent of unrelated store revisions; changes are atomic. */
export async function saveWordbookTierInTransaction(
  tx: DbTransaction,
  actor: Actor,
  wordbookId: string,
  tierId: string | null,
  revision: number | null,
): Promise<void> {
  authorize(actor)
  const [row] = await tx
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storeConfigurationParameter.key))
    .for('update')
  const value = storeConfigurationSchema.parse(
    row ? row.value : storeConfigurationParameter.defaultValue,
  )
  if ((value.wordbookTiers[wordbookId] ?? null) === tierId) return
  if (revision !== (row?.revision ?? null))
    throw new SystemParameterError('商品配置已更新，请重新打开编辑')
  if (tierId !== null && !value.tiers.some((tier) => tier.id === tierId && tier.active))
    throw new SystemParameterError('价位不存在或已停用，请重新选择')
  if (!row) throw new SystemParameterError('商品配置已更新，请重新打开编辑')
  if (tierId === null) delete value.wordbookTiers[wordbookId]
  else value.wordbookTiers[wordbookId] = tierId
  await writeLockedStoreConfiguration(tx, actor, value, row.revision)
}

/** How many leading words of a paid wordbook are open without an entitlement. */
export async function getTrialWordCount(handle: DbHandle = db) {
  return (await readIntegerParameter(trialWordCountParameter, handle)).value
}

export async function listTrialWordCount(actor: Actor) {
  authorize(actor)
  return readIntegerParameter(trialWordCountParameter)
}

export async function saveTrialWordCount(actor: Actor, value: number, revision: number | null) {
  authorize(actor)
  checkedInteger(trialWordCountParameter, value)
  await saveOverride(actor, trialWordCountParameter.key, value, revision)
}

export async function resetTrialWordCount(actor: Actor, revision: number) {
  authorize(actor)
  await resetOverride(actor, trialWordCountParameter.key, revision)
}

export async function getAvatarUploadLimit() {
  const [row] = await db
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, definition.key))
  return checkedValue(row ? row.value : definition.defaultValue)
}

export async function listSystemParameters(actor: Actor) {
  authorize(actor)
  const [row] = await db
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, definition.key))
  return {
    value: checkedValue(row ? row.value : definition.defaultValue),
    revision: row?.revision ?? null,
  }
}

export async function saveAvatarUploadLimit(actor: Actor, value: number, revision: number | null) {
  authorize(actor)
  checkedValue(value)
  await saveOverride(actor, definition.key, value, revision)
}

function checkedStorageRouting(value: unknown): StorageRoutingOverrides {
  const result = storageRoutingOverridesSchema.safeParse(value)
  if (!result.success)
    throw new SystemParameterError('资源存储配置无效，请选择已支持的用途和存储位置')
  return result.data
}

function checkedStorageDefaultBackend(value: unknown): StorageBackend {
  const result = storageBackendSchema.safeParse(value)
  if (!result.success) throw new SystemParameterError('默认存储后端无效，请选择 S3 或本机存储')
  return result.data
}

const storageConfigurationSchema = z.strictObject({
  defaultBackend: storageBackendSchema,
  overrides: storageRoutingOverridesSchema,
})

export type StorageRoutingConfiguration = {
  defaultBackend: StorageBackend | 'fake'
  overrides: StorageRoutingOverrides
}

function isCombinedStorageRouting(value: unknown): value is {
  defaultBackend: unknown
  overrides: unknown
} {
  return (
    typeof value === 'object' && value !== null && 'defaultBackend' in value && 'overrides' in value
  )
}

function checkedStorageRoutingConfiguration(
  value: unknown,
  environmentDefault: StorageBackend | 'fake',
): StorageRoutingConfiguration {
  if (!isCombinedStorageRouting(value)) {
    return {
      defaultBackend: environmentDefault,
      overrides: checkedStorageRouting(value),
    }
  }
  const result = storageConfigurationSchema.safeParse(value)
  if (!result.success)
    throw new SystemParameterError('资源存储配置无效，请选择已支持的用途和存储位置')
  return result.data
}

export async function getStorageRoutingConfiguration(
  handle: DbHandle = db,
): Promise<StorageRoutingConfiguration> {
  const [row] = await handle
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storageRoutingParameter.key))
  return checkedStorageRoutingConfiguration(
    row ? row.value : storageRoutingParameter.defaultValue,
    getServerEnvironment().OBJECT_STORAGE_BACKEND,
  )
}

export async function getStorageRoutingOverrides(
  handle: DbHandle = db,
): Promise<StorageRoutingOverrides> {
  return (await getStorageRoutingConfiguration(handle)).overrides
}

export async function listStorageRouting(
  actor: Actor,
): Promise<StorageRoutingConfiguration & { revision: number | null }> {
  authorize(actor)
  const [row] = await db
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, storageRoutingParameter.key))
  const configuration = checkedStorageRoutingConfiguration(
    row ? row.value : storageRoutingParameter.defaultValue,
    getServerEnvironment().OBJECT_STORAGE_BACKEND,
  )
  return { ...configuration, revision: row?.revision ?? null }
}

export async function saveStorageRouting(
  actor: Actor,
  configuration: StorageRoutingConfiguration,
  revision: number | null,
) {
  authorize(actor)
  const defaultBackend = checkedStorageDefaultBackend(configuration.defaultBackend)
  const value = checkedStorageRouting(configuration.overrides)
  for (const key of Object.keys(value) as (keyof StorageRoutingOverrides)[]) {
    if (value[key] === defaultBackend) delete value[key]
  }
  const environmentDefault = getServerEnvironment().OBJECT_STORAGE_BACKEND
  if (defaultBackend === environmentDefault && Object.keys(value).length === 0) {
    checkRevision(revision)
    if (revision !== null) {
      await resetOverride(actor, storageRoutingParameter.key, revision)
    } else if ((await listStorageRouting(actor)).revision !== null) {
      throw new SystemParameterError('参数已被更新，请刷新页面后重试')
    }
    return
  }
  await saveOverride(
    actor,
    storageRoutingParameter.key,
    { defaultBackend, overrides: value },
    revision,
  )
}

export async function resetStorageRouting(actor: Actor, revision: number) {
  authorize(actor)
  await resetOverride(actor, storageRoutingParameter.key, revision)
}

const voiceCodeSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
const voiceIdentitySchema = z.strictObject({
  providerCode: voiceCodeSchema,
  voiceCode: voiceCodeSchema,
})
const accentVoicesSchema = z.strictObject({
  american: voiceIdentitySchema.nullable(),
  british: voiceIdentitySchema.nullable(),
})

async function readAccentVoices(handle: DbHandle) {
  const [row] = await handle
    .select(parameterSnapshot)
    .from(systemParameterOverrides)
    .where(eq(systemParameterOverrides.key, accentVoicesParameter.key))
  return {
    revision: row?.revision ?? null,
    value: accentVoicesSchema.parse(row ? row.value : accentVoicesParameter.defaultValue),
  }
}

export async function britishPronunciationExpected(handle: DbHandle) {
  return (await readAccentVoices(handle)).value.british !== null
}

export async function resolveAccentVoices(
  handle: DbHandle = db,
  environment = getServerEnvironment().APP_ENV,
) {
  const { value, revision } = await readAccentVoices(handle)
  const catalogue = await loadTtsVoiceCatalogue(environment, handle)
  const [american, british] = await Promise.all([
    value.american ? catalogue.resolve(value.american) : { status: 'unset' as const },
    value.british ? catalogue.resolve(value.british) : { status: 'unset' as const },
  ])
  return {
    provider: catalogue.provider,
    voices: catalogue.voices,
    accents: { american, british },
    revision,
  }
}

export async function listAccentVoiceSettings(actor: Actor): Promise<AccentVoiceSettings> {
  authorize(actor)
  const { provider, voices, accents, revision } = await resolveAccentVoices()
  function describe(result: typeof accents.american): AccentVoiceSettings['accents']['american'] {
    return result.status === 'usable'
      ? {
          status: 'usable',
          voiceCode: result.voice.voiceCode,
          displayName: result.voice.displayName,
        }
      : { status: result.status }
  }
  return {
    revision,
    providerName: provider?.displayName ?? null,
    providerCode: provider?.code ?? null,
    voices: voices.map(({ voiceCode, displayName }) => ({ voiceCode, displayName })),
    accents: { american: describe(accents.american), british: describe(accents.british) },
  }
}

export async function saveAccentVoices(actor: Actor, input: unknown, revision: number | null) {
  authorize(actor)
  const parsed = accentVoicesSchema.safeParse(input)
  if (!parsed.success) throw new SystemParameterError('请选择有效的口音音色')
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tts-provider:active'))`)
    const catalogue = await loadTtsVoiceCatalogue(getServerEnvironment().APP_ENV, tx)
    for (const identity of Object.values(parsed.data)) {
      if (identity && (await catalogue.resolve(identity)).status !== 'usable')
        throw new SystemParameterError('原音色已不可用，请重新选择')
    }
    await writeOverride(tx, actor, accentVoicesParameter.key, parsed.data, revision)
  })
}

export async function resetAccentVoices(actor: Actor, revision: number) {
  authorize(actor)
  await resetOverride(actor, accentVoicesParameter.key, revision)
}

function checkRevision(revision: number | null) {
  if (
    revision !== null &&
    (!Number.isInteger(revision) || revision < 1 || revision > 2_147_483_647)
  )
    throw new SystemParameterError('参数版本无效，请刷新页面')
}

async function saveOverride(actor: Actor, key: string, value: unknown, revision: number | null) {
  await db.transaction((tx) => writeOverride(tx, actor, key, value, revision))
}

async function writeOverride(
  tx: DbTransaction,
  actor: Actor,
  key: string,
  value: unknown,
  revision: number | null,
) {
  checkRevision(revision)
  // A fresh revision also prevents stale edits after an override is deleted and recreated.
  let nextRevision = randomInt(1, 2_147_483_647)
  while (nextRevision === revision) nextRevision = randomInt(1, 2_147_483_647)
  const rows =
    revision === null
      ? await tx
          .insert(systemParameterOverrides)
          .values({ key, value, revision: nextRevision })
          .onConflictDoNothing()
          .returning(parameterSnapshot)
      : await tx
          .update(systemParameterOverrides)
          .set({ value, revision: nextRevision, updatedAt: new Date() })
          .where(
            and(
              eq(systemParameterOverrides.key, key),
              eq(systemParameterOverrides.revision, revision),
            ),
          )
          .returning(parameterSnapshot)
  if (!rows.length) throw new SystemParameterError('参数已被更新，请刷新页面后重试')
  await appendAuditLog(
    actor,
    {
      action: 'systemParameter.save',
      targetType: 'systemParameter',
      targetId: key,
      metadata: { value, revision: rows[0]?.revision },
    },
    tx,
  )
}

export async function resetAvatarUploadLimit(actor: Actor, revision: number) {
  authorize(actor)
  await resetOverride(actor, definition.key, revision)
}

async function resetOverride(actor: Actor, key: string, revision: number) {
  checkRevision(revision)
  await db.transaction(async (tx) => {
    const rows = await tx
      .delete(systemParameterOverrides)
      .where(
        and(eq(systemParameterOverrides.key, key), eq(systemParameterOverrides.revision, revision)),
      )
      .returning(parameterSnapshot)
    if (!rows.length) throw new SystemParameterError('参数已被更新，请刷新页面后重试')
    await appendAuditLog(
      actor,
      {
        action: 'systemParameter.delete',
        targetType: 'systemParameter',
        targetId: key,
        metadata: { previousValue: rows[0]?.value },
      },
      tx,
    )
  })
}
