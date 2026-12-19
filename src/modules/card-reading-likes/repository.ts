import { and, count, eq, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import { cardReadingLikes } from '@/db/schema'
import type {
  CardReadingLikeState,
  CardReadingLikeTarget,
} from '@/modules/card-reading-likes/domain'
import { replayPreference, savePreference } from '@/modules/learning-facts/repository'

export type SetCardReadingLikeRecord = CardReadingLikeTarget & {
  accountId: string
  liked: boolean
  idempotencyKey: string
  requestHash: string
  at: Date
}

export type CardReadingLikeRepository = {
  getState(input: CardReadingLikeTarget & { accountId: string }): Promise<CardReadingLikeState>
  /** Likes or unlikes; an account already in the target state is left unchanged. */
  setLiked(input: SetCardReadingLikeRecord): Promise<CardReadingLikeState>
  countLikes(target: CardReadingLikeTarget): Promise<number>
  deleteAccountLikes(accountId: string): Promise<void>
}

const command = 'setCardReadingLike'

type Handle = Pick<typeof db, 'select'>

async function readState(
  handle: Handle,
  input: CardReadingLikeTarget & { accountId: string },
): Promise<CardReadingLikeState> {
  const [row] = await handle
    .select({
      count: count(),
      likedByMe: sql<boolean>`coalesce(bool_or(${cardReadingLikes.accountId} = ${input.accountId}), false)`,
    })
    .from(cardReadingLikes)
    .where(
      and(
        eq(cardReadingLikes.wordId, input.wordId),
        eq(cardReadingLikes.cardReadingHash, input.cardReadingHash),
      ),
    )
  return { count: row?.count ?? 0, likedByMe: row?.likedByMe ?? false }
}

export function createDrizzleCardReadingLikeRepository(): CardReadingLikeRepository {
  return {
    async getState(input) {
      return readState(db, input)
    },
    async setLiked(input) {
      return db.transaction(async (tx) => {
        const replay = await replayPreference(tx, { ...input, command })
        if (replay) return replay as CardReadingLikeState
        if (input.liked) {
          await tx
            .insert(cardReadingLikes)
            .values({
              accountId: input.accountId,
              wordId: input.wordId,
              cardReadingHash: input.cardReadingHash,
              createdAt: input.at,
            })
            .onConflictDoNothing()
        } else {
          await tx
            .delete(cardReadingLikes)
            .where(
              and(
                eq(cardReadingLikes.accountId, input.accountId),
                eq(cardReadingLikes.wordId, input.wordId),
                eq(cardReadingLikes.cardReadingHash, input.cardReadingHash),
              ),
            )
        }
        const state = await readState(tx, input)
        await savePreference(tx, { ...input, command, response: state })
        return state
      })
    },
    async countLikes(target) {
      const [row] = await db
        .select({ count: count() })
        .from(cardReadingLikes)
        .where(
          and(
            eq(cardReadingLikes.wordId, target.wordId),
            eq(cardReadingLikes.cardReadingHash, target.cardReadingHash),
          ),
        )
      return row?.count ?? 0
    },
    async deleteAccountLikes(accountId) {
      await db.delete(cardReadingLikes).where(eq(cardReadingLikes.accountId, accountId))
    },
  }
}
