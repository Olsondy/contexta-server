import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleIssueAudioPlayback } from '@/modules/client-api/media-handlers'
import { getProductionClientMediaRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ audioAssetId: string }> }

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleIssueAudioPlayback(request, await context.params, getProductionClientMediaRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientMediaRuntime())
}
