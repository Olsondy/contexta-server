import {
  handleBindWechatPhone,
  handleClientCorsPreflight,
} from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PUT = withClientApiLogging(async function PUT(request: Request) {
  return handleBindWechatPhone(request, getProductionClientIdentityRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientIdentityRuntime())
}
