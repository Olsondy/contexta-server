import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientShareChallengeRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleAnswerShareChallenge } from '@/modules/client-api/share-challenge-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ token: string }> }

export const POST = withClientApiLogging(async function POST(
  request: Request,
  context: RouteParameters,
) {
  return handleAnswerShareChallenge(
    request,
    await context.params,
    getProductionClientShareChallengeRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientShareChallengeRuntime())
}
