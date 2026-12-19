import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientShareChallengeRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleGetShareChallenge } from '@/modules/client-api/share-challenge-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ token: string }> }

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleGetShareChallenge(
    request,
    await context.params,
    getProductionClientShareChallengeRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientShareChallengeRuntime())
}
