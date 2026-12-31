'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { ZodError } from 'zod'
import { logger } from '@/lib/logger'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import {
  type ExportEstimate,
  exportHistoryPath,
  exportNameLimit,
} from '@/modules/content-transfer/contracts'
import { ExportSelectionUnavailable } from '@/modules/content-transfer/estimate'
import { ContentPushError } from '@/modules/content-transfer/push-contracts'
import {
  cancelContentExport,
  getExportEstimate,
  startContentExport,
} from '@/modules/content-transfer/service'

function exportError(error: unknown, fallback: string) {
  if (error instanceof ExportSelectionUnavailable) return error.message
  if (error instanceof ZodError)
    return error.issues.some(({ path }) => path[0] === 'name')
      ? `名称最多 ${exportNameLimit} 个字，不能包含 / \\ : * ? " < > |。`
      : '请选择词本与审核状态。'
  logger.error({ err: error }, fallback)
  return fallback
}

export async function estimateContentExportAction(
  selection: unknown,
): Promise<{ estimate: ExportEstimate } | { error: string }> {
  const actor = await requireContentExportActor()
  try {
    return { estimate: await getExportEstimate(selection, actor) } as const
  } catch (error) {
    return { error: exportError(error, '暂时无法预估内容包，请重试。') } as const
  }
}

export async function startContentExportAction(
  _state: { error?: string },
  formData: FormData,
): Promise<{ error?: string }> {
  const actor = await requireContentExportActor()
  const input = {
    name: formData.get('name') ?? undefined,
    wordbookIds: formData.getAll('wordbookIds'),
    statuses: formData.getAll('statuses'),
    audioSlots: formData.getAll('audioSlots'),
  }
  const target = formData.get('targetId')
  const targetId = typeof target === 'string' && target ? target : undefined
  let result: Awaited<ReturnType<typeof startContentExport>>
  try {
    result = await startContentExport(input, actor, targetId)
  } catch (error) {
    if (error instanceof ContentPushError) return { error: error.message }
    if (targetId && !(error instanceof ZodError))
      return { error: '暂时无法创建推送，请检查推送设置后重试。' }
    return { error: exportError(error, '暂时无法创建导出，请重试。') }
  }
  if ('error' in result) return { error: result.error }
  revalidatePath(exportHistoryPath)
  redirect(`${exportHistoryPath}/${result.packageId}${targetId ? '' : '?download=1'}`)
}

export async function cancelContentExportAction(
  id: string,
): Promise<{ error?: string; success?: string }> {
  const actor = await requireContentExportActor()
  try {
    const cancelled = await cancelContentExport(id, actor)
    revalidatePath(exportHistoryPath)
    return cancelled ? { success: '导出已取消' } : { error: '这次导出已经结束，无法取消。' }
  } catch (error) {
    logger.error({ err: error }, 'Unable to cancel content export')
    return { error: '暂时无法取消导出，请重试。' }
  }
}
