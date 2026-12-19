import { handleClientCorsPreflight } from '@/modules/client-api/identity-handlers'
import { handleAcceptUserAgreement } from '@/modules/client-api/legal-handlers'
import { getProductionClientLegalRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PUT = withClientApiLogging(async function PUT(request: Request) {
  return handleAcceptUserAgreement(request, getProductionClientLegalRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientLegalRuntime())
}
