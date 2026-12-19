import {
  handleClientCorsPreflight,
  handleRefreshQqSession,
} from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = withClientApiLogging(async function POST(request: Request) {
  return handleRefreshQqSession(request, getProductionClientIdentityRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientIdentityRuntime())
}
