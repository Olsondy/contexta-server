import { handleQqOAuthCallback } from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(async function GET(request: Request) {
  return handleQqOAuthCallback(request, getProductionClientIdentityRuntime())
})
