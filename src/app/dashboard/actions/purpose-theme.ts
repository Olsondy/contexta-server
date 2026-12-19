'use server'

import { revalidatePath } from 'next/cache'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  renameLearningPurpose,
  setLearningPurposeArchived,
} from '@/modules/content/generation/learning-purpose-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  createContentTheme,
  setContentThemeArchived,
  updateContentTheme,
} from '@/modules/content/theme-service'

function formString(form: FormData, key: string) {
  const value = form.get(key)
  return typeof value === 'string' ? value : ''
}

function scenes(form: FormData) {
  return form.getAll('scenes').flatMap((value) =>
    typeof value === 'string'
      ? value
          .split(/\r?\n/u)
          .map((scene) => scene.trim())
          .filter(Boolean)
      : [],
  )
}

async function run(
  permission: 'create' | 'update',
  success: string,
  operation: (actor: ContentActor) => Promise<unknown>,
): Promise<ContentActionState> {
  const session = await requireAdminPermission({ content: [permission] })
  const actor = {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
  try {
    await operation(actor)
  } catch (error) {
    if (error instanceof ContentServiceError)
      return { error: error.message, fieldErrors: error.fieldErrors }
    return { error: '操作暂时不可用，请稍后再试。' }
  }
  for (const path of ['/dashboard/purposes-themes', '/dashboard/wordbooks', '/dashboard/words'])
    revalidatePath(path)
  return { success }
}

export async function createContentThemeAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  return run('create', '主题已创建', (actor) =>
    createContentTheme({ name: formString(formData, 'name'), scenes: scenes(formData) }, actor),
  )
}

export async function updateContentThemeAction(
  themeId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  return run('update', '主题已保存', (actor) =>
    updateContentTheme(
      themeId,
      {
        name: formString(formData, 'name'),
        expectedScopeRevisionId: formString(formData, 'expectedScopeRevisionId'),
        scenes: scenes(formData),
      },
      actor,
    ),
  )
}

export async function setContentThemeArchivedAction(
  themeId: string,
  archived: boolean,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  return run('update', archived ? '主题已归档' : '主题已恢复', (actor) =>
    setContentThemeArchived(themeId, archived, actor),
  )
}

export async function renameLearningPurposeAction(
  purposeId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  return run('update', '学习用途已改名', (actor) =>
    renameLearningPurpose(purposeId, formString(formData, 'name'), actor),
  )
}

export async function setLearningPurposeArchivedAction(
  purposeId: string,
  archived: boolean,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  return run('update', archived ? '学习用途已归档' : '学习用途已恢复', (actor) =>
    setLearningPurposeArchived(purposeId, archived, actor),
  )
}
