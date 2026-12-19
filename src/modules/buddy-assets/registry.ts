import { statSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import rawRegistry from '@/modules/buddy-assets/registry.generated.json'
import { buddySourceBundleSchema } from '@/modules/buddy-assets/schema'

export { buddySourceBundleSchema } from '@/modules/buddy-assets/schema'

const byKey = new Map<string, z.infer<typeof buddySourceBundleSchema>>()
const duplicateKeys = new Set<string>()
const parsedRegistry = z.strictObject({ bundles: z.array(z.unknown()) }).safeParse(rawRegistry)
for (const candidate of parsedRegistry.success ? parsedRegistry.data.bundles : []) {
  const parsed = buddySourceBundleSchema.safeParse(candidate)
  if (!parsed.success) continue
  const bundle = parsed.data
  const key = `${bundle.buddyId}:${bundle.form}`
  if (byKey.has(key) || duplicateKeys.has(key)) {
    byKey.delete(key)
    duplicateKeys.add(key)
    continue
  }
  byKey.set(key, bundle)
}

function publishedBundle(buddyId: string, form: string) {
  const bundle = byKey.get(`${buddyId}:${form}`)
  if (!bundle) return null
  const directory = path.join('public', 'buddy-assets', buddyId, form, bundle.version)
  try {
    for (const layer of bundle.layers) {
      if (statSync(path.join(directory, layer.file)).size !== layer.bytes) return null
    }
  } catch {
    return null
  }
  return bundle
}

export function hasPublishedBuddyAssetBundle(buddyId: string, formId: string): boolean {
  return publishedBundle(buddyId, formId) !== null
}

export function resolveBuddyAssetBundle(buddyId: string, form: string, publicAssetOrigin: string) {
  const bundle = publishedBundle(buddyId, form)
  if (!bundle) return null
  const base = new URL(
    `/buddy-assets/${bundle.buddyId}/${bundle.form}/${bundle.version}/`,
    publicAssetOrigin,
  )
  return {
    rigVersion: bundle.rigVersion,
    buddyId: bundle.buddyId,
    form: bundle.form,
    version: bundle.version,
    canvas: bundle.canvas,
    background: bundle.background,
    cropSide: bundle.cropSide,
    naturalCorner: bundle.naturalCorner,
    entrance: bundle.entrance,
    layers: bundle.layers.map(({ file, ...layer }) => ({
      ...layer,
      format: 'image/svg+xml' as const,
      url: new URL(file, base).toString(),
    })),
  }
}

export function resolveBuddyAssetReference(
  buddyId: string,
  form: string,
  publicAssetOrigin: string,
) {
  const bundle = publishedBundle(buddyId, form)
  if (!bundle) return null
  return {
    formId: bundle.form,
    bundleVersion: bundle.version,
    assetBundleUrl: new URL(
      `/api/v1/buddies/${buddyId}/forms/${form}/asset-bundle`,
      publicAssetOrigin,
    ).toString(),
  }
}
