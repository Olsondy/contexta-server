import { handleGetReleaseItem } from '@/modules/client-api/content-handlers'
import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientContentRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ releaseItemId: string }> }

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleGetReleaseItem(request, await context.params, getProductionClientContentRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientContentRuntime())
}
