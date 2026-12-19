import 'server-only'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { wordbooks } from '@/db/schema'
import { logger } from '@/lib/logger'
import { RenderFontUnavailableError } from '@/lib/render-fonts'
import { wordbookCoverPresetKeySchema } from '@/modules/content/wordbook-cover-presets'
import {
  renderTitledWordbookCover,
  type TitledCoverVariant,
  titledCoverHash,
} from '@/modules/content/wordbook-cover-titles'

const titledFilePattern = /^(cover|card)-([0-9a-f]{16})\.webp$/

type CoverSource = { coverPresetKey: string; name: string; titleEn: string | null }

/**
 * Rendered covers keyed by their content-addressed file name. A rename produces a new hash and so
 * a new key, which makes entries safe to keep for the life of the process. Pending renders are
 * shared so a deck of concurrent first requests renders each cover once.
 */
const renderedCoverLimit = 256
const renderedCovers = new Map<string, Promise<Buffer>>()

function cachedRender(cacheKey: string, render: () => Promise<Buffer>) {
  const cached = renderedCovers.get(cacheKey)
  if (cached) {
    renderedCovers.delete(cacheKey)
    renderedCovers.set(cacheKey, cached)
    return cached
  }
  const pending = render()
  renderedCovers.set(cacheKey, pending)
  pending.catch(() => renderedCovers.delete(cacheKey))
  if (renderedCovers.size > renderedCoverLimit) {
    const oldest = renderedCovers.keys().next().value
    if (oldest !== undefined) renderedCovers.delete(oldest)
  }
  return pending
}

async function loadCoverSource(wordbookId: string): Promise<CoverSource | null> {
  const [row] = await db
    .select({
      coverPresetKey: wordbooks.coverPresetKey,
      name: wordbooks.name,
      titleEn: wordbooks.titleEn,
    })
    .from(wordbooks)
    .where(eq(wordbooks.id, wordbookId))
    .limit(1)
  return row ?? null
}

/** Serves `/wordbook-covers/titled/<wordbookId>/<variant>-<hash>.webp` (ADR 0101 §4). */
export async function readTitledWordbookCover(
  wordbookId: string,
  file: string,
  load: (wordbookId: string) => Promise<CoverSource | null> = loadCoverSource,
) {
  const absent = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const match = titledFilePattern.exec(file)
  if (!match || !z.uuid().safeParse(wordbookId).success) return absent()
  const [, variant, hash] = match as unknown as [string, TitledCoverVariant, string]
  const source = await load(wordbookId)
  const key = wordbookCoverPresetKeySchema.safeParse(source?.coverPresetKey)
  // A stale hash must not be cached as the new image under the old URL.
  if (!source || !key.success || !source.name.trim()) return absent()
  if (titledCoverHash(key.data, source) !== hash) return absent()
  let bytes: Buffer
  try {
    bytes = await cachedRender(`${wordbookId}/${file}`, () =>
      renderTitledWordbookCover(key.data, source, variant),
    )
  } catch (error) {
    if (!(error instanceof RenderFontUnavailableError)) throw error
    // A host without the render fonts must not have a broken answer cached as immutable (ADR 0119).
    logger.error({ err: error, wordbookId, file }, 'titled wordbook cover fonts are not installed')
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
