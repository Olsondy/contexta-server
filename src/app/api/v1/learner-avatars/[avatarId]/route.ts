import { handleGetLearnerAvatar } from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteParameters = { params: Promise<{ avatarId: string }> }

export const GET = withClientApiLogging(async function GET(
  request: Request,
  context: RouteParameters,
) {
  return handleGetLearnerAvatar(request, await context.params, getProductionClientIdentityRuntime())
})
