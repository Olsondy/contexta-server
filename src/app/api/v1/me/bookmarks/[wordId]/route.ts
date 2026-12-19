import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleRemoveBookmark, handleSetBookmark } from '@/modules/client-api/learning-handlers'
import { getProductionClientLearningRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ wordId: string }> }

export const PUT = withClientApiLogging(async function PUT(
  request: Request,
  context: RouteParameters,
) {
  return handleSetBookmark(request, await context.params, getProductionClientLearningRuntime())
})

export const DELETE = withClientApiLogging(async function DELETE(
  request: Request,
  context: RouteParameters,
) {
  return handleRemoveBookmark(request, await context.params, getProductionClientLearningRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLearningRuntime())
}
