import { handleWechatPaymentMessage } from '@/modules/purchases/messages'
import { getPurchaseService, getWechatMessageConfiguration } from '@/modules/purchases/production'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function handle(request: Request) {
  return handleWechatPaymentMessage(request, getWechatMessageConfiguration(), getPurchaseService())
}

export const GET = handle
export const POST = handle
