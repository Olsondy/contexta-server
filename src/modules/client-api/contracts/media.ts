import { z } from 'zod'
import {
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'

export const audioAssetPlaybackPathSchema = z.strictObject({ audioAssetId: z.uuid() })

export const audioAssetPlaybackResponseV1Schema = withRequestId({
  audioAssetId: opaqueIdSchema,
  playbackUrl: z.url(),
  expiresAt: isoDateTimeSchema,
})

export type AudioAssetPlaybackResponseV1 = z.infer<typeof audioAssetPlaybackResponseV1Schema>
