import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleAppendTrainingEvent } from '@/modules/client-api/learning-handlers'
import { getProductionClientLearningRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ sessionId: string }> }

export const POST = withClientApiLogging(async function POST(
  request: Request,
  context: RouteParameters,
) {
  return handleAppendTrainingEvent(
    request,
    await context.params,
    getProductionClientLearningRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLearningRuntime())
}
