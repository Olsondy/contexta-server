'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { ContentServiceError } from '@/modules/content/service-contracts'
import {
  createTtsJobBatch,
  replaceWordbookAudio,
  type TtsBatchResult,
} from '@/modules/content/tts/batch-service'
import { createTtsBulkExportJob } from '@/modules/content/tts/export-service'
import {
  completeTtsImportUpload,
  prepareTtsImportUpload,
  signTtsImportPart,
} from '@/modules/content/tts/import-service'
import { createManualTtsJob, retryFailedTtsJobs } from '@/modules/content/tts/service'

export type TtsBulkExportActionState = ContentActionState

function formStringArray(formData: FormData, key: string): string[] {
  return formData.getAll(key).filter((value): value is string => typeof value === 'string')
}

function optionalFormString(formData: FormData, key: string): string | undefined {
  const value = formData.get(key)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

// An unset accent does not create audio items.
function skippedNote(count: number): string {
  return count > 0 ? `；${count} 项未设置口音音色，已跳过` : ''
}

async function actor() {
  const session = await requireAdminPermission({ content: ['update'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

function actionError(error: unknown): ContentActionState {
  unstable_rethrow(error)
  if (error instanceof ContentServiceError) {
    return { error: error.message, fieldErrors: error.fieldErrors }
  }
  return { error: '音频任务暂时不可用，请稍后再试。' }
}

function refreshTtsPages(wordId?: string): void {
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard/tasks')
  if (wordId) revalidatePath(`/dashboard/words/${wordId}`)
}

export async function createManualTtsJobAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  try {
    const result = await createManualTtsJob(
      {
        revisionIds: formStringArray(formData, 'revisionIds'),
        mode: 'fill_missing',
      },
      await actor(),
    )
    refreshTtsPages()
    return {
      success: result.created
        ? `已创建音频任务：${result.revisionCount} 个内容版本、${result.itemCount} 个音频项${skippedNote(result.skippedItemCount)}`
        : '相同内容的音频任务已在处理中',
      jobId: result.jobId,
    }
  } catch (error) {
    return actionError(error)
  }
}

function batchSuccess(verb: string, result: TtsBatchResult): string {
  if (result.jobCount === 0) return '相同内容的音频任务已在处理中'
  const failed = result.errors.length > 0 ? `；部分词条未创建：${result.errors[0]}` : ''
  return `已创建${verb}：${result.revisionCount} 个内容版本、${result.itemCount} 个音频项${skippedNote(result.skippedItemCount)}${failed}`
}

/**
 * Fills missing audio for chosen words as one batch (#273). `wordbookId` names the wordbook whose
 * members were chosen; null means a selection from the word list.
 */
export async function createBulkTtsJobsAction(
  wordbookId: string | null,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  try {
    const result = await createTtsJobBatch(
      {
        revisionIds: formStringArray(formData, 'revisionIds'),
        mode: 'fill_missing',
        scope: 'selection',
        ...(wordbookId ? { wordbookId } : {}),
      },
      await actor(),
    )
    refreshTtsPages()
    return { success: batchSuccess('音频任务', result) }
  } catch (error) {
    return actionError(error)
  }
}

/**
 * Replaces the chosen kinds of audio on the chosen words as one batch. `wordbookId` names the
 * wordbook whose members were chosen; null means a selection from the word list.
 */
export async function replaceTtsAudioAction(
  wordbookId: string | null,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  try {
    const result = await createTtsJobBatch(
      {
        revisionIds: formStringArray(formData, 'revisionIds'),
        mode: 'replace',
        slotKeys: formStringArray(formData, 'slotKeys'),
        scope: 'selection',
        ...(wordbookId ? { wordbookId } : {}),
      },
      await actor(),
    )
    refreshTtsPages()
    if (wordbookId) revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: batchSuccess('替换任务', result) }
  } catch (error) {
    return actionError(error)
  }
}

export async function replaceWordbookAudioAction(
  wordbookId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  try {
    const result = await replaceWordbookAudio(
      wordbookId,
      formStringArray(formData, 'slotKeys'),
      await actor(),
    )
    refreshTtsPages()
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: batchSuccess('替换任务', result) }
  } catch (error) {
    return actionError(error)
  }
}

export async function retryFailedTtsJobsAction(
  jobIds: string[],
  revisionIds?: string[],
  itemIds?: string[],
): Promise<ContentActionState> {
  try {
    const result = await retryFailedTtsJobs(jobIds, await actor(), revisionIds, itemIds)
    refreshTtsPages()
    const details = [...result.errors, skippedNote(result.skipped).replace(/^；/u, '')]
      .filter(Boolean)
      .join('；')
    if (!result.created) return { error: details || '没有需要重试的音频' }
    return { success: `已提交 ${result.created} 项音频重试${details ? `；${details}` : ''}` }
  } catch (error) {
    return actionError(error)
  }
}

export async function createTtsBulkExportJobAction(
  _previousState: TtsBulkExportActionState,
  formData: FormData,
): Promise<TtsBulkExportActionState> {
  try {
    const result = await createTtsBulkExportJob(
      {
        kind: 'word_filter',
        query: optionalFormString(formData, 'bulkExportQuery'),
        purposeId: optionalFormString(formData, 'bulkExportPurposeId'),
        themeId: optionalFormString(formData, 'bulkExportThemeId'),
        archived: optionalFormString(formData, 'bulkExportArchived') ?? 'active',
      },
      await actor(),
    )
    revalidatePath('/dashboard/words')
    return {
      success: '已提交当前筛选结果的 TTS 批量导出任务',
      jobId: result.jobId,
    }
  } catch (error) {
    return actionError(error)
  }
}

export type TtsImportUploadActionResult =
  | {
      ok: true
      importJobId: string
      uploaded: number[] | null
    }
  | { ok: false; error: string }

export async function prepareTtsImportUploadAction(input: {
  fileName: string
  byteSize: number
  fingerprint: string
}): Promise<TtsImportUploadActionResult> {
  try {
    const prepared = await prepareTtsImportUpload(input, await actor())
    return { ok: true, ...prepared }
  } catch (error) {
    return { ok: false, error: actionError(error).error ?? '无法准备音频导入' }
  }
}

export async function signTtsImportPartAction(importJobId: string, part: number) {
  try {
    const access = await signTtsImportPart(importJobId, part, await actor())
    return { ok: true as const, url: access.url }
  } catch (error) {
    return { ok: false as const, error: actionError(error).error ?? '无法上传分块' }
  }
}

export async function completeTtsImportUploadAction(
  importJobId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await completeTtsImportUpload(importJobId, await actor())
    refreshTtsPages()
    return { ok: true }
  } catch (error) {
    return { ok: false, error: actionError(error).error ?? '无法登记音频导入' }
  }
}

export async function createManualTtsForRevisionAction(
  wordId: string,
  revisionId: string | null,
  mode: 'fill_missing' | 'replace',
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  try {
    const slotInstanceKeys = formData
      .getAll('slotInstanceKey')
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
    const result = await createManualTtsJob(
      {
        ...(revisionId ? { revisionIds: [revisionId] } : { wordIds: [wordId] }),
        mode,
        ...(slotInstanceKeys.length ? { slotInstanceKeys } : {}),
      },
      await actor(),
    )
    refreshTtsPages(wordId)
    return {
      success: result.created
        ? mode === 'replace'
          ? `已创建 ${result.itemCount} 项替换任务${skippedNote(result.skippedItemCount)}`
          : `已创建 ${result.itemCount} 项音频任务${skippedNote(result.skippedItemCount)}`
        : '相同内容的音频任务已在处理中',
      jobId: result.jobId,
    }
  } catch (error) {
    return actionError(error)
  }
}
