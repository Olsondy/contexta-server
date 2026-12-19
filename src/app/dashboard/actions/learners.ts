'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import {
  createProductionLearnerAvatarService,
  createProductionLearnerIdentityService,
} from '@/modules/learner-identity/production'

export type LearnerActionState = { error?: string; success?: string }

function formReason(formData: FormData): string {
  const value = formData.get('note')
  return typeof value === 'string' ? value : ''
}

function actionError(error: unknown): LearnerActionState {
  unstable_rethrow(error)
  return {
    error: error instanceof LearnerIdentityError ? error.message : '操作暂时不可用，请稍后再试。',
  }
}

async function adminActor() {
  const session = await requireAdminPermission({ learner: ['manage'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

function revalidateLearner(accountId: string) {
  revalidatePath('/dashboard/learners')
  revalidatePath(`/dashboard/learners/${accountId}`)
}

export async function suspendLearnerAction(
  accountId: string,
  _state: LearnerActionState,
  formData: FormData,
): Promise<LearnerActionState> {
  try {
    const actor = await adminActor()
    await createProductionLearnerIdentityService().suspendLearner(
      accountId,
      formReason(formData),
      actor,
    )
    revalidateLearner(accountId)
    return { success: '账户已停用' }
  } catch (error) {
    return actionError(error)
  }
}

export async function restoreLearnerAction(
  accountId: string,
  _state: LearnerActionState,
  formData: FormData,
): Promise<LearnerActionState> {
  try {
    const actor = await adminActor()
    await createProductionLearnerIdentityService().restoreLearner(
      accountId,
      formReason(formData),
      actor,
    )
    revalidateLearner(accountId)
    return { success: '账户已恢复，旧会话仍保持失效' }
  } catch (error) {
    return actionError(error)
  }
}

export async function revokeLearnerSessionAction(
  accountId: string,
  sessionId: string,
  _state: LearnerActionState,
  formData: FormData,
): Promise<LearnerActionState> {
  try {
    const actor = await adminActor()
    await createProductionLearnerIdentityService().revokeLearnerSession(
      accountId,
      sessionId,
      formReason(formData),
      actor,
    )
    revalidateLearner(accountId)
    return { success: '会话已撤销' }
  } catch (error) {
    return actionError(error)
  }
}

export async function revokeAllLearnerSessionsAction(
  accountId: string,
  _state: LearnerActionState,
  formData: FormData,
): Promise<LearnerActionState> {
  try {
    const actor = await adminActor()
    await createProductionLearnerIdentityService().revokeAllLearnerSessions(
      accountId,
      formReason(formData),
      actor,
    )
    revalidateLearner(accountId)
    return { success: '全部会话已撤销' }
  } catch (error) {
    return actionError(error)
  }
}

export async function resetLearnerAvatarAction(
  accountId: string,
  _state: LearnerActionState,
  formData: FormData,
): Promise<LearnerActionState> {
  try {
    const actor = await adminActor()
    await createProductionLearnerAvatarService().resetAvatar(accountId, formReason(formData), actor)
    revalidateLearner(accountId)
    return { success: '已恢复默认头像' }
  } catch (error) {
    return actionError(error)
  }
}
