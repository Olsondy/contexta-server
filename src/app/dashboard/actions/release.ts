'use server'

import { revalidatePath } from 'next/cache'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  activateWordbookRelease,
  revokeActiveWordbookRelease,
} from '@/modules/content/release/service'
import { publishWordbook } from '@/modules/content/release/wordbook-publishing'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'

export type ReleaseActionState = {
  error?: string
  fieldErrors?: Record<string, string[]>
  success?: string
}

async function releaseActor(permission: 'publish'): Promise<ContentActor> {
  const session = await requireAdminPermission({ content: [permission] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

function value(formData: FormData, key: string): string {
  const item = formData.get(key)
  return typeof item === 'string' ? item : ''
}

function values(formData: FormData, key: string): string[] {
  return formData.getAll(key).filter((item): item is string => typeof item === 'string')
}

function failure(error: unknown): ReleaseActionState {
  return error instanceof ContentServiceError
    ? { error: error.message, fieldErrors: error.fieldErrors }
    : { error: '操作暂时不可用，请稍后再试。' }
}

function refresh(wordbookId?: string) {
  revalidatePath('/dashboard/wordbooks')
  if (wordbookId) revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
}

export async function publishWordbookAction(
  _state: ReleaseActionState,
  formData: FormData,
): Promise<ReleaseActionState> {
  const actor = await releaseActor('publish')
  const wordbookId = value(formData, 'wordbookId')
  try {
    await publishWordbook(
      {
        wordbookId,
        expectedActiveReleaseId: value(formData, 'expectedActiveReleaseId') || null,
        expectedWordIds: values(formData, 'expectedWordIds'),
        confirmedRemovedWordIds: values(formData, 'confirmedRemovedWordIds'),
        idempotencyKey: value(formData, 'idempotencyKey'),
        releaseNotes: value(formData, 'releaseNotes') || undefined,
      },
      actor,
    )
    refresh(wordbookId)
    return { success: '词本已发布' }
  } catch (error) {
    return failure(error)
  }
}

export async function activateWordbookReleaseAction(
  _state: ReleaseActionState,
  formData: FormData,
): Promise<ReleaseActionState> {
  const actor = await releaseActor('publish')
  try {
    await activateWordbookRelease(
      {
        releaseId: value(formData, 'releaseId'),
        expectedActiveReleaseId: value(formData, 'expectedActiveReleaseId') || null,
        confirmedRemovedWordIds: values(formData, 'confirmedRemovedWordIds'),
        idempotencyKey: value(formData, 'idempotencyKey'),
        releaseNotes: value(formData, 'releaseNotes'),
      },
      actor,
    )
    refresh()
    return { success: '已切换到所选版本' }
  } catch (error) {
    return failure(error)
  }
}

export async function revokeActiveWordbookReleaseAction(
  _state: ReleaseActionState,
  formData: FormData,
): Promise<ReleaseActionState> {
  const actor = await releaseActor('publish')
  try {
    await revokeActiveWordbookRelease(
      {
        releaseId: value(formData, 'releaseId'),
        reasonCategory: value(formData, 'reasonCategory'),
        explanation: value(formData, 'explanation'),
        confirmedWordbookName: value(formData, 'confirmedWordbookName'),
      },
      actor,
    )
    refresh()
    return { success: '当前发布版本已吊销' }
  } catch (error) {
    return failure(error)
  }
}
