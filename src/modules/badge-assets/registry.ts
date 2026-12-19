import {
  type BadgeDefinition,
  badgeIdSchema,
  badgeVersionSchema,
  defaultBadgeDefinitions,
} from '@/modules/learning-rewards/badge-definition'

/** Full catalog metadata is separate from personal award ownership. */
export function resolveBadgeAssets(
  publicAssetOrigin: string,
  definitions: readonly BadgeDefinition[] = defaultBadgeDefinitions,
) {
  const seen = new Set<string>()
  return definitions.map((definition) => {
    const id = badgeIdSchema.parse(definition.id)
    const version = badgeVersionSchema.parse(definition.assetVersion)
    if (seen.has(id)) throw new Error('Duplicate badge asset definition')
    seen.add(id)
    const base = new URL(`/badge-assets/${id}/${version}/`, publicAssetOrigin)
    return {
      badgeId: id,
      name: definition.name,
      description: definition.description,
      material: definition.material,
      version,
      width: 512,
      height: 512,
      format: 'image/png' as const,
      colorUrl: new URL('color.png', base).toString(),
      grayscaleUrl: new URL('grayscale.png', base).toString(),
    }
  })
}
