import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientShareChallengeRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { handleIssueShareChallenge } from '@/modules/client-api/share-challenge-handlers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ sessionId: string; questionId: string }> }

export const POST = withClientApiLogging(async function POST(
  request: Request,
  context: RouteParameters,
) {
  return handleIssueShareChallenge(
    request,
    await context.params,
    getProductionClientShareChallengeRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientShareChallengeRuntime())
}
