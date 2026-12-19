'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { parseBusinessDateTime } from '@/lib/business-calendar'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  resourceStoragePurposes,
  type StorageRoutingOverrides,
  storageBackendSchema,
  storageRoutingOverridesSchema,
} from '@/modules/object-storage/routing-policy'
import { type StoreOffer, storeItemSchema } from '@/modules/purchases/domain'
import {
  deactivatePriceTier,
  saveMembershipSettings,
  savePriceTier,
  setStoreOfferListed,
} from '@/modules/purchases/store-settings'
import {
  resetAccentVoices,
  resetAvatarUploadLimit,
  resetStorageRouting,
  resetTrialWordCount,
  SystemParameterError,
  saveAccentVoices,
  saveAvatarUploadLimit,
  saveStorageRouting,
  saveTrialWordCount,
} from '@/modules/system-parameters/service'

async function actor() {
  const session = await requireAdminPermission({ rewardRule: ['write'] })
  return { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() }
}

export async function saveSystemParameterAction(
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  const rawValue = data.get('value')
  const rawRevision = data.get('revision')
  const value = typeof rawValue === 'string' && rawValue.trim() ? Number(rawValue) : Number.NaN
  const revision = typeof rawRevision === 'string' && rawRevision ? Number(rawRevision) : null
  try {
    if (revision !== null && (!Number.isInteger(revision) || revision < 1))
      throw new SystemParameterError('参数版本无效，请刷新页面')
    if (data.get('parameter') === 'trialWordCount') {
      await saveTrialWordCount(currentActor, value, revision)
    } else {
      await saveAvatarUploadLimit(currentActor, value, revision)
    }
    revalidatePath('/dashboard/settings/parameters')
    return { success: '系统参数已保存' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '保存失败，请重试' }
  }
}

export async function resetSystemParameterAction(
  revision: number,
  _state: ContentActionState,
  _data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    await resetAvatarUploadLimit(currentActor, revision)
    revalidatePath('/dashboard/settings/parameters')
    return { success: '已恢复默认值' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '恢复失败，请重试' }
  }
}

export async function resetTrialWordCountAction(
  revision: number,
  _state: ContentActionState,
  _data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    await resetTrialWordCount(currentActor, revision)
    revalidatePath('/dashboard/settings/parameters')
    return { success: '已恢复默认值' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '恢复失败，请重试' }
  }
}

export async function saveStorageRoutingAction(
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    const fields = new Set<string>([
      'revision',
      'defaultBackend',
      ...resourceStoragePurposes.map(({ key }) => key),
    ])
    for (const key of data.keys()) {
      if (!fields.has(key) && !key.startsWith('$ACTION_'))
        throw new SystemParameterError('资源用途无效，请刷新页面')
      if (fields.has(key) && data.getAll(key).length !== 1)
        throw new SystemParameterError('配置重复，请刷新页面')
    }
    const rawRevision = data.get('revision')
    if (typeof rawRevision !== 'string') throw new SystemParameterError('参数版本无效，请刷新页面')
    const revision = rawRevision === '' ? null : Number(rawRevision)
    if (revision !== null && (!Number.isInteger(revision) || revision < 1))
      throw new SystemParameterError('参数版本无效，请刷新页面')
    const defaultBackend = storageBackendSchema.safeParse(data.get('defaultBackend'))
    if (!defaultBackend.success) throw new SystemParameterError('请选择 S3 或本机存储')
    const values: Record<string, unknown> = {}
    for (const { key } of resourceStoragePurposes) {
      const value = data.get(key)
      if (value === null || value === 'default') continue
      values[key] = value
    }
    const result = storageRoutingOverridesSchema.safeParse(values)
    if (!result.success) throw new SystemParameterError('请选择每项资源的存储位置')
    const overrides: StorageRoutingOverrides = result.data
    await saveStorageRouting(
      currentActor,
      { defaultBackend: defaultBackend.data, overrides },
      revision,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '资源存储映射已保存' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '保存失败，请重试' }
  }
}

export async function resetStorageRoutingAction(
  revision: number,
  _state: ContentActionState,
  _data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    await resetStorageRouting(currentActor, revision)
    revalidatePath('/dashboard/settings/parameters')
    return { success: '资源存储已恢复环境默认值' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '恢复失败，请重试' }
  }
}

export async function saveAccentVoicesAction(
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    const form = z
      .strictObject({
        revision: z.string().regex(/^(?:[1-9]\d*)?$/u),
        providerCode: z.string(),
        american: z.string(),
        british: z.string(),
      })
      .safeParse(Object.fromEntries([...data].filter(([key]) => !key.startsWith('$ACTION_'))))
    if (!form.success || Object.keys(form.data).some((key) => data.getAll(key).length !== 1))
      throw new SystemParameterError('口音音色配置不完整，请重新打开表单')
    const { revision, providerCode, american, british } = form.data
    function parseVoice(value: string) {
      if (value === 'none') return null
      if (!value.startsWith('voice:')) throw new SystemParameterError('原音色已不可用，请重新选择')
      return { providerCode, voiceCode: value.slice('voice:'.length) }
    }
    await saveAccentVoices(
      currentActor,
      { american: parseVoice(american), british: parseVoice(british) },
      revision ? Number(revision) : null,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '口音音色已保存' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '保存失败，请重试' }
  }
}

export async function resetAccentVoicesAction(
  revision: number,
  _state: ContentActionState,
  _data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    await resetAccentVoices(currentActor, revision)
    revalidatePath('/dashboard/settings/parameters')
    return { success: '已恢复默认值' }
  } catch (error) {
    return { error: error instanceof SystemParameterError ? error.message : '恢复失败，请重试' }
  }
}

function storeFields(data: FormData, fields: string[]) {
  const allowed = new Set(fields)
  for (const key of data.keys()) {
    if (key.startsWith('$ACTION_')) continue
    if (!allowed.has(key) || data.getAll(key).length !== 1)
      throw new SystemParameterError('商品配置包含重复或无效字段，请重新打开表单')
  }
}

function text(data: FormData, key: string) {
  const value = data.get(key)
  if (typeof value !== 'string') throw new SystemParameterError('商品配置不完整，请重新打开表单')
  return value
}

function validRevision(revision: number | null) {
  if (revision !== null && (!Number.isSafeInteger(revision) || revision < 1))
    throw new SystemParameterError('参数版本无效，请刷新页面')
  return revision
}

function formRevision(data: FormData) {
  const raw = text(data, 'revision')
  if (raw === '') return null
  if (!/^[1-9]\d*$/.test(raw)) throw new SystemParameterError('参数版本无效，请刷新页面')
  return validRevision(Number(raw))
}

function formFen(data: FormData, key: string) {
  const raw = text(data, key).trim()
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(raw))
    throw new SystemParameterError('价格须为 0.01–10000 元，最多保留两位小数')
  const fen = Math.round(Number(raw) * 100)
  if (!Number.isSafeInteger(fen) || fen < 1 || fen > 1_000_000)
    throw new SystemParameterError('价格须为 0.01–10000 元')
  return fen
}

function formBoolean(data: FormData, key: string) {
  const raw = text(data, key)
  if (raw !== 'true' && raw !== 'false') throw new SystemParameterError('商品状态无效')
  return raw === 'true'
}

function uuid(value: string) {
  const result = z.uuid().safeParse(value)
  if (!result.success) throw new SystemParameterError('商品或词本标识无效，请刷新页面')
  return result.data
}

function formItem(data: FormData, prefix: string) {
  const result = storeItemSchema.safeParse({
    productId: text(data, `${prefix}ProductId`).trim(),
    name: text(data, `${prefix}Name`),
    priceFen: formFen(data, `${prefix}Price`),
  })
  if (!result.success)
    throw new SystemParameterError('道具 ID 须为 1–20 位字母、数字、横线或下划线，名称须为 1–20 字')
  return result.data
}

function formProductId(data: FormData, key: string) {
  const result = storeItemSchema.shape.productId.safeParse(text(data, key).trim())
  if (!result.success)
    throw new SystemParameterError('道具 ID 须为 1–20 位字母、数字、横线或下划线')
  return result.data
}

function openedProductId(data: FormData, kind: 'quarterly' | 'yearly') {
  const result = storeItemSchema.shape.productId.safeParse(text(data, `${kind}OpenedProductId`))
  if (!result.success) throw new SystemParameterError('会员道具 ID 无效，请重新打开编辑')
  return result.data
}

function formSwitchTime(data: FormData) {
  try {
    const value = text(data, 'switchAt')
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.test(value))
      throw new Error('Invalid date')
    return parseBusinessDateTime(value).toISOString()
  } catch {
    throw new SystemParameterError('请选择有效的切换时间')
  }
}

function storeError(error: unknown): ContentActionState {
  return { error: error instanceof SystemParameterError ? error.message : '保存失败，请重试' }
}

export async function saveMembershipSettingsAction(
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    storeFields(data, [
      'revision',
      'confirmed',
      'scheduleEnabled',
      'switchAt',
      ...['quarterly', 'yearly'].flatMap((kind) => [
        `${kind}ProductId`,
        `${kind}OpenedProductId`,
        `${kind}Name`,
        `${kind}Price`,
        `${kind}Listed`,
        `${kind}NextProductId`,
        `${kind}NextName`,
        `${kind}NextPrice`,
      ]),
    ])
    const enabled = formBoolean(data, 'scheduleEnabled')
    const switchAt = enabled ? formSwitchTime(data) : null
    const offer = (kind: 'quarterly' | 'yearly'): StoreOffer => ({
      currentItem: formItem(data, kind),
      listed: formBoolean(data, `${kind}Listed`),
      scheduledSwitch: switchAt ? { item: formItem(data, `${kind}Next`), switchAt } : null,
    })
    await saveMembershipSettings(
      currentActor,
      { quarterly: offer('quarterly'), yearly: offer('yearly') },
      formRevision(data),
      formBoolean(data, 'confirmed'),
      {
        quarterly: openedProductId(data, 'quarterly'),
        yearly: openedProductId(data, 'yearly'),
      },
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '会员商品已保存' }
  } catch (error) {
    return storeError(error)
  }
}

export async function savePriceTierAction(
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    storeFields(data, [
      'revision',
      'confirmed',
      'id',
      'currentProductId',
      'productId',
      'name',
      'price',
      'scheduleEnabled',
      'switchAt',
      'nextProductId',
      'nextName',
      'nextPrice',
    ])
    const id = text(data, 'id')
    const currentProductId = text(data, 'currentProductId')
    if (
      id
        ? !storeItemSchema.shape.productId.safeParse(currentProductId).success
        : currentProductId !== ''
    )
      throw new SystemParameterError('当前道具 ID 无效，请重新打开编辑')
    const enabled = formBoolean(data, 'scheduleEnabled')
    const name = z.string().trim().min(1).max(20).safeParse(text(data, 'name'))
    if (!name.success) throw new SystemParameterError('道具名称须为 1–20 字')
    await savePriceTier(
      currentActor,
      {
        ...(id ? { id: uuid(id), currentProductId } : {}),
        productId: formProductId(data, 'productId'),
        name: name.data,
        priceFen: formFen(data, 'price'),
        scheduledSwitch: enabled
          ? { item: formItem(data, 'next'), switchAt: formSwitchTime(data) }
          : null,
      },
      formRevision(data),
      formBoolean(data, 'confirmed'),
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '价位已保存' }
  } catch (error) {
    return storeError(error)
  }
}

export async function setStoreOfferListedAction(
  target: string,
  listed: boolean,
  revision: number | null,
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    storeFields(data, [])
    if (typeof listed !== 'boolean') throw new SystemParameterError('商品状态无效')
    if (target !== 'quarterly' && target !== 'yearly') uuid(target)
    await setStoreOfferListed(currentActor, target, listed, validRevision(revision))
    revalidatePath('/dashboard/settings/parameters')
    return { success: listed ? '商品已上架' : '商品已下架' }
  } catch (error) {
    return storeError(error)
  }
}

export async function deactivatePriceTierAction(
  tierId: string,
  revision: number | null,
  _state: ContentActionState,
  data: FormData,
): Promise<ContentActionState> {
  const currentActor = await actor()
  try {
    storeFields(data, [])
    await deactivatePriceTier(currentActor, uuid(tierId), validRevision(revision))
    revalidatePath('/dashboard/settings/parameters')
    return { success: '价位已停用' }
  } catch (error) {
    return storeError(error)
  }
}
