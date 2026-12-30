'use server'

import { ZodError } from 'zod'
import { logger } from '@/lib/logger'
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import {
  confirmContentImport,
  prepareContentImport,
  readContentImportPlan,
  resumeContentImport,
} from '@/modules/content-transfer/import-run-service'
import {
  beginContentCheck,
  finishContentUpload,
  resumeContentUpload,
  signContentUploadPart,
  startContentUpload,
} from '@/modules/content-transfer/import-service'
import { ContentUploadError } from '@/modules/content-transfer/multipart'

async function command<T>(
  run: (actor: Awaited<ReturnType<typeof requireContentImportActor>>) => Promise<T>,
) {
  const actor = await requireContentImportActor()
  try {
    return { data: await run(actor) } as const
  } catch (error) {
    if (error instanceof ContentUploadError) return { error: error.message } as const
    if (error instanceof ZodError) return { error: '请选择有效的 .ctxa 内容包。' } as const
    logger.warn(
      { name: error instanceof Error ? error.name : 'UnknownError' },
      'Content upload command failed',
    )
    return { error: '暂时无法处理内容包，请重试。' } as const
  }
}

export async function startContentUploadAction(input: unknown) {
  return command((actor) => startContentUpload(input, actor))
}
export async function resumeContentUploadAction(id: string, input: unknown) {
  return command((actor) => resumeContentUpload(id, input, actor))
}
export async function signContentUploadPartAction(id: string, part: number) {
  return command((actor) => signContentUploadPart(id, part, actor))
}
export async function finishContentUploadAction(id: string) {
  return command((actor) => finishContentUpload(id, actor))
}
export async function beginContentCheckAction(id: string) {
  return command((actor) => beginContentCheck(id, actor))
}

export async function prepareContentImportAction(id: string, input: unknown) {
  return command((actor) => prepareContentImport(id, input, actor))
}

export async function readContentImportPlanAction(id: string, planId: string) {
  return command((actor) => readContentImportPlan(id, planId, actor))
}

export async function confirmContentImportAction(id: string, planId: string) {
  return command((actor) => confirmContentImport(id, planId, actor))
}

export async function resumeContentImportAction(id: string) {
  return command((actor) => resumeContentImport(id, actor))
}
