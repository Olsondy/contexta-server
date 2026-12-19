import {
  handleCancelClosureRequest,
  handleClientCorsPreflight,
} from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ closureRequestId: string }> }

export const POST = withClientApiLogging(async function POST(
  request: Request,
  context: RouteParameters,
) {
  return handleCancelClosureRequest(
    request,
    await context.params,
    getProductionClientIdentityRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientIdentityRuntime())
}
