import { resolveBuddyAssetBundle } from '@/modules/buddy-assets/registry'
import {
  buddyAssetBundlePathSchema,
  buddyAssetBundleResponseV1Schema,
} from '@/modules/client-api/contracts/buddy-assets'
import { clientApiErrors } from '@/modules/client-api/error-catalog'
import {
  ClientApiTransportError,
  clientApiErrorResponse,
  clientApiOk,
} from '@/modules/client-api/http'

export type BuddyAssetRuntime = { publicAssetOrigin: string }

function publicResponse(response: Response) {
  response.headers.set('Access-Control-Allow-Origin', '*')
  return response
}

export function handleGetBuddyAssetBundle(
  path: { buddyId: string; formId: string },
  runtime: BuddyAssetRuntime,
) {
  try {
    const { buddyId, formId } = buddyAssetBundlePathSchema.parse(path)
    const bundle = resolveBuddyAssetBundle(buddyId, formId, runtime.publicAssetOrigin)
    if (!bundle) throw new ClientApiTransportError(clientApiErrors.buddyAssetBundleNotFound)
    return publicResponse(
      clientApiOk(
        buddyAssetBundleResponseV1Schema,
        { bundle },
        {
          headers: { 'Cache-Control': 'public, max-age=300' },
        },
      ),
    )
  } catch (error) {
    return publicResponse(clientApiErrorResponse(error))
  }
}
