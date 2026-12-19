import { handleRedeemCode } from '@/modules/client-api/entitlement-handlers'
import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientEntitlementRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = withClientApiLogging(function POST(request: Request) {
  return handleRedeemCode(request, getProductionClientEntitlementRuntime())
})

export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientEntitlementRuntime())
}
