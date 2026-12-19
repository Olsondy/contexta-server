import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sevenBusinessDates } from '@/lib/business-calendar'
import type {
  AvailableLearningReleaseItem,
  LearningReleaseReader,
} from '@/modules/content/release/learning-reader'
import type { LearnerIdentityService } from '@/modules/learner-identity'
import type { FrozenTrainingSession } from '@/modules/learning-facts/contracts'
import type { LearningFactsError } from '@/modules/learning-facts/domain'
import type {
  CreateFrozenSessionInput,
  CreateOrFindFrozenSessionResult,
  LearningFactsRepository,
} from '@/modules/learning-facts/repository'
import { createLearningFactsService } from '@/modules/learning-facts/service'

const accountId = randomUUID()
const wordbookId = randomUUID()

function releaseItem(
  input: {
    wordId?: string
    revisionId?: string
    releaseId?: string
    prompt?: string
    questionCount?: number
  } = {},
): AvailableLearningReleaseItem {
  const wordId = input.wordId ?? randomUUID()
  const revisionId = input.revisionId ?? randomUUID()
  const questions = Array.from({ length: input.questionCount ?? 2 }, (_, index) => ({
    questionId: randomUUID(),
    position: index + 1,
    focus: 'vocabulary_in_context' as const,
    context: {
      text: { en: `Context ${index + 1}`, zh: `语境 ${index + 1}` },
      targetText: 'word',
    },
    prompt: { en: input.prompt ?? `Prompt ${index + 1}`, zh: `问题 ${index + 1}` },
    explanationZh: `解析 ${index + 1}`,
    evidence: { quote: 'word', explanationZh: '证据' },
    senseId: null,
    type: 'true_false' as const,
    answer: index % 2 === 0,
  }))
  return {
    environment: 'test',
    wordbookId,
    wordId,
    releaseId: input.releaseId ?? randomUUID(),
    releaseItemId: randomUUID(),
    revisionId,
    snapshotSchemaVersion: 'release-content-snapshot.v1',
    snapshotHash: 'a'.repeat(64),
    snapshot: {
      schemaVersion: 'release-content-snapshot.v1',
      word: { wordId, lemma: 'context' },
      revision: { revisionId, contentHash: 'b'.repeat(64) },
      learningPriority: 'high',
      card: {
        pronunciation: { general: '/test/', british: null, american: null },
        senses: [],
        reading: {
          title: { en: 'Reading', zh: '阅读' },
          paragraphs: [{ position: 1, textEn: 'Text', translationZh: '文本' }],
          targetOccurrences: [{ paragraph: 1, text: 'Text' }],
        },
      },
      questions,
    },
  }
}

class FakeLearningFactsRepository {
  readonly sessions = new Map<string, FrozenTrainingSession>()
  firstCompletionDates: Array<{ wordId: string; completedAt: Date }> = []

  async createOrFindInProgressSession(
    input: CreateFrozenSessionInput,
  ): Promise<CreateOrFindFrozenSessionResult> {
    const key = `${input.accountId}:${input.wordbookId}:${input.wordId}`
    const existing = this.sessions.get(key)
    if (existing) return { session: structuredClone(existing), created: false }
    const session: FrozenTrainingSession = {
      id: randomUUID(),
      accountId: input.accountId,
      environment: input.environment,
      wordbookId: input.wordbookId,
      wordId: input.wordId,
      releaseId: input.releaseId,
      releaseItemId: input.releaseItemId,
      revisionId: input.revisionId,
      snapshotSchemaVersion: input.snapshotSchemaVersion,
      snapshotHash: input.snapshotHash,
      contentSnapshot: structuredClone(input.snapshot),
      purpose: input.purpose,
      status: 'inProgress',
      version: 1,
      questionCount: input.snapshot.questions.length,
      questions: input.snapshot.questions.map((question, index) => ({
        questionId: question.questionId,
        position: index + 1,
        state: 'pending',
        selectedAnswer: null,
        correct: null,
        handledAt: null,
        deferredAt: null,
      })),
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    }
    this.sessions.set(key, session)
    return { session: structuredClone(session), created: true }
  }

  async findInProgressSession(
    requestedAccountId: string,
    requestedWordbookId: string,
    wordId: string,
  ) {
    return structuredClone(
      this.sessions.get(`${requestedAccountId}:${requestedWordbookId}:${wordId}`) ?? null,
    )
  }

  async findSessionById(requestedAccountId: string, sessionId: string) {
    return structuredClone(
      [...this.sessions.values()].find(
        (session) => session.accountId === requestedAccountId && session.id === sessionId,
      ) ?? null,
    )
  }

  async listInProgressSessions(requestedAccountId: string) {
    return structuredClone(
      [...this.sessions.values()].filter(
        (session) => session.accountId === requestedAccountId && session.status === 'inProgress',
      ),
    )
  }

  async listLearningHistoryWordbookIds() {
    return []
  }

  async getLastLearnedAt() {
    return null
  }

  async getDailyQuestionStatistics(_accountId: string, dates: readonly string[]) {
    return dates.map((date, index) => ({
      date,
      handledQuestionCount: index,
      goalReached: index === 6 ? true : index === 5 ? false : null,
    }))
  }

  async getFirstCompletionDates() {
    return this.firstCompletionDates
  }

  async getCompletionAndReview() {
    return { completed: false, needsReviewQuestionIds: [], contentUpdated: false }
  }
}

function serviceHarness(initialReleaseItem: AvailableLearningReleaseItem | null) {
  const repository = new FakeLearningFactsRepository()
  let currentReleaseItem = initialReleaseItem
  const releaseReader: LearningReleaseReader = {
    async resolveItem() {
      return currentReleaseItem
        ? { status: 'available' as const, item: structuredClone(currentReleaseItem) }
        : { status: 'unavailable' as const }
    },
    async listActiveContextsForWord() {
      return []
    },
    async getWordbookState() {
      return null
    },
    async getRevokedWordbookReadOnlyWords() {
      return []
    },
  }
  const learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'> = {
    async requireCapability(requestedAccountId, capability) {
      expect(requestedAccountId).toBe(accountId)
      expect(capability).toBe('ordinaryAccess')
      return {
        id: requestedAccountId,
        status: 'active',
        securityVersion: 1,
        nickname: '学习者·TEST',
        avatarPresetId: 'anonymous-avatar-01',
        customAvatarId: null,
        lastAuthenticatedAt: null,
        suspendedAt: null,
        closurePendingAt: null,
        closedAt: null,
        createdAt: new Date('2026-09-12T00:00:00.000Z'),
        updatedAt: new Date('2026-09-12T00:00:00.000Z'),
      }
    },
  }
  const service = createLearningFactsService({
    repository: repository as unknown as LearningFactsRepository,
    releaseReader,
    learnerIdentity,
    now: () => new Date('2026-09-12T08:00:00.000Z'),
  })
  return {
    repository,
    service,
    setReleaseItem(value: AvailableLearningReleaseItem | null) {
      currentReleaseItem = value
    },
  }
}

describe('learning facts frozen training sessions', () => {
  it('uses the Asia/Shanghai calendar boundary for seven-day buckets', () => {
    expect(sevenBusinessDates(new Date('2026-09-12T15:59:59.000Z'))).toEqual([
      '2026-09-06',
      '2026-09-07',
      '2026-09-08',
      '2026-09-09',
      '2026-09-10',
      '2026-09-11',
      '2026-09-12',
    ])
    expect(sevenBusinessDates(new Date('2026-09-12T16:00:00.000Z')).at(-1)).toBe('2026-09-13')
  })

  it('returns account-wide first-completion buckets whose sum equals the total', async () => {
    const harness = serviceHarness(releaseItem())
    harness.repository.firstCompletionDates = [
      { wordId: randomUUID(), completedAt: new Date('2026-09-11T16:00:00.000Z') },
      { wordId: randomUUID(), completedAt: new Date('2026-09-12T08:00:00.000Z') },
      { wordId: randomUUID(), completedAt: new Date('2026-08-01T08:00:00.000Z') },
    ]

    const result = await harness.service.getSevenDayNewWordStatistics({ accountId })

    expect(result).toMatchObject({
      timezone: 'Asia/Shanghai',
      totalNewWordCount: 2,
      totalHandledQuestionCount: 21,
      goalReachedDayCount: 1,
    })
    expect(result.days.reduce((sum, day) => sum + day.handledQuestionCount, 0)).toBe(21)
    expect(result.days.map((day) => day.goalReached)).toEqual([
      null,
      null,
      null,
      null,
      null,
      false,
      true,
    ])
    expect(result.days).toHaveLength(7)
    expect(result.days.reduce((sum, day) => sum + day.newWordCount, 0)).toBe(2)
  })
  it('creates once, resumes the same word scope, and keeps the original frozen questions', async () => {
    const firstItem = releaseItem({ prompt: 'Original prompt' })
    const harness = serviceHarness(firstItem)
    const input = {
      accountId,
      wordbookId,
      releaseId: firstItem.releaseId,
      releaseItemId: firstItem.releaseItemId,
      idempotencyKey: 'create-first-session',
    }

    const created = await harness.service.createOrResumeTrainingSession(input)
    expect(created.created).toBe(true)
    expect(created.session).toMatchObject({
      accountId,
      wordbookId,
      releaseId: firstItem.releaseId,
      releaseItemId: firstItem.releaseItemId,
      revisionId: firstItem.revisionId,
      status: 'inProgress',
      version: 1,
      questionCount: 2,
    })
    expect(created.session.questions.map((question) => question.position)).toEqual([1, 2])
    expect(created.session).not.toHaveProperty('contentSnapshot')

    const readable = await harness.service.getTrainingSession({
      accountId,
      sessionId: created.session.id,
    })
    expect(readable.contentSnapshot.questions[0]?.prompt.en).toBe('Original prompt')

    harness.setReleaseItem(
      releaseItem({
        wordId: firstItem.wordId,
        revisionId: firstItem.revisionId,
        releaseId: randomUUID(),
        prompt: 'Changed prompt in a later release',
      }),
    )
    const resumed = await harness.service.createOrResumeTrainingSession(input)
    expect(resumed.created).toBe(false)
    expect(resumed.session.id).toBe(created.session.id)
    const stored = [...harness.repository.sessions.values()][0]
    expect(stored?.contentSnapshot.questions[0]?.prompt.en).toBe('Original prompt')
  })

  it('allows different words to have independent in-progress sessions', async () => {
    const firstItem = releaseItem()
    const secondItem = releaseItem()
    const harness = serviceHarness(firstItem)
    const first = await harness.service.createOrResumeTrainingSession({
      accountId,
      wordbookId,
      releaseId: firstItem.releaseId,
      releaseItemId: firstItem.releaseItemId,
      idempotencyKey: 'create-first-word',
    })
    harness.setReleaseItem(secondItem)
    const second = await harness.service.createOrResumeTrainingSession({
      accountId,
      wordbookId,
      releaseId: secondItem.releaseId,
      releaseItemId: secondItem.releaseItemId,
      idempotencyKey: 'create-second-word',
    })
    expect(first.session.id).not.toBe(second.session.id)
    expect(harness.repository.sessions.size).toBe(2)
  })

  it('rejects unavailable content, empty question sets, and client-owned outcome fields', async () => {
    const unavailable = serviceHarness(null)
    await expect(
      unavailable.service.createOrResumeTrainingSession({
        accountId,
        wordbookId,
        releaseId: randomUUID(),
        releaseItemId: randomUUID(),
        idempotencyKey: 'create-unavailable',
      }),
    ).rejects.toMatchObject({ code: 'CONTENT_UNAVAILABLE' })

    const emptyItem = releaseItem({ questionCount: 0 })
    const empty = serviceHarness(emptyItem)
    await expect(
      empty.service.createOrResumeTrainingSession({
        accountId,
        wordbookId,
        releaseId: emptyItem.releaseId,
        releaseItemId: emptyItem.releaseItemId,
        idempotencyKey: 'create-empty-item',
      }),
    ).rejects.toMatchObject({ code: 'NO_TRAINING_QUESTIONS' })

    const validItem = releaseItem()
    const invalid = serviceHarness(validItem)
    await expect(
      invalid.service.createOrResumeTrainingSession({
        accountId,
        wordbookId,
        releaseId: validItem.releaseId,
        releaseItemId: validItem.releaseItemId,
        idempotencyKey: 'create-invalid-fields',
        correct: true,
        score: 100,
        completed: true,
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<LearningFactsError>>({ code: 'INVALID_INPUT' }),
    )
  })

  it('refuses to resume an in-progress session after the active revision changes', async () => {
    const firstItem = releaseItem()
    const harness = serviceHarness(firstItem)
    const input = {
      accountId,
      wordbookId,
      releaseId: firstItem.releaseId,
      releaseItemId: firstItem.releaseItemId,
      idempotencyKey: 'create-before-change',
    }
    await harness.service.createOrResumeTrainingSession(input)
    const changed = releaseItem({ wordId: firstItem.wordId })
    harness.setReleaseItem(changed)
    await expect(
      harness.service.createOrResumeTrainingSession({
        accountId,
        wordbookId,
        releaseId: changed.releaseId,
        releaseItemId: changed.releaseItemId,
        idempotencyKey: 'create-after-change',
      }),
    ).rejects.toMatchObject({ code: 'CONTENT_UPDATED' })
  })
})
