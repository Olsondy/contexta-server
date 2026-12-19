import {
  redeemCodeBodySchema,
  redeemCodeResponseV1Schema,
  wordbookEntitlementsResponseV1Schema,
  wordbookEntitlementV1Schema,
} from '@/modules/client-api/contracts/entitlements'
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
import type {
  EntitlementView,
  WordbookEntitlementService,
} from '@/modules/wordbook-entitlements/service'

export type ClientEntitlementRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken' | 'requireCapability'>
  entitlements: Pick<WordbookEntitlementService, 'listActiveEntitlements' | 'redeem'>
}

function assembleEntitlement(view: EntitlementView) {
  return wordbookEntitlementV1Schema.parse({
    entitlementId: view.entitlementId,
    scope:
      view.scope.type === 'allPaid'
        ? { type: 'allPaid' }
        : {
            type: 'wordbook',
            wordbookId: view.scope.wordbookId,
            wordbookTitleZh: view.wordbookName,
          },
    startsAt: view.startsAt.toISOString(),
    expiresAt: view.expiresAt?.toISOString() ?? null,
    // Periods are always whole days from startsAt (nextEntitlementPeriod).
    durationDays: view.expiresAt
      ? Math.round((view.expiresAt.getTime() - view.startsAt.getTime()) / 86_400_000)
      : null,
    source: view.source,
  })
}

async function entitlementResponse(
  request: Request,
  runtime: ClientEntitlementRuntime,
  work: () => Promise<Response>,
) {
  try {
    return withClientCors(request, await work(), runtime)
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

async function ordinaryAccountId(request: Request, runtime: ClientEntitlementRuntime) {
  const principal = await runtime.learnerIdentity.authenticateAccessToken(bearerCredential(request))
  await runtime.learnerIdentity.requireCapability(principal.account.id, 'ordinaryAccess')
  return principal.account.id
}

export async function handleListMyEntitlements(
  request: Request,
  runtime: ClientEntitlementRuntime,
) {
  return entitlementResponse(request, runtime, async () => {
    const accountId = await ordinaryAccountId(request, runtime)
    const items = await runtime.entitlements.listActiveEntitlements(accountId)
    return clientApiOk(
      wordbookEntitlementsResponseV1Schema,
      { items: items.map(assembleEntitlement) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}

export async function handleRedeemCode(request: Request, runtime: ClientEntitlementRuntime) {
  return entitlementResponse(request, runtime, async () => {
    const accountId = await ordinaryAccountId(request, runtime)
    const key = idempotencyKey(request)
    const body = redeemCodeBodySchema.parse(await jsonBody(request))
    const entitlement = await runtime.entitlements.redeem({
      accountId,
      code: body.code,
      idempotencyKey: key,
    })
    return clientApiOk(
      redeemCodeResponseV1Schema,
      { entitlement: assembleEntitlement(entitlement), badgesGranted: entitlement.badgesGranted },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  })
}
