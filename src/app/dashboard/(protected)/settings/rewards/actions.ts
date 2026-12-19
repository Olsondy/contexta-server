'use server'

import { revalidatePath } from 'next/cache'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  deleteRewardRule,
  RewardRuleError,
  saveRewardRule,
  saveXpRuleRow,
} from '@/modules/learning-rewards/admin-rule-service'
import { xpRuleCodes } from '@/modules/learning-rewards/rule-registry'

export type RewardRuleActionState = {
  success?: string
  error?: string
  fieldErrors?: Record<string, string[]>
}

async function actor() {
  const session = await requireAdminPermission({ rewardRule: ['write'] })
  return { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() }
}

function actionError(error: unknown): RewardRuleActionState {
  if (error instanceof RewardRuleError) {
    return { error: error.message, fieldErrors: error.fieldErrors }
  }
  return { error: '操作暂时不可用，请稍后重试。' }
}

function numberField(value: FormDataEntryValue | null): number {
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
}

export async function saveRewardRuleAction(
  _state: RewardRuleActionState,
  formData: FormData,
): Promise<RewardRuleActionState> {
  const actorValue = await actor()
  try {
    const threshold = formData.get('thresholdPercent')
    await saveRewardRule(
      {
        eventCode: formData.get('eventCode'),
        questionType: formData.get('questionType'),
        amount: numberField(formData.get('amount')),
        thresholdPercent: threshold === null ? null : numberField(threshold),
        enabled: formData.has('enabled'),
      },
      actorValue,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '奖励规则已保存' }
  } catch (error) {
    return actionError(error)
  }
}

export async function deleteRewardRuleAction(
  _state: RewardRuleActionState,
  formData: FormData,
): Promise<RewardRuleActionState> {
  const actorValue = await actor()
  try {
    await deleteRewardRule(formData.get('eventCode'), actorValue, formData.get('questionType'))
    revalidatePath('/dashboard/settings/parameters')
    return { success: '奖励规则已删除' }
  } catch (error) {
    return actionError(error)
  }
}

export async function saveXpRuleRowAction(
  _state: RewardRuleActionState,
  formData: FormData,
): Promise<RewardRuleActionState> {
  const actorValue = await actor()
  try {
    await saveXpRuleRow(
      {
        questionType: formData.get('questionType'),
        rules: xpRuleCodes.map((eventCode) => {
          const mode = formData.get(`mode:${eventCode}`)
          return {
            eventCode,
            mode,
            amount: mode === 'inherit' ? null : numberField(formData.get(`amount:${eventCode}`)),
          }
        }),
      },
      actorValue,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: 'XP 配置已保存' }
  } catch (error) {
    return actionError(error)
  }
}
