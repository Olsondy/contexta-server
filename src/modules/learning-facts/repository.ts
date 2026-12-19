import { randomUUID } from 'node:crypto'
import { and, asc, countDistinct, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import { learningBadgeWordbookCompletions } from '@/db/schema/badge-completions'
import {
  releaseRevocations,
  wordbookReleaseItems,
  wordbookReleases,
  wordbooks,
  words,
} from '@/db/schema/content'
import { learningDailyGoalHistory } from '@/db/schema/learning-daily-goal-history'
import {
  learningBookmarks,
  learningCurrentWordbooks,
  learningDailyWordCompletions,
  learningEvents,
  learningIdempotencyRecords,
  learningNeedsReview,
  learningSessionQuestions,
  learningTrainingSessions,
  learningWordCompletions,
} from '@/db/schema/learning-facts'
import {
  learningGoalAchievements,
  learningGoalPlanHistory,
  learningGoalPlans,
  learningGoalWordDays,
  learningPracticeClocks,
  learningPracticeIntervals,
} from '@/db/schema/learning-goal-plans'
import {
  learningBuddyOwnership,
  learningBuddyRedemptions,
  learningBuddySelections,
  learningCompanions,
  learningDailyGoals,
  learningDailyQuestionClaims,
  learningPointRedemptions,
  learningRewardBadges,
  learningRewardTransactions,
} from '@/db/schema/learning-rewards'
import { businessDate } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'
import type { AvailableLearningReleaseItem } from '@/modules/content/release/learning-reader'
import type { LearnerActivitySummary } from '@/modules/learner-identity'
import { lockBusinessCalendar } from '@/modules/learning-facts/calendar-state'
import type {
  AppendTrainingEventResult,
  Bookmark,
  FrozenTrainingSession,
  TrainingQuestionState,
  TrainingSessionPurpose,
  TrainingSessionStatus,
  WordbookLearningTotals,
  WordbookProgress,
} from '@/modules/learning-facts/contracts'
import {
  evaluateAnswer,
  LearningFactsError,
  type SubmittedAnswer,
} from '@/modules/learning-facts/domain'
import {
  lockRewardAccount,
  synchronizeBuddyFormUnlocks,
} from '@/modules/learning-rewards/buddy-form-repository'
import {
  type BuddyProgression,
  projectAccountLevel,
  projectSessionLevelUp,
} from '@/modules/learning-rewards/buddy-progression'
import {
  type DailyQuestionStatistics,
  readDailyQuestionStatistics,
} from '@/modules/learning-rewards/daily-statistics'
import {
  readGoalPlan,
  recordGoalAchievement,
} from '@/modules/learning-rewards/goal-plan-repository'
import { readBuddyProgression } from '@/modules/learning-rewards/progression-repository'
import {
  type FixedRewardOutcome,
  readRewardSnapshot,
  readSessionXp,
  settleAcceptedLearningEvent,
} from '@/modules/learning-rewards/repository'
import { xpQuestionType } from '@/modules/learning-rewards/rule-registry'

type StoredSession = typeof learningTrainingSessions.$inferSelect
type StoredQuestion = typeof learningSessionQuestions.$inferSelect
type StoredSessionStatus = StoredSession['status']
type StoredQuestionState = StoredQuestion['state']

const domainStatus: Record<StoredSessionStatus, TrainingSessionStatus> = {
  in_progress: 'inProgress',
  completed: 'completed',
  superseded: 'superseded',
  revoked: 'revoked',
}
const domainQuestionState: Record<StoredQuestionState, TrainingQuestionState> = {
  pending: 'pending',
  answered_correct: 'answeredCorrect',
  answered_incorrect: 'answeredIncorrect',
  revealed: 'revealed',
}

export type CreateFrozenSessionInput = AvailableLearningReleaseItem & {
  accountId: string
  purpose: TrainingSessionPurpose
  questionIds: readonly string[]
  idempotencyKey: string
  requestHash: string
  createdAt: Date
}
export type CreateOrFindFrozenSessionResult = { session: FrozenTrainingSession; created: boolean }

export type AppendEventInput = {
  accountId: string
  sessionId: string
  questionId: string
  expectedSessionVersion: number
  idempotencyKey: string
  requestHash: string
  clientEventId: string
  event: { type: 'answer'; answer: SubmittedAnswer } | { type: 'reveal' | 'skip' }
  occurredAt: Date
}

export interface LearningFactsRepository {
  createOrFindInProgressSession(
    input: CreateFrozenSessionInput,
  ): Promise<CreateOrFindFrozenSessionResult>
  findInProgressSession(
    accountId: string,
    wordbookId: string,
    wordId: string,
  ): Promise<FrozenTrainingSession | null>
  findSessionById(accountId: string, sessionId: string): Promise<FrozenTrainingSession | null>
  listInProgressSessions(accountId: string): Promise<FrozenTrainingSession[]>
  listLearningHistoryWordbookIds(accountId: string): Promise<string[]>
  getLastLearnedAt(accountId: string): Promise<Date | null>
  appendEvent(
    input: AppendEventInput,
  ): Promise<Omit<AppendTrainingEventResult, 'frozenSession'> & { frozen: FrozenTrainingSession }>
  getCompletionAndReview(input: {
    accountId: string
    wordbookId: string
    wordId: string
    revisionId: string
  }): Promise<{ completed: boolean; needsReviewQuestionIds: string[]; contentUpdated: boolean }>
  getWordbookProgress(
    accountId: string,
    wordbookId: string,
    activeWordIds: readonly string[],
    availability: WordbookProgress['availability'],
  ): Promise<WordbookProgress>
  upsertBookmark(input: {
    accountId: string
    wordId: string
    contextWordbookId: string
    at: Date
    idempotencyKey: string
    requestHash: string
  }): Promise<Omit<Bookmark, 'contextAvailable' | 'availableContexts'>>
  removeBookmark(input: {
    accountId: string
    wordId: string
    at: Date
    idempotencyKey: string
    requestHash: string
  }): Promise<boolean>
  listBookmarks(
    accountId: string,
  ): Promise<Array<Omit<Bookmark, 'contextAvailable' | 'availableContexts'>>>
  setCurrentWordbook(input: {
    accountId: string
    wordbookId: string
    at: Date
    idempotencyKey: string
    requestHash: string
  }): Promise<string | null>
  getCurrentWordbook(accountId: string): Promise<{ wordbookId: string; name: string } | null>
  clearCurrentWordbook(accountId: string): Promise<void>
  hasLearningHistory(accountId: string, wordbookId: string): Promise<boolean>
  getWordbookLearningTotals(accountId: string): Promise<Map<string, WordbookLearningTotals>>
  getDailyQuestionStatistics(
    accountId: string,
    dates: readonly string[],
    at: Date,
  ): Promise<DailyQuestionStatistics[]>
  getFirstCompletionDates(accountId: string): Promise<Array<{ wordId: string; completedAt: Date }>>
  getLearnedWords(
    accountId: string,
    wordbookId: string,
  ): Promise<Array<{ wordId: string; lemma: string }>>
  readActivitySummaries(accountIds: readonly string[]): Promise<Map<string, LearnerActivitySummary>>
  rebuildAccountProjections(accountId: string): Promise<void>
  supersedeChangedRevisions(
    input: {
      wordbookId: string
      revisionChanges: readonly { wordId: string; from: string; to: string }[]
      at: Date
    },
    tx: DbTransaction,
  ): Promise<void>
  revokeRelease(
    input: { releaseId: string; wordbookId: string; revokedAt: Date },
    tx: DbTransaction,
  ): Promise<void>
  anonymizeAccount(accountId: string): Promise<void>
}

async function loadQuestions(sessionId: string, handle: DbTransaction | typeof db) {
  return handle
    .select()
    .from(learningSessionQuestions)
    .where(eq(learningSessionQuestions.sessionId, sessionId))
    .orderBy(asc(learningSessionQuestions.position))
}

function mapSession(session: StoredSession, questions: StoredQuestion[]): FrozenTrainingSession {
  if (!session.accountId) throw new TypeError('Anonymous learning session cannot be resumed')
  return {
    id: session.id,
    accountId: session.accountId,
    environment: session.environment,
    wordbookId: session.wordbookId,
    wordId: session.wordId,
    releaseId: session.releaseId,
    releaseItemId: session.releaseItemId,
    revisionId: session.wordRevisionId,
    snapshotSchemaVersion:
      session.snapshotSchemaVersion as FrozenTrainingSession['snapshotSchemaVersion'],
    snapshotHash: session.snapshotHash,
    contentSnapshot: session.contentSnapshot,
    purpose: session.purpose,
    status: domainStatus[session.status],
    version: session.version,
    questionCount: session.questionCount,
    questions: questions.map((question) => ({
      questionId: question.questionId,
      position: question.position,
      state: domainQuestionState[question.state],
      selectedAnswer: question.selectedAnswer,
      correct: question.correct,
      handledAt: question.handledAt,
      deferredAt: question.deferredAt,
    })),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

async function loadMappedSession(session: StoredSession, handle: DbTransaction | typeof db) {
  return mapSession(session, await loadQuestions(session.id, handle))
}

function publicResult(
  frozen: FrozenTrainingSession,
  event: AppendEventInput['event']['type'],
  idempotent: boolean,
  reward: AppendTrainingEventResult['reward'],
) {
  const { contentSnapshot: _contentSnapshot, ...session } = frozen
  return {
    session,
    frozen,
    acceptedEvent: event,
    completed: frozen.status === 'completed',
    idempotent,
    reward,
  }
}

async function decorateReward(
  tx: DbTransaction,
  accountId: string,
  sessionId: string,
  at: Date,
  fixed: FixedRewardOutcome,
  progression: BuddyProgression | undefined,
): Promise<AppendTrainingEventResult['reward']> {
  const [snapshot, sessionXpGranted] = await Promise.all([
    readRewardSnapshot(tx, accountId, at),
    readSessionXp(tx, sessionId),
  ])
  const parameters = progression ?? (await readBuddyProgression(tx))
  await synchronizeBuddyFormUnlocks(tx, accountId, parameters, at)
  return {
    ...fixed,
    goalPlan: await readGoalPlan(tx, accountId, at),
    goalPlanAchievedByEvent: false,
    sessionXpGranted,
    ...snapshot,
    level: projectAccountLevel(parameters, snapshot.xpTotal),
    sessionLevelUp: projectSessionLevelUp(parameters, snapshot.xpTotal, sessionXpGranted),
  }
}

const emptyRewardOutcome: FixedRewardOutcome = {
  eventXpGranted: 0,
  completionPointsGranted: 0,
  badgesGranted: [],
  goalReachedByEvent: false,
}

/** Replays a stored response for an idempotent learner command, or returns null. */
export async function replayPreference(
  tx: DbTransaction,
  input: {
    accountId: string
    command: string
    idempotencyKey: string
    requestHash: string
    at: Date
  },
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`learning-preference:${input.accountId}:${input.command}:${input.idempotencyKey}`}, 0))`,
  )
  const [record] = await tx
    .select()
    .from(learningIdempotencyRecords)
    .where(
      and(
        eq(learningIdempotencyRecords.accountId, input.accountId),
        eq(learningIdempotencyRecords.command, input.command),
        eq(learningIdempotencyRecords.idempotencyKey, input.idempotencyKey),
      ),
    )
    .limit(1)
  if (!record) return null
  if (record.expiresAt.getTime() <= input.at.getTime()) {
    await tx.delete(learningIdempotencyRecords).where(eq(learningIdempotencyRecords.id, record.id))
    return null
  }
  if (record.requestHash !== input.requestHash)
    throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
  return record.response
}

export async function savePreference(
  tx: DbTransaction,
  input: {
    accountId: string
    command: string
    idempotencyKey: string
    requestHash: string
    at: Date
    response: Record<string, unknown>
  },
) {
  await tx.insert(learningIdempotencyRecords).values({
    accountId: input.accountId,
    command: input.command,
    idempotencyKey: input.idempotencyKey,
    requestHash: input.requestHash,
    response: input.response,
    createdAt: input.at,
    expiresAt: new Date(input.at.getTime() + 7 * 24 * 60 * 60_000),
  })
}

/** Caller holds the account reward lock and the current Wordbook Release shared lock. */
async function completesCurrentWordbook(
  tx: DbTransaction,
  accountId: string,
  session: StoredSession,
): Promise<boolean> {
  const [result] = await tx.execute<{ complete: boolean }>(sql`
    select exists (
      select 1 from wordbook_releases r
      join wordbooks w on w.id = r.wordbook_id
      where r.environment = ${session.environment} and r.wordbook_id = ${session.wordbookId}
        and r.status = 'active' and w.archived_at is null
        and not exists (select 1 from release_revocations v where v.release_id = r.id)
        and exists (select 1 from wordbook_release_items i
          where i.release_id = r.id and i.word_id = ${session.wordId})
        and not exists (
          select 1 from wordbook_release_items i
          where i.release_id = r.id and not exists (
            select 1 from learning_word_completions c
            where c.account_id = ${accountId} and c.wordbook_id = r.wordbook_id
              and c.word_id = i.word_id
          )
        )
    ) as complete
  `)
  return result?.complete === true
}

export function createDrizzleLearningFactsRepository(
  input: { buddyProgression?: BuddyProgression } = {},
): LearningFactsRepository {
  const progression = input.buddyProgression
  const decoratedReward = (
    tx: DbTransaction,
    accountId: string,
    sessionId: string,
    at: Date,
    fixed: FixedRewardOutcome,
  ) => decorateReward(tx, accountId, sessionId, at, fixed, progression)
  return {
    async createOrFindInProgressSession(input) {
      return db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtextextended(${`wordbook-release:${input.environment}:${input.wordbookId}`}, 0))`,
        )
        const [releaseState] = await tx
          .select({ status: wordbookReleases.status, revokedId: releaseRevocations.id })
          .from(wordbookReleases)
          .innerJoin(
            wordbookReleaseItems,
            and(
              eq(wordbookReleaseItems.releaseId, wordbookReleases.id),
              eq(wordbookReleaseItems.id, input.releaseItemId),
            ),
          )
          .leftJoin(releaseRevocations, eq(releaseRevocations.releaseId, wordbookReleases.id))
          .where(
            and(
              eq(wordbookReleases.id, input.releaseId),
              eq(wordbookReleases.wordbookId, input.wordbookId),
              eq(wordbookReleases.environment, input.environment),
            ),
          )
          .limit(1)
        if (!releaseState)
          throw new LearningFactsError('当前词条没有可用的发布内容', 'CONTENT_UNAVAILABLE')
        if (releaseState.revokedId)
          throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`learning-create:${input.accountId}:${input.idempotencyKey}`}, 0))`,
        )
        const [replay] = await tx
          .select()
          .from(learningIdempotencyRecords)
          .where(
            and(
              eq(learningIdempotencyRecords.accountId, input.accountId),
              eq(learningIdempotencyRecords.command, 'createOrResumeTrainingSession'),
              eq(learningIdempotencyRecords.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1)
        if (replay && replay.expiresAt.getTime() <= input.createdAt.getTime()) {
          await tx
            .delete(learningIdempotencyRecords)
            .where(eq(learningIdempotencyRecords.id, replay.id))
        } else if (replay) {
          if (replay.requestHash !== input.requestHash)
            throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
          const sessionId = replay.response.sessionId
          if (typeof sessionId !== 'string') throw new TypeError('Invalid idempotency response')
          const [stored] = await tx
            .select()
            .from(learningTrainingSessions)
            .where(eq(learningTrainingSessions.id, sessionId))
            .limit(1)
          if (!stored) throw new TypeError('Idempotent training session is missing')
          return { session: await loadMappedSession(stored, tx), created: false }
        }
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`learning-session:${input.accountId}:${input.wordbookId}:${input.wordId}`}, 0))`,
        )
        const [existing] = await tx
          .select()
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.accountId, input.accountId),
              eq(learningTrainingSessions.wordbookId, input.wordbookId),
              eq(learningTrainingSessions.wordId, input.wordId),
              eq(learningTrainingSessions.status, 'in_progress'),
            ),
          )
          .limit(1)
          .for('update')
        if (existing) {
          await tx.insert(learningIdempotencyRecords).values({
            accountId: input.accountId,
            command: 'createOrResumeTrainingSession',
            idempotencyKey: input.idempotencyKey,
            requestHash: input.requestHash,
            response: { sessionId: existing.id },
            createdAt: input.createdAt,
            expiresAt: new Date(input.createdAt.getTime() + 7 * 24 * 60 * 60_000),
          })
          return { session: await loadMappedSession(existing, tx), created: false }
        }
        if (releaseState.status !== 'active') {
          throw new LearningFactsError('当前发布已变化，请刷新后重试', 'RELEASE_CHANGED')
        }
        const [created] = await tx
          .insert(learningTrainingSessions)
          .values({
            accountId: input.accountId,
            environment: input.environment,
            wordbookId: input.wordbookId,
            wordId: input.wordId,
            releaseId: input.releaseId,
            releaseItemId: input.releaseItemId,
            wordRevisionId: input.revisionId,
            snapshotSchemaVersion: input.snapshotSchemaVersion,
            snapshotHash: input.snapshotHash,
            contentSnapshot: input.snapshot,
            purpose: input.purpose,
            questionCount: input.questionIds.length,
            createdAt: input.createdAt,
            updatedAt: input.createdAt,
          })
          .returning()
        if (!created) throw new TypeError('Failed to create training session')
        const selected = new Set(input.questionIds)
        const questions = input.snapshot.questions
          .filter((question) => selected.has(question.questionId))
          .sort((left, right) => left.position - right.position)
        const questionRows = await tx
          .insert(learningSessionQuestions)
          .values(
            questions.map((question, index) => ({
              sessionId: created.id,
              questionId: question.questionId,
              position: index + 1,
              updatedAt: input.createdAt,
            })),
          )
          .returning()
        await tx.insert(learningIdempotencyRecords).values({
          accountId: input.accountId,
          command: 'createOrResumeTrainingSession',
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          response: { sessionId: created.id },
          createdAt: input.createdAt,
          expiresAt: new Date(input.createdAt.getTime() + 7 * 24 * 60 * 60_000),
        })
        return { session: mapSession(created, questionRows), created: true }
      })
    },

    async findInProgressSession(accountId, wordbookId, wordId) {
      const [session] = await db
        .select()
        .from(learningTrainingSessions)
        .where(
          and(
            eq(learningTrainingSessions.accountId, accountId),
            eq(learningTrainingSessions.wordbookId, wordbookId),
            eq(learningTrainingSessions.wordId, wordId),
            eq(learningTrainingSessions.status, 'in_progress'),
          ),
        )
        .limit(1)
      return session ? loadMappedSession(session, db) : null
    },

    async findSessionById(accountId, sessionId) {
      const [session] = await db
        .select()
        .from(learningTrainingSessions)
        .where(
          and(
            eq(learningTrainingSessions.accountId, accountId),
            eq(learningTrainingSessions.id, sessionId),
          ),
        )
        .limit(1)
      return session ? loadMappedSession(session, db) : null
    },

    async listInProgressSessions(accountId) {
      const sessions = await db
        .select()
        .from(learningTrainingSessions)
        .where(
          and(
            eq(learningTrainingSessions.accountId, accountId),
            eq(learningTrainingSessions.status, 'in_progress'),
          ),
        )
        .orderBy(desc(learningTrainingSessions.updatedAt), desc(learningTrainingSessions.id))
      return Promise.all(sessions.map((session) => loadMappedSession(session, db)))
    },

    async listLearningHistoryWordbookIds(accountId) {
      const [eventRows, completionRows] = await Promise.all([
        db
          .selectDistinct({ wordbookId: learningTrainingSessions.wordbookId })
          .from(learningEvents)
          .innerJoin(
            learningTrainingSessions,
            eq(learningTrainingSessions.id, learningEvents.sessionId),
          )
          .where(
            and(
              eq(learningEvents.accountId, accountId),
              inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
            ),
          ),
        db
          .selectDistinct({ wordbookId: learningWordCompletions.wordbookId })
          .from(learningWordCompletions)
          .where(eq(learningWordCompletions.accountId, accountId)),
      ])
      return [
        ...new Set([
          ...eventRows.map((row) => row.wordbookId),
          ...completionRows.map((row) => row.wordbookId),
        ]),
      ]
    },

    async getLastLearnedAt(accountId) {
      const [row] = await db
        .select({ at: sql<string | null>`max(${learningEvents.occurredAt})` })
        .from(learningEvents)
        .where(
          and(
            eq(learningEvents.accountId, accountId),
            inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
          ),
        )
      return row?.at ? new Date(row.at) : null
    },

    async appendEvent(input) {
      return db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        await lockRewardAccount(tx, input.accountId)
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`learning-event:${input.accountId}:${input.idempotencyKey}`}, 0))`,
        )
        const [replay] = await tx
          .select()
          .from(learningIdempotencyRecords)
          .where(
            and(
              eq(learningIdempotencyRecords.accountId, input.accountId),
              eq(learningIdempotencyRecords.command, 'appendTrainingEvent'),
              eq(learningIdempotencyRecords.idempotencyKey, input.idempotencyKey),
            ),
          )
          .limit(1)
        const [sessionScope] = await tx
          .select({
            environment: learningTrainingSessions.environment,
            wordbookId: learningTrainingSessions.wordbookId,
          })
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.id, input.sessionId),
              eq(learningTrainingSessions.accountId, input.accountId),
            ),
          )
          .limit(1)
        if (!sessionScope) throw new LearningFactsError('训练会话不存在', 'SESSION_NOT_FOUND')
        await tx.execute(
          sql`select pg_advisory_xact_lock_shared(hashtextextended(${`wordbook-release:${sessionScope.environment}:${sessionScope.wordbookId}`}, 0))`,
        )
        const [session] = await tx
          .select()
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.id, input.sessionId),
              eq(learningTrainingSessions.accountId, input.accountId),
            ),
          )
          .limit(1)
          .for('update')
        if (!session) throw new LearningFactsError('训练会话不存在', 'SESSION_NOT_FOUND')
        const [revocation] = await tx
          .select({ id: releaseRevocations.id })
          .from(releaseRevocations)
          .where(eq(releaseRevocations.releaseId, session.releaseId))
          .limit(1)
        if (session.status === 'revoked' || revocation)
          throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
        if (replay && replay.expiresAt.getTime() <= input.occurredAt.getTime()) {
          await tx
            .delete(learningIdempotencyRecords)
            .where(eq(learningIdempotencyRecords.id, replay.id))
        } else if (replay) {
          if (replay.requestHash !== input.requestHash)
            throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
          const frozen = await loadMappedSession(session, tx)
          const fixed =
            replay.response.rewardOutcome && typeof replay.response.rewardOutcome === 'object'
              ? (replay.response.rewardOutcome as FixedRewardOutcome)
              : emptyRewardOutcome
          const reward = await decoratedReward(
            tx,
            input.accountId,
            session.id,
            input.occurredAt,
            fixed,
          )
          return {
            ...publicResult(frozen, input.event.type, true, reward),
            acceptedEvent:
              replay.response.acceptedEvent === 'answer' ||
              replay.response.acceptedEvent === 'reveal' ||
              replay.response.acceptedEvent === 'skip'
                ? replay.response.acceptedEvent
                : input.event.type,
            completed:
              typeof replay.response.completed === 'boolean'
                ? replay.response.completed
                : frozen.status === 'completed',
          }
        }
        const [sameClientEvent] = await tx
          .select()
          .from(learningEvents)
          .where(
            and(
              eq(learningEvents.accountId, input.accountId),
              eq(learningEvents.clientEventId, input.clientEventId),
            ),
          )
          .limit(1)
        if (sameClientEvent) {
          const submitted = input.event.type === 'answer' ? input.event.answer : null
          const samePayload =
            sameClientEvent.sessionId === session.id &&
            sameClientEvent.questionId === input.questionId &&
            sameClientEvent.type === input.event.type &&
            JSON.stringify(sameClientEvent.answer ?? null) === JSON.stringify(submitted)
          if (!samePayload)
            throw new LearningFactsError('客户端事件标识已使用', 'CLIENT_EVENT_ID_CONFLICT')
          const frozen = await loadMappedSession(session, tx)
          const fixed = sameClientEvent.rewardOutcome ?? emptyRewardOutcome
          const reward = await decoratedReward(
            tx,
            input.accountId,
            session.id,
            input.occurredAt,
            fixed,
          )
          return {
            ...publicResult(frozen, input.event.type, true, reward),
            completed: sameClientEvent.rewardOutcome?.completed ?? false,
          }
        }
        if (session.status !== 'in_progress')
          throw new LearningFactsError('训练会话已经结束', 'SESSION_TERMINAL', {
            status: domainStatus[session.status],
          })
        const [question] = await tx
          .select()
          .from(learningSessionQuestions)
          .where(
            and(
              eq(learningSessionQuestions.sessionId, session.id),
              eq(learningSessionQuestions.questionId, input.questionId),
            ),
          )
          .limit(1)
          .for('update')
        if (!question) throw new LearningFactsError('题目不属于当前会话', 'QUESTION_NOT_FOUND')
        if (question.state !== 'pending')
          throw new LearningFactsError('题目已经处理', 'QUESTION_ALREADY_ANSWERED')
        if (input.event.type === 'skip' && question.deferredAt) {
          const frozen = await loadMappedSession(session, tx)
          const reward = await decoratedReward(
            tx,
            input.accountId,
            session.id,
            input.occurredAt,
            emptyRewardOutcome,
          )
          await tx.insert(learningIdempotencyRecords).values({
            accountId: input.accountId,
            command: 'appendTrainingEvent',
            idempotencyKey: input.idempotencyKey,
            requestHash: input.requestHash,
            response: {
              acceptedEvent: 'skip',
              sessionId: session.id,
              session: publicResult(frozen, 'skip', true, reward).session,
              completed: false,
              rewardOutcome: emptyRewardOutcome,
            },
            createdAt: input.occurredAt,
            expiresAt: new Date(input.occurredAt.getTime() + 7 * 24 * 60 * 60_000),
          })
          return publicResult(frozen, 'skip', true, reward)
        }
        if (session.version !== input.expectedSessionVersion) {
          const current = await loadMappedSession(session, tx)
          const { contentSnapshot: _contentSnapshot, ...safeSession } = current
          throw new LearningFactsError('训练进度已在其他设备更新', 'SESSION_VERSION_CONFLICT', {
            session: safeSession,
          })
        }
        const snapshotQuestion = session.contentSnapshot.questions.find(
          (item) => item.questionId === question.questionId,
        )
        if (!snapshotQuestion)
          throw new TypeError('Frozen session question is missing from snapshot')
        let correct: boolean | null = null
        let selectedAnswer: SubmittedAnswer | null = null
        let nextState: StoredQuestionState = 'pending'
        if (input.event.type === 'answer') {
          const submittedAnswer = input.event.answer
          selectedAnswer = submittedAnswer
          if (
            snapshotQuestion.type === 'single_choice' &&
            'selectedOptionId' in submittedAnswer &&
            !snapshotQuestion.options.some(
              (option) => option.optionId === submittedAnswer.selectedOptionId,
            )
          ) {
            throw new LearningFactsError('答案选项不属于当前题目', 'INVALID_INPUT')
          }
          correct = evaluateAnswer(snapshotQuestion, selectedAnswer)
          nextState = correct ? 'answered_correct' : 'answered_incorrect'
        } else if (input.event.type === 'reveal') nextState = 'revealed'
        const acceptedEventId = randomUUID()
        if (input.event.type === 'skip') {
          await tx
            .update(learningSessionQuestions)
            .set({ deferredAt: input.occurredAt, updatedAt: input.occurredAt })
            .where(eq(learningSessionQuestions.id, question.id))
        } else {
          await tx
            .update(learningSessionQuestions)
            .set({
              state: nextState,
              selectedAnswer,
              correct,
              handledAt: input.occurredAt,
              updatedAt: input.occurredAt,
            })
            .where(eq(learningSessionQuestions.id, question.id))
          if (nextState === 'answered_incorrect' || nextState === 'revealed') {
            await tx
              .insert(learningNeedsReview)
              .values({
                accountId: input.accountId,
                wordbookId: session.wordbookId,
                wordId: session.wordId,
                wordRevisionId: session.wordRevisionId,
                questionId: question.questionId,
                createdAt: input.occurredAt,
                updatedAt: input.occurredAt,
              })
              .onConflictDoUpdate({
                target: [
                  learningNeedsReview.accountId,
                  learningNeedsReview.wordbookId,
                  learningNeedsReview.wordId,
                  learningNeedsReview.wordRevisionId,
                  learningNeedsReview.questionId,
                ],
                set: { updatedAt: input.occurredAt },
              })
          } else if (session.purpose === 'review' && nextState === 'answered_correct') {
            await tx
              .delete(learningNeedsReview)
              .where(
                and(
                  eq(learningNeedsReview.accountId, input.accountId),
                  eq(learningNeedsReview.wordbookId, session.wordbookId),
                  eq(learningNeedsReview.wordId, session.wordId),
                  eq(learningNeedsReview.wordRevisionId, session.wordRevisionId),
                  eq(learningNeedsReview.questionId, question.questionId),
                ),
              )
          }
        }
        const [remaining] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(learningSessionQuestions)
          .where(
            and(
              eq(learningSessionQuestions.sessionId, session.id),
              eq(learningSessionQuestions.state, 'pending'),
            ),
          )
        const completed = input.event.type !== 'skip' && remaining?.total === 0
        const nextVersion = session.version + 1
        const [updated] = await tx
          .update(learningTrainingSessions)
          .set({
            version: nextVersion,
            status: completed ? 'completed' : 'in_progress',
            completedAt: completed ? input.occurredAt : null,
            updatedAt: input.occurredAt,
          })
          .where(eq(learningTrainingSessions.id, session.id))
          .returning()
        if (!updated) throw new TypeError('Failed to update training session')
        let newWordCompletionId: string | null = null
        if (completed) {
          await tx
            .insert(learningGoalWordDays)
            .values({
              accountId: input.accountId,
              wordId: session.wordId,
              date: businessDate(input.occurredAt),
              completedAt: input.occurredAt,
            })
            .onConflictDoNothing()
          await tx.insert(learningEvents).values({
            accountId: input.accountId,
            sessionId: session.id,
            type: 'complete',
            occurredAt: input.occurredAt,
            createdAt: input.occurredAt,
          })
          if (session.purpose === 'practice') {
            const insertedCompletion = await tx
              .insert(learningWordCompletions)
              .values({
                accountId: input.accountId,
                wordbookId: session.wordbookId,
                wordId: session.wordId,
                latestWordRevisionId: session.wordRevisionId,
                firstCompletedAt: input.occurredAt,
                latestCompletedAt: input.occurredAt,
              })
              .onConflictDoNothing()
              .returning({ id: learningWordCompletions.id })
            newWordCompletionId = insertedCompletion[0]?.id ?? null
            if (!newWordCompletionId) {
              await tx
                .update(learningWordCompletions)
                .set({
                  latestWordRevisionId: session.wordRevisionId,
                  latestCompletedAt: input.occurredAt,
                })
                .where(
                  and(
                    eq(learningWordCompletions.accountId, input.accountId),
                    eq(learningWordCompletions.wordbookId, session.wordbookId),
                    eq(learningWordCompletions.wordId, session.wordId),
                  ),
                )
            }
            await tx
              .insert(learningDailyWordCompletions)
              .values({
                accountId: input.accountId,
                wordbookId: session.wordbookId,
                wordId: session.wordId,
                activityDate: businessDate(input.occurredAt),
                completedAt: input.occurredAt,
              })
              .onConflictDoNothing()
          }
        }
        const [correctCount] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(learningSessionQuestions)
          .where(
            and(
              eq(learningSessionQuestions.sessionId, session.id),
              eq(learningSessionQuestions.state, 'answered_correct'),
            ),
          )
        const currentWordbookCompleted =
          newWordCompletionId !== null &&
          (await completesCurrentWordbook(tx, input.accountId, session))
        if (currentWordbookCompleted) {
          await tx
            .insert(learningBadgeWordbookCompletions)
            .values({
              accountId: input.accountId,
              wordbookId: session.wordbookId,
              completedAt: input.occurredAt,
            })
            .onConflictDoNothing()
        }
        const fixedReward = await settleAcceptedLearningEvent(tx, {
          accountId: input.accountId,
          sessionId: session.id,
          eventId: acceptedEventId,
          wordbookId: session.wordbookId,
          wordId: session.wordId,
          wordRevisionId: session.wordRevisionId,
          firstWordbookCompleted: currentWordbookCompleted,
          questionId: input.questionId,
          questionType: xpQuestionType(snapshotQuestion.type),
          eventType: input.event.type,
          correct,
          purpose: session.purpose,
          newWordCompletionId,
          activeCorrectCount: correctCount?.total ?? 0,
          questionCount: session.questionCount,
          completed,
          occurredAt: input.occurredAt,
        })
        const goalPlanAchievedByEvent = await recordGoalAchievement(
          tx,
          input.accountId,
          input.occurredAt,
          'practice',
        )
        await tx.insert(learningEvents).values({
          id: acceptedEventId,
          accountId: input.accountId,
          sessionId: session.id,
          questionId: question.questionId,
          type: input.event.type,
          clientEventId: input.clientEventId,
          answer: selectedAnswer,
          correct,
          rewardOutcome: { ...fixedReward, completed },
          occurredAt: input.occurredAt,
          createdAt: input.occurredAt,
        })
        const reward = await decoratedReward(
          tx,
          input.accountId,
          session.id,
          input.occurredAt,
          fixedReward,
        )
        const frozen = await loadMappedSession(updated, tx)
        const result = publicResult(frozen, input.event.type, false, {
          ...reward,
          goalPlanAchievedByEvent,
        })
        await tx.insert(learningIdempotencyRecords).values({
          accountId: input.accountId,
          command: 'appendTrainingEvent',
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          response: {
            acceptedEvent: input.event.type,
            sessionId: session.id,
            version: nextVersion,
            session: result.session,
            completed: result.completed,
            rewardOutcome: fixedReward,
          },
          createdAt: input.occurredAt,
          expiresAt: new Date(input.occurredAt.getTime() + 7 * 24 * 60 * 60_000),
        })
        return result
      })
    },

    async getCompletionAndReview(input) {
      const [[completion], reviews, [superseded]] = await Promise.all([
        db
          .select({ id: learningWordCompletions.id })
          .from(learningWordCompletions)
          .where(
            and(
              eq(learningWordCompletions.accountId, input.accountId),
              eq(learningWordCompletions.wordbookId, input.wordbookId),
              eq(learningWordCompletions.wordId, input.wordId),
            ),
          )
          .limit(1),
        db
          .select({ questionId: learningNeedsReview.questionId })
          .from(learningNeedsReview)
          .where(
            and(
              eq(learningNeedsReview.accountId, input.accountId),
              eq(learningNeedsReview.wordbookId, input.wordbookId),
              eq(learningNeedsReview.wordId, input.wordId),
              eq(learningNeedsReview.wordRevisionId, input.revisionId),
            ),
          )
          .orderBy(asc(learningNeedsReview.createdAt)),
        db
          .select({ id: learningTrainingSessions.id })
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.accountId, input.accountId),
              eq(learningTrainingSessions.wordbookId, input.wordbookId),
              eq(learningTrainingSessions.wordId, input.wordId),
              eq(learningTrainingSessions.status, 'superseded'),
              ne(learningTrainingSessions.wordRevisionId, input.revisionId),
            ),
          )
          .limit(1),
      ])
      return {
        completed: Boolean(completion),
        needsReviewQuestionIds: reviews.map((item) => item.questionId),
        contentUpdated: Boolean(superseded),
      }
    },

    async getWordbookProgress(accountId, wordbookId, activeWordIds, availability) {
      const activeMemberFilter =
        activeWordIds.length > 0
          ? inArray(learningWordCompletions.wordId, [...activeWordIds])
          : sql`false`
      const [[completed], [inProgress], [review], [last]] = await Promise.all([
        db
          .select({ total: countDistinct(learningWordCompletions.wordId) })
          .from(learningWordCompletions)
          .where(
            and(
              eq(learningWordCompletions.accountId, accountId),
              eq(learningWordCompletions.wordbookId, wordbookId),
              activeMemberFilter,
            ),
          ),
        db
          .select({ total: countDistinct(learningTrainingSessions.wordId) })
          .from(learningTrainingSessions)
          .where(
            and(
              eq(learningTrainingSessions.accountId, accountId),
              eq(learningTrainingSessions.wordbookId, wordbookId),
              eq(learningTrainingSessions.status, 'in_progress'),
              activeWordIds.length > 0
                ? inArray(learningTrainingSessions.wordId, [...activeWordIds])
                : sql`false`,
            ),
          ),
        db
          .select({ total: sql<number>`count(*)::int` })
          .from(learningNeedsReview)
          .where(
            and(
              eq(learningNeedsReview.accountId, accountId),
              eq(learningNeedsReview.wordbookId, wordbookId),
              activeWordIds.length > 0
                ? inArray(learningNeedsReview.wordId, [...activeWordIds])
                : sql`false`,
            ),
          ),
        db
          .select({ at: sql<string | null>`max(${learningEvents.occurredAt})` })
          .from(learningEvents)
          .innerJoin(
            learningTrainingSessions,
            eq(learningTrainingSessions.id, learningEvents.sessionId),
          )
          .where(
            and(
              eq(learningEvents.accountId, accountId),
              eq(learningTrainingSessions.wordbookId, wordbookId),
              inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
            ),
          ),
      ])
      return {
        wordbookId,
        availability,
        totalWordCount: activeWordIds.length,
        completedWordCount: completed?.total ?? 0,
        inProgressWordCount: inProgress?.total ?? 0,
        needsReviewCount: review?.total ?? 0,
        lastLearnedAt: last?.at ? new Date(last.at) : null,
      }
    },

    async upsertBookmark(input) {
      return db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        const replay = await replayPreference(tx, { ...input, command: 'setBookmark' })
        if (replay) {
          const [stored] = await tx
            .select({
              wordId: learningBookmarks.wordId,
              lemma: words.lemma,
              contextWordbookId: learningBookmarks.contextWordbookId,
              createdAt: learningBookmarks.createdAt,
              updatedAt: learningBookmarks.updatedAt,
            })
            .from(learningBookmarks)
            .innerJoin(words, eq(words.id, learningBookmarks.wordId))
            .where(
              and(
                eq(learningBookmarks.accountId, input.accountId),
                eq(learningBookmarks.wordId, input.wordId),
              ),
            )
            .limit(1)
          if (!stored) throw new TypeError('Idempotent bookmark is missing')
          return stored
        }
        const [row] = await tx
          .insert(learningBookmarks)
          .values({
            accountId: input.accountId,
            wordId: input.wordId,
            contextWordbookId: input.contextWordbookId,
            createdAt: input.at,
            updatedAt: input.at,
          })
          .onConflictDoUpdate({
            target: [learningBookmarks.accountId, learningBookmarks.wordId],
            set: { contextWordbookId: input.contextWordbookId, updatedAt: input.at },
          })
          .returning()
        if (!row) throw new TypeError('Failed to store bookmark')
        const [word] = await tx
          .select({ lemma: words.lemma })
          .from(words)
          .where(eq(words.id, row.wordId))
          .limit(1)
        await savePreference(tx, {
          ...input,
          command: 'setBookmark',
          response: { bookmarkId: row.id },
        })
        return {
          wordId: row.wordId,
          lemma: word?.lemma ?? '',
          contextWordbookId: row.contextWordbookId,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        }
      })
    },
    async removeBookmark(input) {
      return db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        const replay = await replayPreference(tx, { ...input, command: 'removeBookmark' })
        if (replay) {
          const [current] = await tx
            .select({ id: learningBookmarks.id })
            .from(learningBookmarks)
            .where(
              and(
                eq(learningBookmarks.accountId, input.accountId),
                eq(learningBookmarks.wordId, input.wordId),
              ),
            )
            .limit(1)
          return !current
        }
        const removed =
          (
            await tx
              .delete(learningBookmarks)
              .where(
                and(
                  eq(learningBookmarks.accountId, input.accountId),
                  eq(learningBookmarks.wordId, input.wordId),
                ),
              )
              .returning({ id: learningBookmarks.id })
          ).length > 0
        await savePreference(tx, {
          ...input,
          command: 'removeBookmark',
          response: { removed },
        })
        return removed
      })
    },
    async listBookmarks(accountId) {
      return db
        .select({
          wordId: learningBookmarks.wordId,
          lemma: words.lemma,
          contextWordbookId: learningBookmarks.contextWordbookId,
          createdAt: learningBookmarks.createdAt,
          updatedAt: learningBookmarks.updatedAt,
        })
        .from(learningBookmarks)
        .innerJoin(words, eq(words.id, learningBookmarks.wordId))
        .where(eq(learningBookmarks.accountId, accountId))
        .orderBy(desc(learningBookmarks.updatedAt))
    },
    async setCurrentWordbook(input) {
      return db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        const replay = await replayPreference(tx, { ...input, command: 'setCurrentWordbook' })
        if (replay) {
          const [current] = await tx
            .select({ wordbookId: learningCurrentWordbooks.wordbookId })
            .from(learningCurrentWordbooks)
            .where(eq(learningCurrentWordbooks.accountId, input.accountId))
            .limit(1)
          return current?.wordbookId ?? null
        }
        await tx
          .insert(learningCurrentWordbooks)
          .values({
            accountId: input.accountId,
            wordbookId: input.wordbookId,
            updatedAt: input.at,
          })
          .onConflictDoUpdate({
            target: learningCurrentWordbooks.accountId,
            set: { wordbookId: input.wordbookId, updatedAt: input.at },
          })
        await savePreference(tx, {
          ...input,
          command: 'setCurrentWordbook',
          response: { wordbookId: input.wordbookId },
        })
        return input.wordbookId
      })
    },
    async getCurrentWordbook(accountId) {
      const [row] = await db
        .select({ wordbookId: learningCurrentWordbooks.wordbookId, name: wordbooks.name })
        .from(learningCurrentWordbooks)
        .innerJoin(wordbooks, eq(wordbooks.id, learningCurrentWordbooks.wordbookId))
        .where(eq(learningCurrentWordbooks.accountId, accountId))
        .limit(1)
      return row ?? null
    },
    async clearCurrentWordbook(accountId) {
      await db
        .delete(learningCurrentWordbooks)
        .where(eq(learningCurrentWordbooks.accountId, accountId))
    },
    async hasLearningHistory(accountId, wordbookId) {
      const [row] = await db
        .select({ id: learningEvents.id })
        .from(learningEvents)
        .innerJoin(
          learningTrainingSessions,
          eq(learningTrainingSessions.id, learningEvents.sessionId),
        )
        .where(
          and(
            eq(learningEvents.accountId, accountId),
            eq(learningTrainingSessions.wordbookId, wordbookId),
            inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
          ),
        )
        .limit(1)
      if (row) return true
      const [completion] = await db
        .select({ id: learningWordCompletions.id })
        .from(learningWordCompletions)
        .where(
          and(
            eq(learningWordCompletions.accountId, accountId),
            eq(learningWordCompletions.wordbookId, wordbookId),
          ),
        )
        .limit(1)
      return Boolean(completion)
    },
    async getWordbookLearningTotals(accountId) {
      const [firstRows, handledRows] = await Promise.all([
        db
          .select({
            wordbookId: learningTrainingSessions.wordbookId,
            at: sql<string>`min(${learningEvents.occurredAt})`,
          })
          .from(learningEvents)
          .innerJoin(
            learningTrainingSessions,
            eq(learningTrainingSessions.id, learningEvents.sessionId),
          )
          .where(
            and(
              eq(learningEvents.accountId, accountId),
              inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
            ),
          )
          .groupBy(learningTrainingSessions.wordbookId),
        // A claimed question counts for the Wordbook of the event that first handled it that day.
        db
          .select({
            wordbookId: learningTrainingSessions.wordbookId,
            total: sql<number>`count(*)::int`,
          })
          .from(learningDailyQuestionClaims)
          .innerJoin(
            learningEvents,
            eq(learningEvents.id, learningDailyQuestionClaims.firstEventId),
          )
          .innerJoin(
            learningTrainingSessions,
            eq(learningTrainingSessions.id, learningEvents.sessionId),
          )
          .where(eq(learningDailyQuestionClaims.accountId, accountId))
          .groupBy(learningTrainingSessions.wordbookId),
      ])
      const totals = new Map<string, WordbookLearningTotals>(
        firstRows.map((row) => [
          row.wordbookId,
          { firstLearnedAt: new Date(row.at), totalHandledQuestionCount: 0 },
        ]),
      )
      for (const row of handledRows) {
        const item = totals.get(row.wordbookId)
        if (item) item.totalHandledQuestionCount = row.total
      }
      return totals
    },
    async getDailyQuestionStatistics(accountId, dates, at) {
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, accountId)
        return readDailyQuestionStatistics(tx, accountId, dates, at)
      })
    },
    async getFirstCompletionDates(accountId) {
      const rows = await db
        .select({
          wordId: learningWordCompletions.wordId,
          completedAt: sql<string>`min(${learningWordCompletions.firstCompletedAt})`,
        })
        .from(learningWordCompletions)
        .where(eq(learningWordCompletions.accountId, accountId))
        .groupBy(learningWordCompletions.wordId)
      return rows.map((row) => ({ wordId: row.wordId, completedAt: new Date(row.completedAt) }))
    },
    async getLearnedWords(accountId, wordbookId) {
      return db
        .selectDistinct({ wordId: words.id, lemma: words.lemma })
        .from(learningEvents)
        .innerJoin(
          learningTrainingSessions,
          eq(learningTrainingSessions.id, learningEvents.sessionId),
        )
        .innerJoin(words, eq(words.id, learningTrainingSessions.wordId))
        .where(
          and(
            eq(learningEvents.accountId, accountId),
            eq(learningTrainingSessions.wordbookId, wordbookId),
            inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
          ),
        )
        .orderBy(asc(words.lemma))
    },
    async readActivitySummaries(accountIds) {
      const result = new Map<string, LearnerActivitySummary>()
      if (accountIds.length === 0) return result
      const [currentRows, completionRows, bookmarkRows, learnedRows] = await Promise.all([
        db
          .select({
            accountId: learningCurrentWordbooks.accountId,
            wordbookId: wordbooks.id,
            wordbookName: wordbooks.name,
          })
          .from(learningCurrentWordbooks)
          .innerJoin(wordbooks, eq(wordbooks.id, learningCurrentWordbooks.wordbookId))
          .where(inArray(learningCurrentWordbooks.accountId, [...accountIds])),
        db
          .select({
            accountId: learningWordCompletions.accountId,
            total: countDistinct(learningWordCompletions.wordId),
          })
          .from(learningWordCompletions)
          .where(inArray(learningWordCompletions.accountId, [...accountIds]))
          .groupBy(learningWordCompletions.accountId),
        db
          .select({ accountId: learningBookmarks.accountId, total: sql<number>`count(*)::int` })
          .from(learningBookmarks)
          .where(inArray(learningBookmarks.accountId, [...accountIds]))
          .groupBy(learningBookmarks.accountId),
        db
          .select({
            accountId: learningEvents.accountId,
            at: sql<string | null>`max(${learningEvents.occurredAt})`,
          })
          .from(learningEvents)
          .where(
            and(
              inArray(learningEvents.accountId, [...accountIds]),
              isNotNull(learningEvents.accountId),
              inArray(learningEvents.type, ['answer', 'reveal', 'skip']),
            ),
          )
          .groupBy(learningEvents.accountId),
      ])
      for (const accountId of accountIds)
        result.set(accountId, {
          accountId,
          currentWordbook: null,
          completedWordCount: 0,
          favoriteCount: 0,
          lastLearnedAt: null,
        })
      for (const row of currentRows) {
        const item = result.get(row.accountId)
        if (item) item.currentWordbook = { id: row.wordbookId, name: row.wordbookName }
      }
      for (const row of completionRows) {
        const item = result.get(row.accountId)
        if (item) item.completedWordCount = row.total
      }
      for (const row of bookmarkRows) {
        const item = result.get(row.accountId)
        if (item) item.favoriteCount = row.total
      }
      for (const row of learnedRows) {
        if (!row.accountId) continue
        const item = result.get(row.accountId)
        if (item) item.lastLearnedAt = row.at ? new Date(row.at) : null
      }
      return result
    },
    async rebuildAccountProjections(accountId) {
      await db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`learning-rebuild:${accountId}`}, 0))`,
        )
        await tx.delete(learningNeedsReview).where(eq(learningNeedsReview.accountId, accountId))
        await tx
          .delete(learningDailyWordCompletions)
          .where(eq(learningDailyWordCompletions.accountId, accountId))
        await tx
          .delete(learningWordCompletions)
          .where(eq(learningWordCompletions.accountId, accountId))
        const events = await tx
          .select({
            type: learningEvents.type,
            questionId: learningEvents.questionId,
            correct: learningEvents.correct,
            occurredAt: learningEvents.occurredAt,
            purpose: learningTrainingSessions.purpose,
            wordbookId: learningTrainingSessions.wordbookId,
            wordId: learningTrainingSessions.wordId,
            revisionId: learningTrainingSessions.wordRevisionId,
          })
          .from(learningEvents)
          .innerJoin(
            learningTrainingSessions,
            eq(learningTrainingSessions.id, learningEvents.sessionId),
          )
          .where(eq(learningEvents.accountId, accountId))
          .orderBy(asc(learningEvents.occurredAt), asc(learningEvents.id))
        for (const event of events) {
          if (
            event.questionId &&
            (event.type === 'reveal' || (event.type === 'answer' && event.correct === false))
          ) {
            await tx
              .insert(learningNeedsReview)
              .values({
                accountId,
                wordbookId: event.wordbookId,
                wordId: event.wordId,
                wordRevisionId: event.revisionId,
                questionId: event.questionId,
                createdAt: event.occurredAt,
                updatedAt: event.occurredAt,
              })
              .onConflictDoUpdate({
                target: [
                  learningNeedsReview.accountId,
                  learningNeedsReview.wordbookId,
                  learningNeedsReview.wordId,
                  learningNeedsReview.wordRevisionId,
                  learningNeedsReview.questionId,
                ],
                set: { updatedAt: event.occurredAt },
              })
          } else if (
            event.questionId &&
            event.type === 'answer' &&
            event.correct &&
            event.purpose === 'review'
          ) {
            await tx
              .delete(learningNeedsReview)
              .where(
                and(
                  eq(learningNeedsReview.accountId, accountId),
                  eq(learningNeedsReview.wordbookId, event.wordbookId),
                  eq(learningNeedsReview.wordId, event.wordId),
                  eq(learningNeedsReview.wordRevisionId, event.revisionId),
                  eq(learningNeedsReview.questionId, event.questionId),
                ),
              )
          }
          if (event.type === 'complete' && event.purpose === 'practice') {
            await tx
              .insert(learningWordCompletions)
              .values({
                accountId,
                wordbookId: event.wordbookId,
                wordId: event.wordId,
                latestWordRevisionId: event.revisionId,
                firstCompletedAt: event.occurredAt,
                latestCompletedAt: event.occurredAt,
              })
              .onConflictDoUpdate({
                target: [
                  learningWordCompletions.accountId,
                  learningWordCompletions.wordbookId,
                  learningWordCompletions.wordId,
                ],
                set: {
                  latestWordRevisionId: event.revisionId,
                  latestCompletedAt: event.occurredAt,
                },
              })
            await tx
              .insert(learningDailyWordCompletions)
              .values({
                accountId,
                wordbookId: event.wordbookId,
                wordId: event.wordId,
                activityDate: businessDate(event.occurredAt),
                completedAt: event.occurredAt,
              })
              .onConflictDoNothing()
          }
        }
      })
    },
    async supersedeChangedRevisions(input, tx) {
      for (const change of input.revisionChanges) {
        await tx
          .update(learningTrainingSessions)
          .set({ status: 'superseded', supersededAt: input.at, updatedAt: input.at })
          .where(
            and(
              eq(learningTrainingSessions.wordbookId, input.wordbookId),
              eq(learningTrainingSessions.wordId, change.wordId),
              eq(learningTrainingSessions.wordRevisionId, change.from),
              eq(learningTrainingSessions.status, 'in_progress'),
            ),
          )
        await tx
          .delete(learningNeedsReview)
          .where(
            and(
              eq(learningNeedsReview.wordbookId, input.wordbookId),
              eq(learningNeedsReview.wordId, change.wordId),
              eq(learningNeedsReview.wordRevisionId, change.from),
            ),
          )
      }
    },
    async revokeRelease(input, tx) {
      await tx
        .update(learningTrainingSessions)
        .set({ status: 'revoked', revokedAt: input.revokedAt, updatedAt: input.revokedAt })
        .where(
          and(
            eq(learningTrainingSessions.releaseId, input.releaseId),
            eq(learningTrainingSessions.status, 'in_progress'),
          ),
        )
      await tx
        .delete(learningNeedsReview)
        .where(eq(learningNeedsReview.wordbookId, input.wordbookId))
    },
    async anonymizeAccount(accountId) {
      await db.transaction(async (tx) => {
        await lockBusinessCalendar(tx)
        await lockRewardAccount(tx, accountId)
        for (const table of [
          learningGoalAchievements,
          learningGoalWordDays,
          learningPracticeIntervals,
          learningPracticeClocks,
          learningGoalPlanHistory,
          learningGoalPlans,
        ])
          await tx.delete(table).where(eq(table.accountId, accountId))
        const anonymousSubjectId = randomUUID()
        await tx
          .delete(learningIdempotencyRecords)
          .where(eq(learningIdempotencyRecords.accountId, accountId))
        await tx
          .delete(learningCurrentWordbooks)
          .where(eq(learningCurrentWordbooks.accountId, accountId))
        await tx.delete(learningBookmarks).where(eq(learningBookmarks.accountId, accountId))
        await tx.delete(learningNeedsReview).where(eq(learningNeedsReview.accountId, accountId))
        await tx
          .delete(learningDailyWordCompletions)
          .where(eq(learningDailyWordCompletions.accountId, accountId))
        await tx
          .delete(learningWordCompletions)
          .where(eq(learningWordCompletions.accountId, accountId))
        await tx
          .delete(learningDailyQuestionClaims)
          .where(eq(learningDailyQuestionClaims.accountId, accountId))
        await tx
          .delete(learningDailyGoalHistory)
          .where(eq(learningDailyGoalHistory.accountId, accountId))
        await tx.delete(learningDailyGoals).where(eq(learningDailyGoals.accountId, accountId))
        await tx.delete(learningRewardBadges).where(eq(learningRewardBadges.accountId, accountId))
        await tx
          .delete(learningBadgeWordbookCompletions)
          .where(eq(learningBadgeWordbookCompletions.accountId, accountId))
        await tx
          .delete(learningBuddySelections)
          .where(eq(learningBuddySelections.accountId, accountId))
        await tx
          .delete(learningBuddyOwnership)
          .where(eq(learningBuddyOwnership.accountId, accountId))
        await tx.delete(learningCompanions).where(eq(learningCompanions.accountId, accountId))
        await tx
          .update(learningBuddyRedemptions)
          .set({ accountId: null, anonymousSubjectId })
          .where(eq(learningBuddyRedemptions.accountId, accountId))
        await tx
          .update(learningPointRedemptions)
          .set({ accountId: null, anonymousSubjectId })
          .where(eq(learningPointRedemptions.accountId, accountId))
        await tx
          .update(learningRewardTransactions)
          .set({ accountId: null, anonymousSubjectId })
          .where(eq(learningRewardTransactions.accountId, accountId))
        await tx
          .update(learningEvents)
          .set({ accountId: null, anonymousSubjectId })
          .where(eq(learningEvents.accountId, accountId))
        await tx
          .update(learningTrainingSessions)
          .set({ accountId: null, anonymousSubjectId })
          .where(eq(learningTrainingSessions.accountId, accountId))
      })
    },
  }
}
