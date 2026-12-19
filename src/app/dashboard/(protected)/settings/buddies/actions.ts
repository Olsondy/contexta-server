'use server'

import { revalidatePath } from 'next/cache'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  BuddyCatalogError,
  saveBuddyCatalogItem,
} from '@/modules/learning-rewards/admin-buddy-service'

export type BuddyCatalogActionState = {
  success?: string
  error?: string
  fieldErrors?: Record<string, string[]>
}

export async function saveBuddyCatalogAction(
  _state: BuddyCatalogActionState,
  formData: FormData,
): Promise<BuddyCatalogActionState> {
  const session = await requireAdminPermission({ buddyCatalog: ['write'] })
  const rawPrice = formData.get('pricePoints')
  const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '')
  const forms = formData.getAll('formId').map((formId) => {
    const level = formData.get(`formLevel:${text(formId)}`)
    return {
      formId: text(formId),
      name: text(formData.get(`formName:${text(formId)}`)),
      // Only advanced forms render a level field; an empty one is reported, not ignored.
      ...(level === null ? {} : { requiredLevel: text(level).trim() ? Number(level) : Number.NaN }),
    }
  })
  try {
    await saveBuddyCatalogItem(
      {
        buddyId: formData.get('buddyId'),
        name: text(formData.get('name')),
        forms,
        // Free buddies render no price field; the service rejects pricing for them.
        ...(rawPrice === null
          ? {}
          : {
              pricePoints:
                typeof rawPrice === 'string' && rawPrice.trim() ? Number(rawPrice) : Number.NaN,
              enabled: formData.has('enabled'),
            }),
      },
      { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() },
    )
    revalidatePath('/dashboard/settings/parameters')
    return { success: '伙伴设置已保存' }
  } catch (error) {
    if (error instanceof BuddyCatalogError) {
      return { error: error.message, fieldErrors: error.fieldErrors }
    }
    return { error: '操作暂时不可用，请稍后重试。' }
  }
}
