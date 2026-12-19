'use server'

import { revalidatePath } from 'next/cache'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { disposeQuestionReport } from '@/modules/question-reports/admin-service'
import { QuestionReportError } from '@/modules/question-reports/domain'

/** Marks one learner question report confirmed or dismissed (ADR 0094). */
export async function disposeQuestionReportAction(
  reportId: string,
  wordId: string,
  result: 'confirmed' | 'dismissed',
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const session = await requireAdminPermission({ content: ['approve'] })
  const note = formData.get('note')
  try {
    await disposeQuestionReport(
      { reportId, result, note: typeof note === 'string' ? note : null },
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
    )
  } catch (error) {
    if (error instanceof QuestionReportError) return { error: error.message }
    return { error: '操作暂时不可用，请稍后再试。' }
  }
  revalidatePath(`/dashboard/words/${wordId}`)
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard')
  return { success: result === 'confirmed' ? '已标记为属实' : '已标记为无效' }
}
