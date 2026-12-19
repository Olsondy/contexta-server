import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientStoreRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleStoreProducts } from '@/modules/client-api/store-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = withClientApiLogging(function GET(request: Request) {
  return handleStoreProducts(request, getProductionClientStoreRuntime())
})
export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientStoreRuntime())
}
