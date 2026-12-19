import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientRewardsRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleListRewardTransactions } from '@/modules/client-api/reward-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(function GET(request: Request) {
  return handleListRewardTransactions(request, getProductionClientRewardsRuntime())
})

export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientRewardsRuntime())
}
