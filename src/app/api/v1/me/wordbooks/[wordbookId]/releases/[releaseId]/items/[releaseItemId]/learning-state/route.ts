import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleGetWordLearningState } from '@/modules/client-api/learning-handlers'
import { getProductionClientLearningRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = {
  params: Promise<{ wordbookId: string; releaseId: string; releaseItemId: string }>
}

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleGetWordLearningState(
    request,
    await context.params,
    getProductionClientLearningRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLearningRuntime())
}
