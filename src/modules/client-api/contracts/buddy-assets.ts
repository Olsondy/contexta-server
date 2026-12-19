import { z } from 'zod'
import { buddySourceBundleSchema, buddySourceLayerSchema } from '@/modules/buddy-assets/schema'
import { withRequestId } from '@/modules/client-api/contracts/common'

export const buddyAssetBundlePathSchema = z.strictObject({
  buddyId: z.string().regex(/^[a-z0-9-]+$/),
  formId: z.string().regex(/^[a-z0-9-]+$/),
})

const publicLayers = buddySourceLayerSchema.options.map((layer) => {
  const { file: _file, ...shape } = layer.shape
  return z.strictObject({ ...shape, format: z.literal('image/svg+xml'), url: z.url() })
})

export const buddyAssetBundleResponseV1Schema = withRequestId({
  bundle: buddySourceBundleSchema.extend({
    layers: z.array(z.union(publicLayers)).min(1),
  }),
})
