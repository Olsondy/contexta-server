import { and, eq } from 'drizzle-orm'
import { db } from '@/db/client'
import { wordRevisionContexts, wordRevisions } from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { cardReadingFingerprint } from '@/modules/card-reading-likes/domain'
import {
  type CardReadingLikeRepository,
  createDrizzleCardReadingLikeRepository,
} from '@/modules/card-reading-likes/repository'
import { cardReadingFromAnchor } from '@/modules/content/release/snapshot-builder'
import type { ContentActor } from '@/modules/content/service-contracts'

/**
 * Likes of the card reading in one Revision, by the same fingerprint learners like (ADR 0097).
 * Null when the actor may not read content or the Revision has no complete reading.
 */
export async function countRevisionCardReadingLikes(
  revisionId: string,
  actor: ContentActor,
  repository: Pick<
    CardReadingLikeRepository,
    'countLikes'
  > = createDrizzleCardReadingLikeRepository(),
): Promise<number | null> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) return null
  const [anchor] = await db
    .select({
      wordId: wordRevisions.wordId,
      title: wordRevisionContexts.title,
      titleZh: wordRevisionContexts.titleZh,
      paragraphs: wordRevisionContexts.paragraphs,
      translationZh: wordRevisionContexts.translationZh,
      targetOccurrences: wordRevisionContexts.targetOccurrences,
    })
    .from(wordRevisionContexts)
    .innerJoin(wordRevisions, eq(wordRevisions.id, wordRevisionContexts.wordRevisionId))
    .where(
      and(
        eq(wordRevisionContexts.wordRevisionId, revisionId),
        eq(wordRevisionContexts.kind, 'anchor_reading'),
      ),
    )
    .limit(1)
  const reading = anchor ? cardReadingFromAnchor(anchor) : null
  if (!anchor || !reading) return null
  return repository.countLikes({
    wordId: anchor.wordId,
    cardReadingHash: cardReadingFingerprint(reading),
  })
}
