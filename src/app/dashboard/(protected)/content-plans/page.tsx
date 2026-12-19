import { redirect } from 'next/navigation'
import { AgentWorkbench } from '@/components/agent/agent-workbench'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminSession } from '@/modules/auth/service'
import { getSchemeWorkbench } from '@/modules/content/generation/workbench-service'

export default async function ContentPlansPage({
  searchParams,
}: {
  searchParams: Promise<{
    schemeId?: string | string[]
    conversationId?: string | string[]
    turnId?: string | string[]
    stepId?: string | string[]
    new?: string | string[]
  }>
}) {
  const [query, session] = await Promise.all([searchParams, requireAdminSession()])
  if (!hasAdminPermission(session.user.role, { content: ['read'] })) {
    redirect('/dashboard/forbidden')
  }
  const startsNewConversation = query.new === '1'
  const data = await getSchemeWorkbench(
    startsNewConversation
      ? { newConversation: true }
      : {
          schemeId: typeof query.schemeId === 'string' ? query.schemeId : undefined,
          conversationId:
            typeof query.conversationId === 'string' ? query.conversationId : undefined,
        },
    {
      adminUserId: session.user.id,
      role: session.user.role,
      requestId: createRequestId(),
    },
  )
  return (
    <AgentWorkbench
      data={data}
      draftOwnerId={session.user.id}
      focusSchemeId={
        typeof query.schemeId === 'string' &&
        data.selectedConversation?.id === data.selectedScheme?.conversationId
          ? query.schemeId
          : undefined
      }
      focusTurnId={typeof query.turnId === 'string' ? query.turnId : undefined}
      focusStepId={typeof query.stepId === 'string' ? query.stepId : undefined}
    />
  )
}
