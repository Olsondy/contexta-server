import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientStoreRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleStoreOrder } from '@/modules/client-api/store-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await context.params
  return handleStoreOrder(request, orderId, getProductionClientStoreRuntime())
})
export function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientStoreRuntime())
}
