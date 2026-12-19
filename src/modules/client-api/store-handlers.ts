import {
  createStoreOrderBodySchema,
  createStoreOrderResponseV1Schema,
  storeOrderPathSchema,
  storeOrderResponseV1Schema,
  storeProductsQuerySchema,
  storeProductsResponseV1Schema,
} from '@/modules/client-api/contracts/store'
import {
  bearerCredential,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  idempotencyKey,
  jsonBody,
  withClientCors,
} from '@/modules/client-api/http'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { PurchaseError } from '@/modules/purchases/domain'
import type { PurchaseService } from '@/modules/purchases/service'

export type ClientStoreRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken' | 'requireCapability'>
  purchases: Pick<PurchaseService, 'listProducts' | 'createOrder' | 'getOrder'>
}

async function handle(
  request: Request,
  runtime: ClientStoreRuntime,
  work: (accountId: string) => Promise<Response>,
) {
  try {
    const principal = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    await runtime.learnerIdentity.requireCapability(principal.account.id, 'ordinaryAccess')
    if (principal.session.channel !== 'wechat') throw new PurchaseError('ACCOUNT_UNAVAILABLE')
    return withClientCors(request, await work(principal.account.id), runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

const headers = { 'Cache-Control': 'private, no-store' }

export function handleStoreProducts(request: Request, runtime: ClientStoreRuntime) {
  return handle(request, runtime, async (accountId) => {
    const query = storeProductsQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    )
    return clientApiOk(
      storeProductsResponseV1Schema,
      { items: await runtime.purchases.listProducts(accountId, query.wordbookId) },
      { headers },
    )
  })
}

export function handleCreateStoreOrder(request: Request, runtime: ClientStoreRuntime) {
  return handle(request, runtime, async (accountId) => {
    const key = idempotencyKey(request)
    const body = createStoreOrderBodySchema.parse(await jsonBody(request))
    const order = await runtime.purchases.createOrder({ ...body, accountId, idempotencyKey: key })
    return clientApiOk(
      createStoreOrderResponseV1Schema,
      { orderId: order.orderId, ...order.payment },
      { status: 201, headers },
    )
  })
}

export function handleStoreOrder(request: Request, orderId: string, runtime: ClientStoreRuntime) {
  return handle(request, runtime, async (accountId) => {
    const path = storeOrderPathSchema.parse({ orderId })
    return clientApiOk(
      storeOrderResponseV1Schema,
      await runtime.purchases.getOrder(accountId, path.orderId),
      { headers },
    )
  })
}
