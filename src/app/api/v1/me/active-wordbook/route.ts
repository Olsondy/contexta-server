import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleSetActiveWordbook } from '@/modules/client-api/learning-handlers'
import { getProductionClientLearningRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PUT = withClientApiLogging(async function PUT(request: Request) {
  return handleSetActiveWordbook(request, getProductionClientLearningRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLearningRuntime())
}
