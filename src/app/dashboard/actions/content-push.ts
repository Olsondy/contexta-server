'use server'

import { revalidatePath } from 'next/cache'
import { ZodError } from 'zod'
import { logger } from '@/lib/logger'
import {
  requireContentExportActor,
  requireContentImportActor,
} from '@/modules/content-transfer/admin-entry'
import { exportHistoryPath } from '@/modules/content-transfer/contracts'
import {
  ContentPushError,
  exportPushSettingsPath,
  importPushSettingsPath,
} from '@/modules/content-transfer/push-contracts'
import { retryContentPush, startContentPush } from '@/modules/content-transfer/push-runs'
import {
  addPushTarget,
  registerReceiverKey,
  removePushTarget,
  revokeReceiverKey,
  rotatePushKey,
  testPushTarget,
} from '@/modules/content-transfer/push-settings'

type State = { error?: string; success?: string }

async function update(
  change: () => Promise<unknown>,
  message: string,
  path?: string,
): Promise<State> {
  try {
    await change()
    if (path) revalidatePath(path)
    return { success: message }
  } catch (error) {
    if (error instanceof ContentPushError) return { error: error.message }
    if (error instanceof ZodError) return { error: '请检查填写的信息。' }
    // Query errors carry their parameters, which can include the encrypted key.
    logger.warn(
      { name: error instanceof Error ? error.name : 'UnknownError' },
      'Content push command failed',
    )
    return { error: '暂时无法完成操作，请重试。' }
  }
}

export async function rotatePushKeyAction(previous: string | null, _state: State, _form: FormData) {
  const actor = await requireContentExportActor()
  return update(() => rotatePushKey(previous, actor), '推送密钥已生成', exportPushSettingsPath)
}

export async function addPushTargetAction(_state: State, form: FormData) {
  const actor = await requireContentExportActor()
  return update(
    () =>
      addPushTarget(
        {
          name: form.get('name'),
          origin: form.get('origin'),
        },
        actor,
      ),
    '目标服务器已添加',
    exportPushSettingsPath,
  )
}

export async function removePushTargetAction(id: string, _state: State, _form: FormData) {
  const actor = await requireContentExportActor()
  return update(() => removePushTarget(id, actor), '目标服务器已移除', exportPushSettingsPath)
}

export async function testPushTargetAction(id: string, _state: State, _form: FormData) {
  const actor = await requireContentExportActor()
  return update(() => testPushTarget(id, actor), '连接成功，目标已接受签名')
}

export async function registerReceiverKeyAction(_state: State, form: FormData) {
  const actor = await requireContentImportActor()
  return update(
    () =>
      registerReceiverKey(
        {
          name: form.get('name'),
          publicKey: form.get('publicKey'),
        },
        actor,
      ),
    '公钥已登记',
    importPushSettingsPath,
  )
}

export async function revokeReceiverKeyAction(id: string, _state: State, _form: FormData) {
  const actor = await requireContentImportActor()
  return update(() => revokeReceiverKey(id, actor), '公钥已撤销', importPushSettingsPath)
}

export async function startContentPushAction(packageId: string, _state: State, form: FormData) {
  const actor = await requireContentExportActor()
  const target = form.get('targetId')
  if (typeof target !== 'string') return { error: '请选择目标服务器。' }
  return update(() => startContentPush(packageId, target, actor), '已开始推送', exportHistoryPath)
}

export async function retryContentPushAction(
  packageId: string,
  deliveryId: string,
  _state: State,
  _form: FormData,
) {
  const actor = await requireContentExportActor()
  return update(
    () => retryContentPush(packageId, deliveryId, actor),
    '已继续推送',
    exportHistoryPath,
  )
}
