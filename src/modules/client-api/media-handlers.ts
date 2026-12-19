import {
  audioAssetPlaybackPathSchema,
  audioAssetPlaybackResponseV1Schema,
} from '@/modules/client-api/contracts/media'
import {
  bearerCredential,
  type ClientCorsConfiguration,
  clientApiErrorResponse,
  clientApiOk,
  clientIpAddress,
  withClientCors,
} from '@/modules/client-api/http'
import type { MediaPlaybackService } from '@/modules/client-api/media-playback-service'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'

export type ClientMediaRuntime = ClientCorsConfiguration & {
  learnerIdentity: Pick<LearnerIdentityService, 'authenticateAccessToken'>
  mediaPlayback: MediaPlaybackService
}

export function clientNetworkSource(request: Request): string {
  return clientIpAddress(request) ?? 'unknown'
}

export async function handleIssueAudioPlayback(
  request: Request,
  path: unknown,
  runtime: ClientMediaRuntime,
) {
  try {
    const principal = await runtime.learnerIdentity.authenticateAccessToken(
      bearerCredential(request),
    )
    const { audioAssetId } = audioAssetPlaybackPathSchema.parse(path)
    const issued = await runtime.mediaPlayback.issueAudioPlayback({
      accountId: principal.account.id,
      clientSessionId: principal.session.id,
      networkSource: clientNetworkSource(request),
      audioAssetId,
    })
    return withClientCors(
      request,
      clientApiOk(
        audioAssetPlaybackResponseV1Schema,
        {
          audioAssetId: issued.audioAssetId,
          playbackUrl: issued.playbackUrl,
          expiresAt: issued.expiresAt.toISOString(),
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      ),
      runtime,
    )
  } catch (error) {
    return withClientCors(request, clientApiErrorResponse(error), runtime)
  }
}
