import { handleListPublicWordbooks } from '@/modules/client-api/content-handlers'
import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { getProductionClientContentRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(async function GET(request: Request) {
  return handleListPublicWordbooks(request, getProductionClientContentRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientContentRuntime())
}
