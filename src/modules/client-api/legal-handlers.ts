import { cacheableResponse } from '@/modules/client-api/content-handlers'
import {
  acceptUserAgreementBodySchema,
  acceptUserAgreementResponseV1Schema,
  userAgreementResponseV1Schema,
} from '@/modules/client-api/contracts/legal'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  bearerCredential,
  ClientApiTransportError,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  jsonBody,
  withClientCors,
} from '@/modules/client-api/http'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import type { UserAgreementService } from '@/modules/user-agreements/service'

export type ClientLegalRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  userAgreements: UserAgreementService
}

/** `GET /legal/user-agreement`: the current User Agreement, readable before signing in. */
export async function handleGetUserAgreement(request: Request, runtime: ClientLegalRuntime) {
  try {
    const agreement = runtime.userAgreements.currentDocument()
    return withClientCors(
      request,
      cacheableResponse(request, userAgreementResponseV1Schema, { agreement }),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

/** `PUT /me/user-agreement-acceptance`: accepts the current version; repeating it is harmless. */
export async function handleAcceptUserAgreement(request: Request, runtime: ClientLegalRuntime) {
  try {
    const { account } = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    const body = acceptUserAgreementBodySchema.safeParse(await jsonBody(request))
    if (!body.success) throw new ClientApiTransportError(clientApiErrors.invalidRequest)
    const result = await runtime.userAgreements.accept({
      accountId: account.id,
      version: body.data.version,
      source: 'prompt',
    })
    if (result.status === 'outdated') {
      throw new ClientApiTransportError(clientApiErrors.userAgreementVersionOutdated, {
        currentVersion: result.currentVersion,
      })
    }
    return withClientCors(
      request,
      clientApiOk(
        acceptUserAgreementResponseV1Schema,
        { userAgreement: result.state },
        { headers: { 'Cache-Control': 'no-store' } },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
