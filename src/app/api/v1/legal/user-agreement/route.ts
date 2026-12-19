import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleGetUserAgreement } from '@/modules/client-api/legal-handlers'
import { getProductionClientLegalRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(async function GET(request: Request) {
  return handleGetUserAgreement(request, getProductionClientLegalRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLegalRuntime())
}
