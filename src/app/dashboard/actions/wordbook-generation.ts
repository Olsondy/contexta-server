'use server'

import { unstable_rethrow } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import { createWordbookGenerationHandoff } from '@/modules/content/generation/wordbook-generation-service'
import { ContentServiceError } from '@/modules/content/service-contracts'

export async function prepareWordbookGenerationAction(input: {
  wordbookId: string
  wordIds: string[]
}): Promise<
  | { conversationId: string; prefill: string; ownerId: string; error?: never }
  | { error: string; conversationId?: never }
> {
  const session = await requireAdminPermission({ content: ['update'] })
  try {
    return await createWordbookGenerationHandoff(input, {
      adminUserId: session.user.id,
      role: session.user.role,
      requestId: createRequestId(),
    })
  } catch (error) {
    unstable_rethrow(error)
    return {
      error:
        error instanceof ContentServiceError ? error.message : '未能带入内容助手，请稍后重试。',
    }
  }
}
