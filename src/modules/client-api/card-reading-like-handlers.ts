import { cardReadingFingerprint } from '@/modules/card-reading-likes/domain'
import type { CardReadingLikeService } from '@/modules/card-reading-likes/service'
import {
  cardReadingLikePathSchema,
  cardReadingLikeResponseV1Schema,
} from '@/modules/client-api/contracts/content'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  bearerCredential,
  ClientApiTransportError,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  idempotencyKey,
  withClientCors,
} from '@/modules/client-api/http'
import type { ClientReleaseReader } from '@/modules/content/release/client-reader'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'

export type ClientCardReadingLikeRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  releaseReader: Pick<ClientReleaseReader, 'getReleaseItem'>
  cardReadingLikes: CardReadingLikeService
}

type Action = { kind: 'get' } | { kind: 'set'; liked: boolean }

/** The learner and the like target of the item's frozen card reading (ADR 0097). */
async function resolveTarget(
  request: Request,
  path: unknown,
  runtime: ClientCardReadingLikeRuntime,
) {
  const { releaseItemId } = cardReadingLikePathSchema.parse(path)
  const { account } = await runtime.learnerIdentity.authenticateAccessToken(
    bearerCredential(request),
  )
  const result = await runtime.releaseReader.getReleaseItem(releaseItemId)
  if (result.status === 'revoked') throw new ClientApiTransportError(clientApiErrors.releaseRevoked)
  if (result.status === 'unavailable') {
    throw new ClientApiTransportError(clientApiErrors.releaseItemNotFound)
  }
  if (result.status === 'releaseChanged') {
    throw new ClientApiTransportError(clientApiErrors.releaseChanged, {
      currentReleaseId: result.currentReleaseId,
    })
  }
  return {
    accountId: account.id,
    wordId: result.item.wordId,
    cardReadingHash: cardReadingFingerprint(result.item.snapshot.card.reading),
  }
}

async function handle(
  request: Request,
  path: unknown,
  runtime: ClientCardReadingLikeRuntime,
  action: Action,
) {
  try {
    const target = await resolveTarget(request, path, runtime)
    const like =
      action.kind === 'get'
        ? await runtime.cardReadingLikes.get(target)
        : await runtime.cardReadingLikes.set({
            ...target,
            liked: action.liked,
            idempotencyKey: idempotencyKey(request),
          })
    return withClientCors(
      request,
      clientApiOk(
        cardReadingLikeResponseV1Schema,
        { like },
        { headers: { 'Cache-Control': 'private, no-store' } },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}

/** `GET /release-items/{releaseItemId}/card-reading/like`. */
export function handleGetCardReadingLike(
  request: Request,
  path: unknown,
  runtime: ClientCardReadingLikeRuntime,
) {
  return handle(request, path, runtime, { kind: 'get' })
}

/** `PUT /release-items/{releaseItemId}/card-reading/like`. */
export function handleLikeCardReading(
  request: Request,
  path: unknown,
  runtime: ClientCardReadingLikeRuntime,
) {
  return handle(request, path, runtime, { kind: 'set', liked: true })
}

/** `DELETE /release-items/{releaseItemId}/card-reading/like`. */
export function handleUnlikeCardReading(
  request: Request,
  path: unknown,
  runtime: ClientCardReadingLikeRuntime,
) {
  return handle(request, path, runtime, { kind: 'set', liked: false })
}
