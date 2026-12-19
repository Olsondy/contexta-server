'use server'

import { revalidatePath } from 'next/cache'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  BadgeCatalogError,
  deleteBadgeDefinition,
  saveBadgeDefinition,
  setBadgeEnabled,
} from '@/modules/learning-rewards/admin-badge-service'

export async function saveBadgeDefinitionAction(
  _state: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const session = await requireAdminPermission({ badgeCatalog: ['write'] })
  const text = (name: string) => {
    const value = formData.get(name)
    return typeof value === 'string' ? value : ''
  }
  const upload = formData.get('image')
  if (upload instanceof File && upload.size > 5 * 1024 * 1024) {
    return { fieldErrors: { image: ['图片超过 5 MB，请压缩后重新选择。'] } }
  }
  try {
    await saveBadgeDefinition(
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
      {
        ...(text('badgeId') ? { badgeId: text('badgeId') } : {}),
        name: text('name'),
        description: text('description'),
        material: text('material'),
        action: text('action'),
        threshold: text('threshold').trim() ? Number(text('threshold')) : Number.NaN,
        resetText: text('resetText') === 'true',
        resetImage: text('resetImage') === 'true',
      },
      upload instanceof File && upload.size
        ? new Uint8Array(await upload.arrayBuffer())
        : undefined,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: text('badgeId') ? '勋章定义已保存' : '勋章已新增' }
  } catch (error) {
    if (error instanceof BadgeCatalogError) {
      return { error: error.message, fieldErrors: error.fieldErrors }
    }
    return { error: '保存暂时不可用，请稍后重试。' }
  }
}

async function mutateBadge(
  operation: (actor: Parameters<typeof deleteBadgeDefinition>[0]) => Promise<void>,
  success: string,
): Promise<ContentActionState> {
  const session = await requireAdminPermission({ badgeCatalog: ['write'] })
  try {
    await operation({
      adminUserId: session.user.id,
      role: session.user.role,
      requestId: createRequestId(),
    })
    revalidatePath('/dashboard/settings/parameters')
    return { success }
  } catch (error) {
    return {
      error: error instanceof BadgeCatalogError ? error.message : '操作暂时不可用，请稍后重试。',
    }
  }
}
export async function deleteBadgeDefinitionAction(
  badgeId: string,
  _state: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  return mutateBadge((actor) => deleteBadgeDefinition(actor, badgeId), '勋章已删除')
}
export async function setBadgeEnabledAction(
  badgeId: string,
  enabled: boolean,
  _state: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  return mutateBadge(
    (actor) => setBadgeEnabled(actor, badgeId, enabled),
    enabled ? '勋章已恢复' : '勋章已停用',
  )
}
