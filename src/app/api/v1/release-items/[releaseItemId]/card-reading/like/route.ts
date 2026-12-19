import {
  handleGetCardReadingLike,
  handleLikeCardReading,
  handleUnlikeCardReading,
} from '@/modules/client-api/card-reading-like-handlers'
import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientCardReadingLikeRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ releaseItemId: string }> }

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleGetCardReadingLike(
    request,
    await context.params,
    getProductionClientCardReadingLikeRuntime(),
  )
})

export const PUT = withClientApiLogging(async function PUT(
  request: Request,
  context: RouteParameters,
) {
  return handleLikeCardReading(
    request,
    await context.params,
    getProductionClientCardReadingLikeRuntime(),
  )
})

export const DELETE = withClientApiLogging(async function DELETE(
  request: Request,
  context: RouteParameters,
) {
  return handleUnlikeCardReading(
    request,
    await context.params,
    getProductionClientCardReadingLikeRuntime(),
  )
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientCardReadingLikeRuntime())
}
