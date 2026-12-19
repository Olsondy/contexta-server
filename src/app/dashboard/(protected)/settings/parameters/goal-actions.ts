'use server'
import { revalidatePath } from 'next/cache'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { mutateGoalConfiguration } from '@/modules/learning-rewards/admin-goal-service'
import { RewardRuleError } from '@/modules/learning-rewards/admin-rule-service'
export async function goalConfigurationAction(
  operation: 'save' | 'delete' | 'mapping',
  _state: ContentActionState,
  form: FormData,
): Promise<ContentActionState> {
  const session = await requireAdminPermission({ rewardRule: ['write'] })
  const text = (key: string) => String(form.get(key) ?? '')
  try {
    const revision = Number(text('revision'))
    const input =
      operation === 'mapping'
        ? { revision, mapping: JSON.parse(text('mapping')) }
        : operation === 'delete'
          ? {
              revision,
              id: text('id'),
              ...(text('replacementId') ? { replacementId: text('replacementId') } : {}),
            }
          : {
              revision,
              ...(text('id') ? { id: text('id') } : {}),
              name: text('name'),
              minutes: Number(text('minutes')),
              questions: Number(text('questions')),
              words: Number(text('words')),
            }
    await mutateGoalConfiguration(
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
      operation,
      input,
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: operation === 'delete' ? '套组已删除' : '配置已保存' }
  } catch (error) {
    if (error instanceof RewardRuleError)
      return { error: error.message, fieldErrors: error.fieldErrors }
    return { error: '操作未完成，请稍后重试' }
  }
}
