import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleGetLearningState } from '@/modules/client-api/learning-handlers'
import { getProductionClientLearningRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(async function GET(request: Request) {
  return handleGetLearningState(request, getProductionClientLearningRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLearningRuntime())
}
