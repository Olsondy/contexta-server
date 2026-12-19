import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientRewardsRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleReportPracticeHeartbeat } from '@/modules/client-api/reward-handlers'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const POST = withClientApiLogging(function POST(request: Request) {
  return handleReportPracticeHeartbeat(request, getProductionClientRewardsRuntime())
})
export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientRewardsRuntime())
}
