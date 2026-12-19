import { z } from 'zod'
import { businessDate, getSystemTimeZone, sevenBusinessDates } from '@/lib/business-calendar'
import type { LearningReleaseReader } from '@/modules/content/release/learning-reader'
import type { LearnerIdentityService } from '@/modules/learner-identity'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import type {
  Bookmark,
  FrozenTrainingSession,
  LearningFactsService,
  TrainingSession,
} from '@/modules/learning-facts/contracts'
import { LearningFactsError, requestHash } from '@/modules/learning-facts/domain'
import type { LearningFactsRepository } from '@/modules/learning-facts/repository'

const accountSchema = z.strictObject({ accountId: z.uuid() })
const sessionReadSchema = z.strictObject({ accountId: z.uuid(), sessionId: z.uuid() })
const itemReadScopeSchema = z.strictObject({
  accountId: z.uuid(),
  wordbookId: z.uuid(),
  releaseId: z.uuid(),
  releaseItemId: z.uuid(),
})
const itemScopeSchema = itemReadScopeSchema.extend({
  idempotencyKey: z.string().trim().min(8).max(160),
  purpose: z.enum(['practice', 'review']).optional(),
})
const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    accountId: z.uuid(),
    sessionId: z.uuid(),
    questionId: z.uuid(),
    type: z.literal('answer'),
    answer: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('singleChoice'), selectedOptionId: z.uuid() }),
      z.strictObject({ kind: z.literal('trueFalse'), value: z.boolean() }),
    ]),
    expectedSessionVersion: z.number().int().positive(),
    idempotencyKey: z.string().trim().min(8).max(160),
    clientEventId: z.uuid(),
  }),
  z.strictObject({
    accountId: z.uuid(),
    sessionId: z.uuid(),
    questionId: z.uuid(),
    type: z.enum(['reveal', 'skip']),
    expectedSessionVersion: z.number().int().positive(),
    idempotencyKey: z.string().trim().min(8).max(160),
    clientEventId: z.uuid(),
  }),
])
const removeBookmarkSchema = z.strictObject({
  accountId: z.uuid(),
  wordId: z.uuid(),
  idempotencyKey: z.string().trim().min(8).max(160),
})
const bookScopeSchema = z.strictObject({ accountId: z.uuid(), wordbookId: z.uuid() })
const setCurrentWordbookSchema = bookScopeSchema.extend({
  idempotencyKey: z.string().trim().min(8).max(160),
})
const bookmarkSchema = z.strictObject({
  accountId: z.uuid(),
  wordId: z.uuid(),
  contextWordbookId: z.uuid(),
  idempotencyKey: z.string().trim().min(8).max(160),
})

export type LearningFactsServiceDependencies = {
  repository: LearningFactsRepository
  releaseReader: LearningReleaseReader
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  /** Paid wordbooks admit a new Session only for trial words or entitled accounts (ADR 0104). */
  wordbookAccess?: {
    assertWordLearnable(input: {
      accountId: string
      wordbookId: string
      releaseItemId: string
    }): Promise<void>
  }
  now?: () => Date
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success)
    throw new LearningFactsError('请检查学习请求', 'INVALID_INPUT', {
      fields: result.error.issues.map((issue) => issue.path.join('.')),
    })
  return result.data
}

function publicSession(session: FrozenTrainingSession): TrainingSession {
  const { contentSnapshot: _contentSnapshot, ...result } = session
  return result
}

export function createLearningFactsService(
  dependencies: LearningFactsServiceDependencies,
): LearningFactsService {
  const now = dependencies.now ?? (() => new Date())
  async function requireAccount(accountId: string) {
    try {
      await dependencies.learnerIdentity.requireCapability(accountId, 'ordinaryAccess')
    } catch (error) {
      if (error instanceof LearnerIdentityError && error.code === 'ACCOUNT_CLOSURE_PENDING') {
        throw error
      }
      throw new LearningFactsError('学习者账户当前不可用', 'ACCOUNT_UNAVAILABLE')
    }
  }
  async function decorateBookmark(
    bookmark: Omit<Bookmark, 'contextAvailable' | 'availableContexts'>,
  ): Promise<Bookmark> {
    const availableContexts = await dependencies.releaseReader.listActiveContextsForWord(
      bookmark.wordId,
    )
    return {
      ...bookmark,
      contextAvailable: availableContexts.some(
        (item) => item.wordbookId === bookmark.contextWordbookId,
      ),
      availableContexts,
    }
  }
  async function revokedWordbookTombstone(accountId: string, wordbookId: string) {
    const state = await dependencies.releaseReader.getWordbookState(wordbookId)
    if (
      state?.availability !== 'revoked' ||
      !(await dependencies.repository.hasLearningHistory(accountId, wordbookId))
    )
      return null
    const learnedWords = await dependencies.repository.getLearnedWords(accountId, wordbookId)
    const words = await dependencies.releaseReader.getRevokedWordbookReadOnlyWords(wordbookId)
    const progress = await dependencies.repository.getWordbookProgress(
      accountId,
      wordbookId,
      words.map((word) => word.wordId),
      'revoked',
    )
    const { availability: _availability, ...historicalProgress } = progress
    return {
      wordbookId,
      name: state.name,
      availability: 'revoked' as const,
      progress: historicalProgress,
      words,
      learnedWords,
    }
  }
  return {
    async createOrResumeTrainingSession(rawInput) {
      const input = parse(itemScopeSchema, rawInput)
      await requireAccount(input.accountId)
      const resolved = await dependencies.releaseReader.resolveItem(input)
      if (resolved.status === 'revoked')
        throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
      if (resolved.status === 'unavailable')
        throw new LearningFactsError('当前词条没有可用的发布内容', 'CONTENT_UNAVAILABLE')
      if (resolved.status === 'releaseChanged') {
        if (resolved.currentRevisionId && resolved.currentRevisionId !== resolved.item.revisionId)
          throw new LearningFactsError('题目内容已更新，请重新开始练习', 'CONTENT_UPDATED')
      }
      const item = resolved.item
      if (item.snapshot.questions.length === 0)
        throw new LearningFactsError('当前词条没有可训练题目', 'NO_TRAINING_QUESTIONS')
      // A Session already in progress may finish after its entitlement ends (ADR 0104 §2).
      if (
        dependencies.wordbookAccess &&
        !(await dependencies.repository.findInProgressSession(
          input.accountId,
          item.wordbookId,
          item.wordId,
        ))
      ) {
        await dependencies.wordbookAccess.assertWordLearnable({
          accountId: input.accountId,
          wordbookId: item.wordbookId,
          releaseItemId: item.releaseItemId,
        })
      }
      const state = await dependencies.repository.getCompletionAndReview({
        accountId: input.accountId,
        wordbookId: item.wordbookId,
        wordId: item.wordId,
        revisionId: item.revisionId,
      })
      const purpose =
        input.purpose ?? (state.needsReviewQuestionIds.length > 0 ? 'review' : 'practice')
      if (purpose === 'review' && state.needsReviewQuestionIds.length === 0) {
        throw new LearningFactsError('当前词条没有待复习题目', 'NO_REVIEW_QUESTIONS')
      }
      const questionIds =
        purpose === 'review'
          ? state.needsReviewQuestionIds
          : item.snapshot.questions.map((question) => question.questionId)
      const result = await dependencies.repository.createOrFindInProgressSession({
        ...item,
        accountId: input.accountId,
        purpose,
        questionIds,
        idempotencyKey: input.idempotencyKey,
        requestHash: requestHash(input),
        createdAt: now(),
      })
      if (result.session.revisionId !== item.revisionId)
        throw new LearningFactsError('题目内容已更新，请重新开始练习', 'CONTENT_UPDATED')
      return {
        session: publicSession(result.session),
        frozenSession: result.session,
        created: result.created,
      }
    },
    async getTrainingSession(rawInput) {
      const input = parse(sessionReadSchema, rawInput)
      await requireAccount(input.accountId)
      const session = await dependencies.repository.findSessionById(
        input.accountId,
        input.sessionId,
      )
      if (!session) throw new LearningFactsError('训练会话不存在', 'SESSION_NOT_FOUND')
      if (session.status === 'revoked')
        throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
      if (session.status === 'superseded')
        throw new LearningFactsError('题目内容已更新，请重新开始练习', 'CONTENT_UPDATED')
      const release = await dependencies.releaseReader.resolveItem({
        wordbookId: session.wordbookId,
        releaseId: session.releaseId,
        releaseItemId: session.releaseItemId,
      })
      if (release.status === 'revoked')
        throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
      if (release.status === 'unavailable')
        throw new LearningFactsError('当前词条没有可用的发布内容', 'CONTENT_UNAVAILABLE')
      if (
        release.status === 'releaseChanged' &&
        release.currentRevisionId &&
        release.currentRevisionId !== session.revisionId
      ) {
        throw new LearningFactsError('题目内容已更新，请重新开始练习', 'CONTENT_UPDATED')
      }
      if (session.status !== 'inProgress')
        throw new LearningFactsError('训练会话已经结束', 'SESSION_TERMINAL', {
          status: session.status,
        })
      return session
    },
    async appendTrainingEvent(rawInput) {
      const input = parse(eventSchema, rawInput)
      await requireAccount(input.accountId)
      const event =
        input.type === 'answer'
          ? {
              type: 'answer' as const,
              answer:
                input.answer.kind === 'singleChoice'
                  ? { selectedOptionId: input.answer.selectedOptionId }
                  : { value: input.answer.value },
            }
          : { type: input.type }
      const result = await dependencies.repository.appendEvent({
        ...input,
        event,
        requestHash: requestHash(input),
        occurredAt: now(),
      })
      const release = await dependencies.releaseReader.resolveItem({
        wordbookId: result.session.wordbookId,
        releaseId: result.session.releaseId,
        releaseItemId: result.session.releaseItemId,
      })
      if (release.status === 'revoked')
        throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
      const { frozen, ...output } = result
      return { ...output, frozenSession: { ...frozen, ...output.session } }
    },
    async getLearningState(rawInput) {
      const input = parse(accountSchema, rawInput)
      await requireAccount(input.accountId)
      const [storedCurrent, sessions, historyWordbookIds, lastLearnedAt] = await Promise.all([
        dependencies.repository.getCurrentWordbook(input.accountId),
        dependencies.repository.listInProgressSessions(input.accountId),
        dependencies.repository.listLearningHistoryWordbookIds(input.accountId),
        dependencies.repository.getLastLearnedAt(input.accountId),
      ])
      const wordbookIds = new Set(historyWordbookIds)
      if (storedCurrent) wordbookIds.add(storedCurrent.wordbookId)
      for (const session of sessions) wordbookIds.add(session.wordbookId)

      const wordbookStates = await Promise.all(
        [...wordbookIds].map(async (wordbookId) => {
          const state = await dependencies.releaseReader.getWordbookState(wordbookId)
          if (!state || state.availability === 'unavailable') return null
          if (state.availability === 'revoked') {
            return revokedWordbookTombstone(input.accountId, wordbookId)
          }
          const progress = await dependencies.repository.getWordbookProgress(
            input.accountId,
            wordbookId,
            state.activeWordIds,
            'available',
          )
          const { availability: _availability, ...availableProgress } = progress
          return {
            wordbookId,
            name: state.name,
            availability: 'available' as const,
            progress: availableProgress,
          }
        }),
      )
      const wordbooks = wordbookStates
        .filter((state) => state !== null)
        .sort((left, right) => left.name.localeCompare(right.name))
      const currentState = storedCurrent
        ? wordbooks.find((state) => state.wordbookId === storedCurrent.wordbookId)
        : null
      if (storedCurrent && !currentState) {
        await dependencies.repository.clearCurrentWordbook(input.accountId)
      }
      return {
        currentWordbook: currentState
          ? {
              wordbookId: currentState.wordbookId,
              name: currentState.name,
              availability: currentState.availability,
              hasLearningHistory: historyWordbookIds.includes(currentState.wordbookId),
            }
          : null,
        resumableSessions: sessions.map(publicSession),
        wordbooks,
        lastLearnedAt,
      }
    },
    async getWordLearningState(rawInput) {
      const input = parse(itemReadScopeSchema, rawInput)
      await requireAccount(input.accountId)
      const resolved = await dependencies.releaseReader.resolveItem(input)
      if (resolved.status === 'revoked')
        throw new LearningFactsError('当前发布已吊销', 'RELEASE_REVOKED')
      if (resolved.status === 'unavailable')
        throw new LearningFactsError('当前词条没有可用的发布内容', 'CONTENT_UNAVAILABLE')
      const item = resolved.item
      const [existing, state] = await Promise.all([
        dependencies.repository.findInProgressSession(
          input.accountId,
          input.wordbookId,
          item.wordId,
        ),
        dependencies.repository.getCompletionAndReview({
          accountId: input.accountId,
          wordbookId: input.wordbookId,
          wordId: item.wordId,
          revisionId: item.revisionId,
        }),
      ])
      return {
        wordbookId: item.wordbookId,
        wordId: item.wordId,
        revisionId: item.revisionId,
        inProgressSession: existing ? publicSession(existing) : null,
        completed: state.completed,
        needsReviewCount: state.needsReviewQuestionIds.length,
        nextPurpose:
          existing?.purpose ?? (state.needsReviewQuestionIds.length > 0 ? 'review' : 'practice'),
        contentUpdated:
          state.contentUpdated ||
          (resolved.status === 'releaseChanged' && resolved.currentRevisionId !== item.revisionId),
      }
    },
    async getWordbookProgress(rawInput) {
      const input = parse(bookScopeSchema, rawInput)
      await requireAccount(input.accountId)
      const state = await dependencies.releaseReader.getWordbookState(input.wordbookId)
      if (!state) throw new LearningFactsError('词本不存在', 'WORDBOOK_UNAVAILABLE')
      return dependencies.repository.getWordbookProgress(
        input.accountId,
        input.wordbookId,
        state.activeWordIds,
        state.availability,
      )
    },
    async getWordbookLearningTotals(rawInput) {
      const input = parse(accountSchema, rawInput)
      await requireAccount(input.accountId)
      return dependencies.repository.getWordbookLearningTotals(input.accountId)
    },
    async setBookmark(rawInput) {
      const input = parse(bookmarkSchema, rawInput)
      await requireAccount(input.accountId)
      const contexts = await dependencies.releaseReader.listActiveContextsForWord(input.wordId)
      if (!contexts.some((item) => item.wordbookId === input.contextWordbookId))
        throw new LearningFactsError('单词在该词本中不可用', 'WORD_NOT_AVAILABLE_IN_CONTEXT')
      return decorateBookmark(
        await dependencies.repository.upsertBookmark({
          ...input,
          requestHash: requestHash(input),
          at: now(),
        }),
      )
    },
    async removeBookmark(rawInput) {
      const input = parse(removeBookmarkSchema, rawInput)
      await requireAccount(input.accountId)
      return {
        removed: await dependencies.repository.removeBookmark({
          ...input,
          requestHash: requestHash(input),
          at: now(),
        }),
      }
    },
    async listBookmarks(rawInput) {
      const input = parse(accountSchema, rawInput)
      await requireAccount(input.accountId)
      return Promise.all(
        (await dependencies.repository.listBookmarks(input.accountId)).map(decorateBookmark),
      )
    },
    async setCurrentWordbook(rawInput) {
      const input = parse(setCurrentWordbookSchema, rawInput)
      await requireAccount(input.accountId)
      const state = await dependencies.releaseReader.getWordbookState(input.wordbookId)
      if (state?.availability !== 'available')
        throw new LearningFactsError('词本当前不可用', 'WORDBOOK_UNAVAILABLE')
      const wordbookId = await dependencies.repository.setCurrentWordbook({
        ...input,
        requestHash: requestHash(input),
        at: now(),
      })
      return { wordbookId }
    },
    async getCurrentWordbook(rawInput) {
      const input = parse(accountSchema, rawInput)
      await requireAccount(input.accountId)
      const current = await dependencies.repository.getCurrentWordbook(input.accountId)
      if (!current) return null
      const state = await dependencies.releaseReader.getWordbookState(current.wordbookId)
      if (state?.availability === 'available')
        return {
          ...current,
          availability: 'available' as const,
          hasLearningHistory: await dependencies.repository.hasLearningHistory(
            input.accountId,
            current.wordbookId,
          ),
        }
      const hasLearningHistory = await dependencies.repository.hasLearningHistory(
        input.accountId,
        current.wordbookId,
      )
      if (state?.availability === 'revoked' && hasLearningHistory)
        return { ...current, availability: 'revoked' as const, hasLearningHistory: true }
      await dependencies.repository.clearCurrentWordbook(input.accountId)
      return null
    },
    async getSevenDayNewWordStatistics(rawInput) {
      const input = parse(accountSchema, rawInput)
      await requireAccount(input.accountId)
      const at = now()
      const dates = sevenBusinessDates(at)
      const questionStatistics = await dependencies.repository.getDailyQuestionStatistics(
        input.accountId,
        dates,
        at,
      )
      const values = new Map(dates.map((date) => [date, 0]))
      for (const completion of await dependencies.repository.getFirstCompletionDates(
        input.accountId,
      )) {
        const date = businessDate(completion.completedAt)
        if (values.has(date)) values.set(date, (values.get(date) ?? 0) + 1)
      }
      const days = questionStatistics.map((day) => ({
        ...day,
        newWordCount: values.get(day.date) ?? 0,
      }))
      return {
        timezone: getSystemTimeZone(),
        totalNewWordCount: days.reduce((total, day) => total + day.newWordCount, 0),
        totalHandledQuestionCount: days.reduce((total, day) => total + day.handledQuestionCount, 0),
        goalReachedDayCount: days.filter((day) => day.goalReached === true).length,
        days,
      }
    },
    async getRevokedWordbookTombstone(rawInput) {
      const input = parse(bookScopeSchema, rawInput)
      await requireAccount(input.accountId)
      return revokedWordbookTombstone(input.accountId, input.wordbookId)
    },
  }
}
