'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  listAgentCopyHistory,
  restoreAgentCopyVersion,
  saveAgentCopyVersion,
} from '@/modules/content/generation/agent-copy-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'

export type AgentCopyActionState = {
  success?: string
  error?: string
  code?: string
  fieldErrors?: Record<string, string[]>
  version?: number
}

async function actor(action: 'read' | 'write'): Promise<ContentActor> {
  const session = await requireAdminPermission({ agentCopy: [action] })
  return { adminUserId: session.user.id, role: session.user.role, requestId: createRequestId() }
}

function actionError(error: unknown): AgentCopyActionState {
  unstable_rethrow(error)
  if (error instanceof ContentServiceError) {
    return { error: error.message, code: error.code, fieldErrors: error.fieldErrors }
  }
  return { error: '操作暂时不可用，请刷新后重试。' }
}

export async function saveAgentCopyAction(input: unknown): Promise<AgentCopyActionState> {
  try {
    const saved = await saveAgentCopyVersion(input, await actor('write'))
    revalidatePath('/dashboard/settings/agent')
    return {
      success: `已保存为 v${saved.version}，之后开始的需求将使用新配置`,
      version: saved.version,
    }
  } catch (error) {
    return actionError(error)
  }
}

export async function restoreAgentCopyAction(input: unknown): Promise<AgentCopyActionState> {
  try {
    const restored = await restoreAgentCopyVersion(input, await actor('write'))
    revalidatePath('/dashboard/settings/agent')
    return {
      success: `已恢复为 v${restored.version}，之后开始的需求将使用该配置`,
      version: restored.version,
    }
  } catch (error) {
    return actionError(error)
  }
}

export async function listAgentCopyHistoryAction(input: unknown) {
  try {
    return { history: await listAgentCopyHistory(input, await actor('read')) }
  } catch (error) {
    return actionError(error)
  }
}
