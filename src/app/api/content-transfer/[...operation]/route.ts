import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import { handlePushRequest } from '@/modules/content-transfer/push-route'

export const runtime = 'nodejs'

type Context = { params: Promise<{ operation: string[] }> }
const uuid = z.uuid()

export async function GET(request: Request, context: Context) {
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  if (!contentTransferAccess(getServerEnvironment().APP_ENV, 'admin').canImport)
    return new Response(null, { status: 404 })
  const { operation } = await context.params
  if (operation[0] === 'ping' && operation.length === 1) return handlePushRequest(request, 'ping')
  if (
    operation[0] === 'deliveries' &&
    operation.length === 2 &&
    operation[1] &&
    uuid.safeParse(operation[1]).success
  )
    return handlePushRequest(request, { id: operation[1], action: 'status' })
  return new Response(null, { status: 404 })
}

export async function POST(request: Request, context: Context) {
  if (!contentTransferAccess(getServerEnvironment().APP_ENV, 'admin').canImport)
    return new Response(null, { status: 404 })
  const { operation } = await context.params
  if (operation[0] !== 'deliveries') return new Response(null, { status: 404 })
  if (operation.length === 1) return handlePushRequest(request, 'create')
  const [, id, action] = operation
  if (
    operation.length === 3 &&
    id &&
    uuid.safeParse(id).success &&
    (action === 'part' || action === 'complete')
  )
    return handlePushRequest(request, { id, action })
  return new Response(null, { status: 404 })
}
