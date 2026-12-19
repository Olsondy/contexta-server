'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { z } from 'zod'
import { businessDayBounds, isCalendarDate } from '@/lib/business-calendar'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  type EntitlementTerms,
  membershipDays,
  WordbookEntitlementError,
} from '@/modules/wordbook-entitlements/domain'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'

export type EntitlementActionState = { error?: string; success?: string }

function actionError(error: unknown): EntitlementActionState {
  unstable_rethrow(error)
  return {
    error:
      error instanceof WordbookEntitlementError ? error.message : '操作暂时不可用，请稍后再试。',
  }
}

async function adminActor() {
  const session = await requireAdminPermission({ learner: ['manage'] })
  return { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() }
}

function text(formData: FormData, name: string): string {
  const value = formData.get(name)
  return typeof value === 'string' ? value : ''
}

/** `terms` is `quarterly`, `yearly` or a wordbook ID (that wordbook, permanently). */
function termsFrom(formData: FormData): EntitlementTerms {
  const terms = text(formData, 'terms')
  if (terms === 'quarterly' || terms === 'yearly')
    return { scope: { type: 'allPaid' }, durationDays: membershipDays[terms] }
  if (!z.uuid().safeParse(terms).success)
    throw new WordbookEntitlementError('请选择权益', 'INVALID_INPUT')
  return { scope: { type: 'wordbook', wordbookId: terms }, durationDays: null }
}

function revalidateLearner(accountId: string) {
  revalidatePath('/dashboard/learners')
  revalidatePath(`/dashboard/learners/${accountId}`)
}

export async function setWordbookAccessTierAction(
  wordbookId: string,
  tier: 'free' | 'paid',
  _state: EntitlementActionState,
  _formData: FormData,
): Promise<EntitlementActionState> {
  try {
    await createWordbookEntitlementService().setWordbookAccessTier(
      await adminActor(),
      wordbookId,
      tier,
    )
    revalidatePath('/dashboard/wordbooks')
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: tier === 'paid' ? '已设为付费词本' : '已设为免费词本' }
  } catch (error) {
    return actionError(error)
  }
}

/** Bulk free / paid switch from the wordbook list; nothing is written unless all can change. */
export async function setWordbooksAccessTierAction(
  tier: 'free' | 'paid',
  _state: EntitlementActionState,
  formData: FormData,
): Promise<EntitlementActionState> {
  const wordbookIds = formData.getAll('wordbookIds').filter((id) => typeof id === 'string')
  try {
    const { changedCount } = await createWordbookEntitlementService().setWordbooksAccessTier(
      await adminActor(),
      wordbookIds,
      tier,
    )
    revalidatePath('/dashboard/wordbooks')
    for (const wordbookId of wordbookIds) revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return {
      success:
        tier === 'paid'
          ? `已将 ${changedCount} 本词本设为付费`
          : `已将 ${changedCount} 本词本设为免费`,
    }
  } catch (error) {
    return actionError(error)
  }
}

export async function grantEntitlementAction(
  accountId: string,
  _state: EntitlementActionState,
  formData: FormData,
): Promise<EntitlementActionState> {
  try {
    await createWordbookEntitlementService().grantEntitlement(await adminActor(), {
      accountId,
      ...termsFrom(formData),
      reason: text(formData, 'note'),
    })
    revalidateLearner(accountId)
    return { success: '权益已发放' }
  } catch (error) {
    return actionError(error)
  }
}

export async function revokeEntitlementAction(
  accountId: string,
  entitlementId: string,
  _state: EntitlementActionState,
  formData: FormData,
): Promise<EntitlementActionState> {
  try {
    await createWordbookEntitlementService().revokeEntitlement(await adminActor(), {
      entitlementId,
      reason: text(formData, 'note'),
    })
    revalidateLearner(accountId)
    return { success: '权益已撤销' }
  } catch (error) {
    return actionError(error)
  }
}

export async function createRedemptionBatchAction(
  _state: EntitlementActionState,
  formData: FormData,
): Promise<EntitlementActionState> {
  try {
    const purpose = z.enum(['gift', 'partner', 'campaign']).safeParse(text(formData, 'purpose'))
    if (!purpose.success) throw new WordbookEntitlementError('请选择发放用途', 'INVALID_INPUT')
    const expiresOn = text(formData, 'codesExpireOn')
    if (!isCalendarDate(expiresOn))
      throw new WordbookEntitlementError('请选择兑换码失效日期', 'INVALID_INPUT')
    // Codes work through the whole chosen business day.
    const codesExpireAt = businessDayBounds(expiresOn).end
    await createWordbookEntitlementService().createRedemptionBatch(await adminActor(), {
      name: text(formData, 'name'),
      purpose: purpose.data,
      ...termsFrom(formData),
      codeCount: Number(text(formData, 'codeCount')),
      codesExpireAt,
    })
    revalidatePath('/dashboard/redemption-codes')
    return { success: '兑换码已生成' }
  } catch (error) {
    return actionError(error)
  }
}
