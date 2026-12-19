import {
  handleClientCorsPreflight,
  handleUpdateProfile,
} from '@/modules/client-api/identity-handlers'
import { getProductionClientIdentityRuntime } from '@/modules/client-api/production'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const PATCH = withClientApiLogging(async function PATCH(request: Request) {
  return handleUpdateProfile(request, getProductionClientIdentityRuntime())
})

export async function OPTIONS(request: Request) {
  return handleClientCorsPreflight(request, getProductionClientIdentityRuntime())
}
