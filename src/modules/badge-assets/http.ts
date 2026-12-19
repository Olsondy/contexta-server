import { and, eq } from 'drizzle-orm'
import { db } from '@/db/client'
import { learningBadgeAssetVersions } from '@/db/schema/badge-definitions'
import { badgeLocalStore } from '@/modules/learning-rewards/admin-badge-service'
import {
  badgeIdSchema,
  badgeVersionSchema,
  defaultBadgeDefinitions,
} from '@/modules/learning-rewards/badge-definition'
import type { createBadgeLocalStore } from './local-store'

export async function readPublishedBadgeImage(
  parts: readonly string[],
  store: ReturnType<typeof createBadgeLocalStore> = badgeLocalStore(),
) {
  const absent = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  if (parts.length !== 3) return absent()
  const [badgeId, version, file] = parts
  if (
    !badgeIdSchema.safeParse(badgeId).success ||
    !badgeVersionSchema.safeParse(version).success ||
    (file !== 'color.png' && file !== 'grayscale.png')
  )
    return absent()
  const id = badgeId as string
  const hash = version as string
  const initial = defaultBadgeDefinitions.some(
    (entry) => entry.id === id && entry.assetVersion === hash,
  )
  if (!initial) {
    const [published] = await db
      .select({ badgeId: learningBadgeAssetVersions.badgeId })
      .from(learningBadgeAssetVersions)
      .where(
        and(
          eq(learningBadgeAssetVersions.badgeId, id),
          eq(learningBadgeAssetVersions.version, hash),
        ),
      )
      .limit(1)
    if (!published) return absent()
  }
  if (initial) await store.initializeDefaults()
  const bytes = await store.read(id, hash, file === 'color.png' ? 'color' : 'grayscale')
  if (!bytes) return absent()
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/png',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
