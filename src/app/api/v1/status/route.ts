import { apiOk } from '@/lib/api-response'
import { withClientApiLogging } from '@/modules/client-api/request-logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withClientApiLogging(async function GET(_request: Request) {
  return apiOk({
    service: 'contexta-server',
    version: 'v1',
    status: 'ok',
    timestamp: new Date().toISOString(),
  })
})
