'use server'

import { revalidatePath } from 'next/cache'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { adminProgressionService } from '@/modules/learning-rewards/admin-progression-service'
import { RewardRuleError } from '@/modules/learning-rewards/admin-rule-service'
import { maximumAccountLevel } from '@/modules/learning-rewards/buddy-progression'

export type ProgressionActionState = {
  success?: string
  error?: string
  fieldErrors?: Record<string, string[]>
}

export async function saveProgressionAction(
  _state: ProgressionActionState,
  data: FormData,
): Promise<ProgressionActionState> {
  const session = await requireAdminPermission({ rewardRule: ['write'] })
  const levels = Array.from({ length: maximumAccountLevel }, (_, index) => {
    const value = data.get(`level-${index + 1}`)
    return typeof value === 'string' && value.trim() !== ''
      ? { level: index + 1, minimumXp: Number(value) }
      : null
  }).filter((entry) => entry !== null)
  try {
    await adminProgressionService.saveLevels(
      { levels },
      {
        adminUserId: session.user.id,
        role: session.user.role,
        requestId: createRequestId(),
      },
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '等级设置已保存' }
  } catch (error) {
    if (error instanceof RewardRuleError)
      return { error: error.message, fieldErrors: error.fieldErrors }
    return { error: '等级设置暂时无法保存，请稍后重试。' }
  }
}
