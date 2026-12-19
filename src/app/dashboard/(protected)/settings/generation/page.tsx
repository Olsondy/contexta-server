import { redirect } from 'next/navigation'
import { ProviderGovernanceWorkbench } from '@/components/agent/provider-governance-workbench'
import { ModelOverviewPanel } from '@/components/overview/model-overview'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminSession } from '@/modules/auth/service'
import {
  type GovernanceEnvironment,
  providerCallFilterSchema,
} from '@/modules/content/generation/governance-contracts'
import {
  getProviderCallDiagnostics,
  getProviderGovernanceWorkbench,
  listProviderCalls,
} from '@/modules/content/generation/governance-service'
import { parseProviderCallFilters } from '@/modules/content/generation/provider-call-filters'
import { getTtsGovernanceWorkbench } from '@/modules/content/tts/governance-service'
import { getOverviewService } from '@/modules/operational-overview'
import { overviewRange } from '@/modules/operational-overview/range'

const environments: GovernanceEnvironment[] = ['local', 'test', 'staging', 'production']

export default async function GenerationSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [query, session] = await Promise.all([searchParams, requireAdminSession()])
  if (!hasAdminPermission(session.user.role, { generationConfig: ['read'] })) {
    redirect('/dashboard/forbidden')
  }
  const value = (key: string) => (typeof query[key] === 'string' ? query[key] : undefined)
  const selectedCallId = value('callId')
  const requestedSection = value('section') ?? (selectedCallId ? 'calls' : 'overview')
  const section = ['overview', 'catalog', 'tts', 'calls', 'changes'].includes(requestedSection)
    ? requestedSection
    : 'overview'
  const requestedEnvironment = section === 'overview' ? undefined : value('environment')
  const environment = environments.includes(requestedEnvironment as GovernanceEnvironment)
    ? (requestedEnvironment as GovernanceEnvironment)
    : getServerEnvironment().APP_ENV
  const actor = {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
  const { filter, fieldErrors } = parseProviderCallFilters(query)
  const [data, ttsData] = await Promise.all([
    getProviderGovernanceWorkbench(
      {
        environment,
        ...(filter && section === 'calls' ? { callFilter: filter } : { skipCalls: true }),
      },
      actor,
    ),
    getTtsGovernanceWorkbench(environment, actor),
  ])
  let range = overviewRange({}),
    rangeError: string | undefined
  if (section === 'overview') {
    try {
      range = overviewRange({ from: value('from'), to: value('to'), period: value('period') })
    } catch (error) {
      rangeError = error instanceof Error ? error.message : '日期范围无效'
    }
  }
  const overview =
    section === 'overview'
      ? await getOverviewService().models(session.user.role, range, Boolean(value('refresh')))
      : null
  let selectedCall = data.calls.items.find((call) => call.id === selectedCallId) ?? null
  if (section === 'calls' && selectedCallId && !selectedCall) {
    const detailFilter = providerCallFilterSchema.safeParse({ callId: selectedCallId, pageSize: 1 })
    if (detailFilter.success) {
      selectedCall = (await listProviderCalls(detailFilter.data, actor)).items[0] ?? null
    }
  }
  const selectedCallDiagnostics = selectedCall
    ? await getProviderCallDiagnostics(selectedCall.id, actor)
    : null
  return (
    <ProviderGovernanceWorkbench
      data={data}
      overview={
        overview ? <ModelOverviewPanel data={overview} range={range} error={rangeError} /> : null
      }
      section={section}
      selectedCallId={selectedCallId}
      selectedCall={selectedCall}
      selectedCallDiagnostics={selectedCallDiagnostics}
      callFilterErrors={fieldErrors}
      ttsData={ttsData}
    />
  )
}
