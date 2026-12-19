import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  type ClientLearningRuntime,
  handleAppendTrainingEvent,
  handleCreateTrainingSession,
  handleGetLearningState,
  handleGetStatistics,
  handleGetTrainingSession,
  handleListBookmarks,
} from '@/modules/client-api/learning-handlers'
import type {
  ClientReleaseItemSource,
  ClientReleaseReader,
} from '@/modules/content/release/client-reader'
import type { ReleaseContentSnapshotV1 } from '@/modules/content/release/contracts'
import type { LearnerAccount } from '@/modules/learner-identity/contracts'
import type {
  FrozenTrainingSession,
  LearningFactsService,
} from '@/modules/learning-facts/contracts'
import { LearningFactsError } from '@/modules/learning-facts/domain'

const now = new Date('2026-09-13T00:00:00.000Z')
const accountId = randomUUID()
const wordbookId = randomUUID()
const releaseId = randomUUID()
const releaseItemId = randomUUID()
const wordId = randomUUID()
const revisionId = randomUUID()
const sessionId = randomUUID()
const questionId = randomUUID()

function snapshot(): ReleaseContentSnapshotV1 {
  return {
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId, lemma: 'context' },
    revision: { revisionId, contentHash: 'a'.repeat(64) },
    learningPriority: 'high',
    card: {
      pronunciation: { general: '/context/', british: null, american: null },
      senses: [
        {
          senseId: randomUUID(),
          position: 1,
          partOfSpeech: 'noun',
          definitionZh: '语境',
          definitionEn: null,
          usageNoteZh: null,
          examples: [],
        },
      ],
      reading: {
        title: { en: 'Context', zh: '语境' },
        paragraphs: [{ position: 1, textEn: 'Context matters.', translationZh: '语境很重要。' }],
        targetOccurrences: [{ paragraph: 1, text: 'Context' }],
      },
    },
    questions: [
      {
        questionId,
        position: 1,
        focus: 'vocabulary_in_context',
        context: { text: { en: 'Context matters.', zh: '语境很重要。' }, targetText: 'Context' },
        prompt: { en: 'Context matters.', zh: '语境很重要。' },
        explanationZh: '原文直接说明。',
        evidence: { quote: 'matters', explanationZh: '直接证据。' },
        senseId: null,
        type: 'true_false',
        answer: true,
      },
    ],
  }
}

function session(overrides: Partial<FrozenTrainingSession> = {}): FrozenTrainingSession {
  return {
    id: sessionId,
    accountId,
    environment: 'test',
    wordbookId,
    wordId,
    releaseId,
    releaseItemId,
    revisionId,
    snapshotSchemaVersion: 'release-content-snapshot.v1',
    snapshotHash: 'b'.repeat(64),
    contentSnapshot: snapshot(),
    purpose: 'practice',
    status: 'inProgress',
    version: 1,
    questionCount: 1,
    questions: [
      {
        questionId,
        position: 1,
        state: 'pending',
        selectedAnswer: null,
        correct: null,
        handledAt: null,
        deferredAt: null,
      },
    ],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function publicSession(frozen = session()) {
  const { contentSnapshot: _contentSnapshot, ...result } = frozen
  return result
}

function releaseItem(): ClientReleaseItemSource {
  return {
    wordbookId,
    releaseId,
    releaseItemId,
    wordId,
    position: 1,
    accessTier: 'free',
    snapshotSchemaVersion: 'release-content-snapshot.v1',
    snapshotHash: 'b'.repeat(64),
    snapshot: snapshot(),
  }
}

function runtime(service: Partial<LearningFactsService>): ClientLearningRuntime {
  const account = { id: accountId, status: 'active' } as LearnerAccount
  const reader = {
    async getReleaseItem() {
      return { status: 'available' as const, item: releaseItem() }
    },
  } as unknown as ClientReleaseReader
  return {
    allowedH5Origin: 'https://h5.example.com',
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account, session: { accountId } as never }
      },
    },
    questionXpPreviews: async (frozen) =>
      new Map(
        frozen.questions.map((question) => [
          question.questionId,
          { base: 1, correctBonus: 3, claimedToday: false },
        ]),
      ),
    learningFacts: service as LearningFactsService,
    releaseReader: reader,
  }
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://api.example.com${path}`, init)
}

const authHeaders = { authorization: 'Bearer access-token' }

describe('Client learning HTTP handlers', () => {
  it('creates with the requested purpose and returns the frozen question projection', async () => {
    const frozenSession = session()
    const create = vi.fn(async () => ({
      session: publicSession(frozenSession),
      frozenSession,
      created: true,
    }))
    const response = await handleCreateTrainingSession(
      request('/api/v1/training-sessions', {
        method: 'POST',
        headers: {
          ...authHeaders,
          'content-type': 'application/json',
          'idempotency-key': 'create-session-1',
        },
        body: JSON.stringify({ wordbookId, releaseId, releaseItemId, purpose: 'practice' }),
      }),
      runtime({ createOrResumeTrainingSession: create }),
    )

    expect(create).toHaveBeenCalledWith({
      accountId,
      wordbookId,
      releaseId,
      releaseItemId,
      purpose: 'practice',
      idempotencyKey: 'create-session-1',
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      created: true,
      session: {
        clientSchemaVersion: 'client-content.v2',
        sessionId,
        questions: [
          {
            questionType: 'true-false.v1',
            state: 'pending',
            xpPreview: { base: 1, correctBonus: 3, claimedToday: false },
          },
        ],
      },
    })
  })

  it('refreshes question previews when reading the same frozen session', async () => {
    const current = runtime({ getTrainingSession: async () => session() })
    current.questionXpPreviews = async () =>
      new Map([[questionId, { base: 0, correctBonus: 0, claimedToday: true }]])
    const response = await handleGetTrainingSession(
      request(`/api/v1/training-sessions/${sessionId}`, { headers: authHeaders }),
      { sessionId },
      current,
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      session: { questions: [{ xpPreview: { base: 0, correctBonus: 0, claimedToday: true } }] },
    })
  })

  it('returns the same completed resource on a late idempotent create replay', async () => {
    const completed = session({ status: 'completed', version: 2 })
    const response = await handleCreateTrainingSession(
      request('/api/v1/training-sessions', {
        method: 'POST',
        headers: {
          ...authHeaders,
          'content-type': 'application/json',
          'idempotency-key': 'create-session-replay',
        },
        body: JSON.stringify({ wordbookId, releaseId, releaseItemId, purpose: 'practice' }),
      }),
      runtime({
        async createOrResumeTrainingSession() {
          return {
            session: publicSession(completed),
            frozenSession: completed,
            created: false,
          }
        },
      }),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      created: false,
      session: { sessionId, status: 'completed', version: 2 },
    })
  })

  it('returns the accepted event and latest frozen state, including idempotent replay', async () => {
    const answered = session({
      status: 'completed',
      version: 2,
      questions: [
        {
          questionId,
          position: 1,
          state: 'answeredCorrect',
          selectedAnswer: { value: true },
          correct: true,
          handledAt: now,
          deferredAt: null,
        },
      ],
    })
    const response = await handleAppendTrainingEvent(
      request(`/api/v1/training-sessions/${sessionId}/events`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'content-type': 'application/json',
          'idempotency-key': 'event-answer-1',
        },
        body: JSON.stringify({
          clientEventId: randomUUID(),
          expectedSessionVersion: 1,
          questionId,
          type: 'answer',
          answer: { kind: 'trueFalse', value: true },
        }),
      }),
      { sessionId },
      runtime({
        async appendTrainingEvent() {
          return {
            session: publicSession(answered),
            frozenSession: answered,
            acceptedEvent: 'answer',
            completed: true,
            idempotent: true,
            reward: {
              eventXpGranted: 0,
              sessionXpGranted: 0,
              level: { level: 1, levelStartXp: 0, nextLevelXp: null },
              sessionLevelUp: null,
              completionPointsGranted: 0,
              xpTotal: 0,
              pointsBalance: 0,
              badgesGranted: [],
              goalReachedByEvent: false,
              daily: {
                date: '2026-09-25',
                timezone: 'Asia/Shanghai',
                goalQuestionCount: null,
                handledQuestionCount: 0,
                goalReached: false,
              },
            },
          }
        },
      }),
    )

    expect(await response.json()).toMatchObject({
      acceptedEvent: 'answer',
      completed: true,
      idempotent: true,
      reward: { level: { level: 1, levelStartXp: 0, nextLevelXp: null }, sessionLevelUp: null },
      session: {
        status: 'completed',
        handledQuestionCount: 1,
        questions: [{ selectedAnswer: { value: true }, correct: true }],
      },
    })
  })

  it('returns only safe Word fields for a learned revoked Wordbook', async () => {
    const response = await handleGetLearningState(
      request('/api/v1/me/learning-state', { headers: authHeaders }),
      runtime({
        async getLearningState() {
          return {
            currentWordbook: {
              wordbookId,
              name: '已吊销词本',
              availability: 'revoked',
              hasLearningHistory: true,
            },
            resumableSessions: [],
            wordbooks: [
              {
                wordbookId,
                name: '已吊销词本',
                availability: 'revoked',
                progress: {
                  wordbookId,
                  totalWordCount: 1,
                  completedWordCount: 1,
                  inProgressWordCount: 0,
                  needsReviewCount: 0,
                  lastLearnedAt: now,
                },
                words: [
                  {
                    wordId,
                    releaseItemId,
                    position: 1,
                    lemma: 'context',
                    pronunciation: { general: '/context/', british: null, american: null },
                    senses: [
                      {
                        senseId: randomUUID(),
                        position: 1,
                        partOfSpeech: 'noun',
                        definitionZh: '语境',
                      },
                    ],
                  },
                ],
                learnedWords: [{ wordId, lemma: 'context' }],
              },
            ],
            lastLearnedAt: now,
          }
        },
      }),
    )

    const body = await response.json()
    expect(body.wordbooks[0].words[0]).toEqual({
      wordId,
      releaseItemId,
      position: 1,
      word: 'context',
      pronunciation: { uk: '/context/', us: '/context/' },
      senses: [expect.objectContaining({ definitionZh: '语境' })],
    })
    expect(JSON.stringify(body)).not.toMatch(/question|cardReading|solution|example/i)
  })

  it('enriches bookmarks only from currently available release contexts', async () => {
    const response = await handleListBookmarks(
      request('/api/v1/me/bookmarks', { headers: authHeaders }),
      runtime({
        async listBookmarks() {
          return [
            {
              wordId,
              lemma: 'context',
              contextWordbookId: wordbookId,
              contextAvailable: true,
              availableContexts: [
                { wordbookId, wordbookName: '当前词本', releaseId, releaseItemId },
              ],
              createdAt: now,
              updatedAt: now,
            },
          ]
        },
      }),
    )

    expect(await response.json()).toMatchObject({
      items: [
        {
          wordId,
          pronunciation: { uk: '/context/', us: '/context/' },
          senses: [expect.objectContaining({ definitionZh: '语境' })],
          contextAvailable: true,
        },
      ],
    })
  })

  it('returns account-wide seven-day statistics whose buckets match the total', async () => {
    const response = await handleGetStatistics(
      request('/api/v1/me/statistics?window=7d', { headers: authHeaders }),
      runtime({
        async getSevenDayNewWordStatistics() {
          return {
            timezone: 'Asia/Shanghai',
            totalNewWordCount: 2,
            totalHandledQuestionCount: 21,
            goalReachedDayCount: 1,
            days: Array.from({ length: 7 }, (_, index) => ({
              date: `2026-09-${String(index + 7).padStart(2, '0')}`,
              newWordCount: index < 2 ? 1 : 0,
              handledQuestionCount: index,
              goalReached: index === 6 ? true : index === 5 ? false : null,
            })),
          }
        },
      }),
    )

    expect(await response.json()).toMatchObject({
      window: '7d',
      timezone: 'Asia/Shanghai',
      totalNewWordCount: 2,
      totalHandledQuestionCount: 21,
      goalReachedDayCount: 1,
      days: expect.arrayContaining([
        expect.objectContaining({ handledQuestionCount: 0, goalReached: null }),
        expect.objectContaining({ handledQuestionCount: 5, goalReached: false }),
        expect.objectContaining({ handledQuestionCount: 6, goalReached: true }),
      ]),
    })
  })

  it.each(['totalHandledQuestionCount', 'goalReachedDayCount'] as const)(
    'rejects inconsistent statistics %s',
    async (field) => {
      const response = await handleGetStatistics(
        request('/api/v1/me/statistics?window=7d', { headers: authHeaders }),
        runtime({
          async getSevenDayNewWordStatistics() {
            return {
              timezone: 'Asia/Shanghai',
              totalNewWordCount: 0,
              totalHandledQuestionCount: 0,
              goalReachedDayCount: 0,
              [field]: 1,
              days: Array.from({ length: 7 }, (_, index) => ({
                date: `2026-09-${String(index + 7).padStart(2, '0')}`,
                newWordCount: 0,
                handledQuestionCount: 0,
                goalReached: null,
              })),
            }
          },
        }),
      )
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR' })
    },
  )

  it('maps concurrent version changes to the stable recovery error', async () => {
    const response = await handleAppendTrainingEvent(
      request(`/api/v1/training-sessions/${sessionId}/events`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'content-type': 'application/json',
          'idempotency-key': 'event-answer-2',
        },
        body: JSON.stringify({
          clientEventId: randomUUID(),
          expectedSessionVersion: 1,
          questionId,
          type: 'reveal',
        }),
      }),
      { sessionId },
      runtime({
        async appendTrainingEvent() {
          throw new LearningFactsError('changed', 'SESSION_VERSION_CONFLICT', {
            session: {
              version: 2,
              accountId: 'must-not-leak',
              revisionId: 'must-not-leak',
              snapshotHash: 'must-not-leak',
            },
          })
        },
      }),
    )

    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toMatchObject({
      code: 'SESSION_VERSION_CONFLICT',
      details: { currentVersion: 2 },
    })
    expect(JSON.stringify(body)).not.toContain('must-not-leak')
  })
})
