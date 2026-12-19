import { handleGetBuddyAssetBundle } from '@/modules/client-api/buddy-asset-handlers'
import { getProductionBuddyAssetRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ buddyId: string; formId: string }> }

export const GET = withClientApiLogging(async function GET(
  _request: Request,
  context: RouteParameters,
) {
  return handleGetBuddyAssetBundle(await context.params, getProductionBuddyAssetRuntime())
})

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
    },
  })
}
