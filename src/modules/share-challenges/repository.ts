import { randomBytes } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import { learningSessionQuestions, learningTrainingSessions, shareChallenges } from '@/db/schema'
import { replayPreference, savePreference } from '@/modules/learning-facts/repository'
import {
  ShareChallengeError,
  shareChallengeAccuracyMinimumAnswers,
} from '@/modules/share-challenges/domain'

export type IssuedShareChallenge = {
  token: string
  createdAt: string
  releaseItemId: string
  /** False when the account had already shared this question of the same Release Item. */
  created: boolean
}

export type IssueShareChallengeRecord = {
  accountId: string
  sessionId: string
  questionId: string
  idempotencyKey: string
  requestHash: string
  at: Date
}

/** Where a token points; the counters are never part of it. */
export type ShareChallengeEnvironment = (typeof shareChallenges.$inferSelect)['environment']

export type StoredShareChallenge = {
  id: string
  sharerAccountId: string | null
  wordbookId: string
  releaseId: string
  releaseItemId: string
  questionId: string
}

export type RecordShareChallengeAnswer = {
  challengeId: string
  accountId: string
  correct: boolean
  idempotencyKey: string
  requestHash: string
  at: Date
}

export type RecordedShareChallengeAnswer = {
  correct: boolean
  questionAccuracy: number | null
}

export type ShareChallengeRepository = {
  /** Issues, or returns the account's existing token for, one question of the account's session (ADR 0103). */
  issue(input: IssueShareChallengeRecord): Promise<IssuedShareChallenge>
  findByToken(
    token: string,
    environment: ShareChallengeEnvironment,
  ): Promise<StoredShareChallenge | null>
  recordOpen(challengeId: string, at: Date): Promise<void>
  /** Counts one answer and freezes question accuracy, unless the idempotency key replays. */
  recordAnswer(input: RecordShareChallengeAnswer): Promise<RecordedShareChallengeAnswer>
  /** Clears the sharer link on irreversible closure; tokens and counters stay. */
  anonymizeSharer(accountId: string): Promise<void>
}

/** 16 random bytes in base64url (22 characters), matching `shareChallengeTokenPattern`. */
function createShareChallengeToken(): string {
  return randomBytes(16).toString('base64url')
}

const issueCommand = 'issueShareChallenge'
const answerCommand = 'answerShareChallenge'

export function createDrizzleShareChallengeRepository(): ShareChallengeRepository {
  return {
    async issue(input) {
      return db.transaction(async (tx) => {
        const replay = await replayPreference(tx, { ...input, command: issueCommand })
        if (replay) return replay as IssuedShareChallenge
        const [question] = await tx
          .select({
            environment: learningTrainingSessions.environment,
            wordbookId: learningTrainingSessions.wordbookId,
            releaseId: learningTrainingSessions.releaseId,
            releaseItemId: learningTrainingSessions.releaseItemId,
          })
          .from(learningTrainingSessions)
          .innerJoin(
            learningSessionQuestions,
            and(
              eq(learningSessionQuestions.sessionId, learningTrainingSessions.id),
              eq(learningSessionQuestions.questionId, input.questionId),
            ),
          )
          .where(
            and(
              eq(learningTrainingSessions.id, input.sessionId),
              eq(learningTrainingSessions.accountId, input.accountId),
            ),
          )
          .limit(1)
        if (!question) throw new ShareChallengeError('题目不属于当前会话', 'QUESTION_NOT_FOUND')
        const [inserted] = await tx
          .insert(shareChallenges)
          .values({
            token: createShareChallengeToken(),
            sharerAccountId: input.accountId,
            environment: question.environment,
            wordbookId: question.wordbookId,
            releaseId: question.releaseId,
            releaseItemId: question.releaseItemId,
            questionId: input.questionId,
            createdAt: input.at,
            updatedAt: input.at,
          })
          .onConflictDoNothing({
            target: [
              shareChallenges.sharerAccountId,
              shareChallenges.releaseItemId,
              shareChallenges.questionId,
            ],
            where: sql`${shareChallenges.sharerAccountId} is not null`,
          })
          .returning({ token: shareChallenges.token, createdAt: shareChallenges.createdAt })
        let result: IssuedShareChallenge
        if (inserted) {
          result = {
            ...inserted,
            createdAt: inserted.createdAt.toISOString(),
            releaseItemId: question.releaseItemId,
            created: true,
          }
        } else {
          const [existing] = await tx
            .select({ token: shareChallenges.token, createdAt: shareChallenges.createdAt })
            .from(shareChallenges)
            .where(
              and(
                eq(shareChallenges.sharerAccountId, input.accountId),
                eq(shareChallenges.releaseItemId, question.releaseItemId),
                eq(shareChallenges.questionId, input.questionId),
              ),
            )
            .limit(1)
          if (!existing) throw new Error('Share challenge conflict returned no row')
          result = {
            ...existing,
            createdAt: existing.createdAt.toISOString(),
            releaseItemId: question.releaseItemId,
            created: false,
          }
        }
        await savePreference(tx, { ...input, command: issueCommand, response: result })
        return result
      })
    },
    async findByToken(token, environment) {
      const [row] = await db
        .select({
          id: shareChallenges.id,
          sharerAccountId: shareChallenges.sharerAccountId,
          wordbookId: shareChallenges.wordbookId,
          releaseId: shareChallenges.releaseId,
          releaseItemId: shareChallenges.releaseItemId,
          questionId: shareChallenges.questionId,
        })
        .from(shareChallenges)
        .where(and(eq(shareChallenges.token, token), eq(shareChallenges.environment, environment)))
        .limit(1)
      return row ?? null
    },
    async recordOpen(challengeId, at) {
      await db
        .update(shareChallenges)
        .set({ openCount: sql`${shareChallenges.openCount} + 1`, updatedAt: at })
        .where(eq(shareChallenges.id, challengeId))
    },
    async recordAnswer(input) {
      return db.transaction(async (tx) => {
        const replay = await replayPreference(tx, { ...input, command: answerCommand })
        if (replay) {
          const recorded = replay as Partial<RecordedShareChallengeAnswer> & { correct: boolean }
          // Responses saved before API 12.9.0 have no accuracy; never recalculate a replay.
          return { correct: recorded.correct, questionAccuracy: recorded.questionAccuracy ?? null }
        }
        const [challenge] = await tx
          .update(shareChallenges)
          .set({
            answerCount: sql`${shareChallenges.answerCount} + 1`,
            correctCount: sql`${shareChallenges.correctCount} + ${input.correct ? 1 : 0}`,
            updatedAt: input.at,
          })
          .where(eq(shareChallenges.id, input.challengeId))
          .returning({
            environment: shareChallenges.environment,
            questionId: shareChallenges.questionId,
          })
        if (!challenge) throw new Error('Share challenge answer returned no row')
        const [totals] = await tx
          .select({
            answers: sql`sum(${shareChallenges.answerCount})`.mapWith(Number),
            correct: sql`sum(${shareChallenges.correctCount})`.mapWith(Number),
          })
          .from(shareChallenges)
          .where(
            and(
              eq(shareChallenges.environment, challenge.environment),
              eq(shareChallenges.questionId, challenge.questionId),
            ),
          )
        const result: RecordedShareChallengeAnswer = {
          correct: input.correct,
          questionAccuracy:
            totals && totals.answers >= shareChallengeAccuracyMinimumAnswers
              ? Math.round((totals.correct * 100) / totals.answers)
              : null,
        }
        await savePreference(tx, { ...input, command: answerCommand, response: result })
        return result
      })
    },
    async anonymizeSharer(accountId) {
      await db
        .update(shareChallenges)
        .set({ sharerAccountId: null })
        .where(eq(shareChallenges.sharerAccountId, accountId))
    },
  }
}
