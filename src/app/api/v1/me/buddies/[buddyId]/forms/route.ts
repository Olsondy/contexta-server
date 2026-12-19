import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientRewardsRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleGetBuddyForms } from '@/modules/client-api/reward-handlers'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: { params: Promise<{ buddyId: string }> },
) {
  return handleGetBuddyForms(request, await context.params, getProductionClientRewardsRuntime())
})
export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientRewardsRuntime())
}
