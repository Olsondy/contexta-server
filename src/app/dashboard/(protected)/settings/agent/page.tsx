import { redirect } from 'next/navigation'
import { AgentCopyWorkbench } from '@/components/agent/agent-copy-workbench'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminSession } from '@/modules/auth/service'
import { getAgentCopyWorkbench } from '@/modules/content/generation/agent-copy-service'

export default async function AgentSettingsPage() {
  const session = await requireAdminSession()
  if (!hasAdminPermission(session.user.role, { agentCopy: ['read'] })) {
    redirect('/dashboard/forbidden')
  }
  const data = await getAgentCopyWorkbench({
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  })
  return <AgentCopyWorkbench data={data} />
}
