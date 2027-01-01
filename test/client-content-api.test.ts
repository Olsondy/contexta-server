import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  assembleReleaseItemContent,
  assembleReleaseWordSummary,
} from '@/modules/client-api/content-assembler'
import {
  type ClientContentRuntime,
  handleGetReleaseItem,
  handleGetWordbook,
  handleListActiveReleaseItems,
  handleListMyWordbooks,
  handleListPublicWordbooks,
} from '@/modules/client-api/content-handlers'
import type {
  ClientReleaseItemSource,
  ClientReleaseReader,
  ClientReleaseWordbookSource,
} from '@/modules/content/release/client-reader'
import type {
  ReleaseContentSnapshotV1,
  ReleaseContentSnapshotV2,
  ReleaseContentSnapshotV3,
} from '@/modules/content/release/contracts'
import { titledCoverHash } from '@/modules/content/wordbook-cover-titles'
import type { LearnerAccount } from '@/modules/learner-identity/contracts'
import type { LearningFactsService } from '@/modules/learning-facts/contracts'

const wordbookId = randomUUID()
const releaseId = randomUUID()
const wordId = randomUUID()
const releaseItemId = randomUUID()
const revisionId = randomUUID()
const now = new Date('2026-09-13T00:00:00.000Z')

const wordbook: ClientReleaseWordbookSource = {
  wordbookId,
  code: 'test-book',
  purposeCode: 'toefl',
  purposeName: '托福',
  themeName: '综合词汇',
  titleZh: '测试词本',
  titleEn: 'Test Wordbook',
  description: '在学术与生活场景中理解词义的综合词本。',
  coverPresetKey: 'arch-book',
  accessTier: 'free',
  availability: 'available',
  releaseId,
  totalWordCount: 1,
}

function snapshot(): ReleaseContentSnapshotV1 {
  const senseId = randomUUID()
  const correctOptionId = randomUUID()
  const distractorOptionId = randomUUID()
  return {
    schemaVersion: 'release-content-snapshot.v1',
    word: { wordId, lemma: 'ubiquitous' },
    revision: { revisionId, contentHash: 'a'.repeat(64) },
    learningPriority: 'high',
    card: {
      pronunciation: { general: '/u/', british: '/uk/', american: '/us/' },
      senses: [
        {
          senseId,
          position: 1,
          partOfSpeech: 'adjective',
          definitionZh: '无处不在的',
          definitionEn: 'found everywhere',
          usageNoteZh: '测试内部字段',
          examples: [
            {
              position: 1,
              sentence: 'Tools are ubiquitous.',
              translationZh: '工具无处不在。',
              targetText: 'ubiquitous',
            },
          ],
        },
      ],
      reading: {
        title: { en: 'A title', zh: '标题' },
        paragraphs: [
          {
            position: 1,
            textEn: 'Digital tools are ubiquitous in study.',
            translationZh: '数字工具在学习中无处不在。',
          },
        ],
        targetOccurrences: [{ paragraph: 1, text: 'ubiquitous' }],
      },
    },
    questions: [
      {
        questionId: randomUUID(),
        position: 1,
        focus: 'vocabulary_in_context',
        context: {
          text: { en: 'The tool became ubiquitous.', zh: '这个工具变得无处不在。' },
          targetText: 'ubiquitous',
        },
        prompt: { en: 'What does it mean?', zh: '它是什么意思？' },
        explanationZh: '表示普遍存在。',
        evidence: { quote: 'became ubiquitous', explanationZh: '这是直接证据。' },
        senseId,
        type: 'single_choice',
        options: [
          {
            optionId: correctOptionId,
            position: 1,
            text: { en: 'common', zh: '普遍' },
            analysisZh: '正确。',
          },
          {
            optionId: distractorOptionId,
            position: 2,
            text: { en: 'rare', zh: '罕见' },
            analysisZh: '相反。',
          },
          {
            optionId: randomUUID(),
            position: 3,
            text: { en: 'old', zh: '古老' },
            analysisZh: '无关。',
          },
          {
            optionId: randomUUID(),
            position: 4,
            text: { en: 'small', zh: '小' },
            analysisZh: '无关。',
          },
        ],
        answerOptionId: correctOptionId,
        distractorComparison: {
          correctOptionId,
          distractorOptionId,
          overviewZh: '对比。',
          correctPointZh: '普遍。',
          distractorPointZh: '罕见。',
          conclusionZh: '选择普遍。',
        },
      },
      {
        questionId: randomUUID(),
        position: 2,
        focus: 'reading_comprehension',
        context: {
          text: { en: 'Ubiquitous access changed study.', zh: '随处可用的访问改变了学习。' },
          targetText: 'Ubiquitous',
        },
        prompt: { en: 'Access changed study.', zh: '这种访问改变了学习。' },
        explanationZh: '原文直接说明。',
        evidence: { quote: 'changed study', explanationZh: '直接证据。' },
        senseId: null,
        type: 'true_false',
        answer: true,
      },
    ],
  }
}

function snapshotV2(): ReleaseContentSnapshotV2 {
  const content = snapshot()
  return {
    ...content,
    schemaVersion: 'release-content-snapshot.v2',
    card: {
      ...content.card,
      pronunciation: {
        ...content.card.pronunciation,
        britishAudioAssetId: randomUUID(),
        americanAudioAssetId: randomUUID(),
      },
      reading: { ...content.card.reading, audioAssetId: randomUUID() },
    },
    questions: content.questions.map((question) => ({
      ...question,
      context: { ...question.context, audioAssetId: randomUUID() },
    })),
  }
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

function runtime(overrides: Partial<ClientContentRuntime> = {}): ClientContentRuntime {
  const reader: ClientReleaseReader = {
    async listAvailableWordbooks() {
      return [wordbook]
    },
    async getWordbook() {
      return wordbook
    },
    async listActiveReleaseItems() {
      return {
        status: 'available',
        wordbookId,
        releaseId,
        totalWordCount: 1,
        items: [releaseItem()],
        nextCursor: null,
      }
    },
    async getReleaseItem() {
      return { status: 'available', item: releaseItem() }
    },
  }
  const account = { id: randomUUID(), status: 'active' } as LearnerAccount
  return {
    allowedH5Origin: 'https://h5.example.com',
    publicAssetOrigin: 'https://api.example.com',
    releaseReader: reader,
    wordbookAccess: {
      trialWordCount: async () => 10,
      getWordbookAccess: async () => new Map(),
      assertWordLearnable: async () => {},
    },
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account, session: { accountId: account.id } as never }
      },
    },
    learningFacts: {
      async getLearningState() {
        return {
          currentWordbook: null,
          resumableSessions: [],
          wordbooks: [],
          lastLearnedAt: null,
        }
      },
      async getWordbookProgress() {
        return {
          wordbookId,
          availability: 'available',
          totalWordCount: 1,
          completedWordCount: 0,
          inProgressWordCount: 0,
          needsReviewCount: 0,
          lastLearnedAt: null,
        }
      },
      async getWordbookLearningTotals() {
        return new Map()
      },
    } as unknown as LearningFactsService,
    ...overrides,
  }
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://api.example.com${path}`, init)
}

describe('Client content assembler', () => {
  it('maps one frozen snapshot to summaries and both public question unions', () => {
    const source = releaseItem()
    const summary = assembleReleaseWordSummary(source, 10)
    const content = assembleReleaseItemContent(source)

    expect(summary).toMatchObject({ word: 'ubiquitous', questionCount: 2 })
    expect(content.cardReading.title).toEqual({ en: 'A title', zh: '标题' })
    expect(content.cardReading.paragraphs[0]?.segments).toContainEqual({
      type: 'target',
      text: 'ubiquitous',
    })
    expect(content.questions.map((question) => question.questionType)).toEqual([
      'single-choice.v1',
      'true-false.v1',
    ])
    expect(content.questions[0]).toMatchObject({
      solution: { answer: { optionId: expect.any(String) }, optionAnalyses: expect.any(Array) },
    })
    expect(content.questions[1]).toMatchObject({ solution: { answer: { value: true } } })
    const serialized = JSON.stringify(content)
    for (const privateField of ['revisionId', 'contentHash', 'usageNoteZh', 'definitionEn']) {
      expect(serialized).not.toContain(privateField)
    }
    expect(serialized).not.toContain('audioAssetId')
  })

  it('serves a reading context without the target word as plain text', () => {
    const source = releaseItem()
    const [vocabulary, reading] = source.snapshot.questions
    if (!vocabulary || !reading) throw new Error('fixture must include both question focuses')
    reading.context.text.en = 'Open access changed study.'

    const content = assembleReleaseItemContent(source)

    expect(content.questions[1]?.context.segments).toEqual([
      { type: 'text', text: 'Open access changed study.' },
    ])
    vocabulary.context.text.en = 'The tool became common.'
    expect(() => assembleReleaseItemContent(source)).toThrow(TypeError)
  })

  it('serves reading paragraphs without a declared occurrence as plain text', () => {
    const source = releaseItem()
    const { reading } = source.snapshot.card
    reading.paragraphs.unshift({
      position: 0,
      textEn: 'Weekly sales charts showed a decline.',
      translationZh: '每周销售图表显示下降。',
    })

    const content = assembleReleaseItemContent(source)

    expect(content.cardReading.paragraphs.map((paragraph) => paragraph.segments)).toEqual([
      [{ type: 'text', text: 'Weekly sales charts showed a decline.' }],
      [
        { type: 'text', text: 'Digital tools are ' },
        { type: 'target', text: 'ubiquitous' },
        { type: 'text', text: ' in study.' },
      ],
    ])
    // A declared occurrence missing from its paragraph is still corrupt frozen content.
    reading.targetOccurrences.push({ paragraph: 0, text: 'ubiquitous' })
    expect(() => assembleReleaseItemContent(source)).toThrow(TypeError)
  })

  it('highlights whole words regardless of case, as they are written', () => {
    const source = releaseItem()
    const [vocabulary] = source.snapshot.questions
    if (!vocabulary) throw new Error('fixture must include a vocabulary question')
    vocabulary.context.targetText = 'air'
    vocabulary.context.text.en = 'The chair needed repair. Air moved freely.'

    const content = assembleReleaseItemContent(source)

    expect(content.questions[0]?.context.segments).toEqual([
      { type: 'text', text: 'The chair needed repair. ' },
      { type: 'target', text: 'Air' },
      { type: 'text', text: ' moved freely.' },
    ])
  })

  it('maps v2 audio asset IDs to their public content positions', () => {
    const frozen = snapshotV2()
    const source: ClientReleaseItemSource = {
      ...releaseItem(),
      snapshotSchemaVersion: frozen.schemaVersion,
      snapshot: frozen,
    }
    const summary = assembleReleaseWordSummary(source, 10)
    const content = assembleReleaseItemContent(source)

    expect(summary.pronunciation).toMatchObject({
      ukAudioAssetId: frozen.card.pronunciation.britishAudioAssetId,
      usAudioAssetId: frozen.card.pronunciation.americanAudioAssetId,
    })
    expect(content.cardReading.audioAssetId).toBe(frozen.card.reading.audioAssetId)
    expect(content.cardReading.title).toEqual(frozen.card.reading.title)
    expect(content.questions.map((question) => question.context.audioAssetId)).toEqual(
      frozen.questions.map((question) => question.context.audioAssetId),
    )
    expect(content.relatedVocabulary).toEqual([])
  })

  it('serves v3 related vocabulary and frozen priority (ADR 0096)', () => {
    const frozen: ReleaseContentSnapshotV3 = {
      ...snapshotV2(),
      schemaVersion: 'release-content-snapshot.v3',
      learningPriority: 'medium',
      learningPriorityAssessmentId: randomUUID(),
      relatedVocabulary: [
        { term: 'omnipresent', relation: 'synonym', noteZh: '同样表示无处不在。' },
        { term: 'ubiquitous technology', relation: 'collocation', noteZh: '无处不在的技术。' },
      ],
    }
    const source: ClientReleaseItemSource = {
      ...releaseItem(),
      snapshotSchemaVersion: frozen.schemaVersion,
      snapshot: frozen,
    }
    const content = assembleReleaseItemContent(source)
    const summary = assembleReleaseWordSummary(source, 10)
    expect(content.relatedVocabulary).toEqual(frozen.relatedVocabulary)
    expect(content.learningPriority).toBe('medium')
    expect(content.cardReading.audioAssetId).toBe(frozen.card.reading.audioAssetId)
    expect(summary).not.toHaveProperty('relatedVocabulary')
    expect(summary.learningPriority).toBe('medium')
  })

  it('returns no related vocabulary for v1 snapshots', () => {
    expect(assembleReleaseItemContent(releaseItem()).relatedVocabulary).toEqual([])
  })
})

describe('Client content HTTP handlers', () => {
  it('serves a revalidating public catalog with a stable ETag', async () => {
    const first = await handleListPublicWordbooks(request('/api/v1/wordbooks'), runtime())
    const etag = first.headers.get('etag')
    expect(first.status).toBe(200)
    expect(etag).toEqual(expect.any(String))
    expect(await first.json()).toMatchObject({
      items: [
        {
          description: wordbook.description,
          cover: {
            url: `https://api.example.com/wordbook-covers/titled/${wordbookId}/cover-${titledCoverHash('arch-book', { name: wordbook.titleZh, titleEn: wordbook.titleEn })}.webp`,
            thumbnailUrl: 'https://api.example.com/wordbook-covers/arch-book-thumb.webp',
          },
        },
      ],
    })

    const second = await handleListPublicWordbooks(
      request('/api/v1/wordbooks', { headers: { 'if-none-match': etag ?? '' } }),
      runtime(),
    )
    expect(second.status).toBe(304)
    expect(second.headers.get('x-request-id')).toMatch(/^req_/)
  })

  it('returns descriptions in details and personal catalogs, including empty metadata', async () => {
    const detail = await handleGetWordbook(
      request(`/api/v1/wordbooks/${wordbookId}`),
      { wordbookId },
      runtime(),
    )
    expect(detail.status).toBe(200)
    expect(await detail.json()).toMatchObject({ wordbook: { description: wordbook.description } })
    const personal = await handleListMyWordbooks(
      request('/api/v1/me/wordbooks', { headers: { authorization: 'Bearer access' } }),
      runtime(),
    )
    expect(personal.status).toBe(200)
    expect(await personal.json()).toMatchObject({ items: [{ description: wordbook.description }] })
    for (const description of [null, '']) {
      const reader = {
        ...runtime().releaseReader,
        async getWordbook() {
          return { ...wordbook, description }
        },
      }
      const response = await handleGetWordbook(
        request(`/api/v1/wordbooks/${wordbookId}`),
        { wordbookId },
        runtime({ releaseReader: reader }),
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ wordbook: { description } })
    }
  })

  it('invalidates catalog ETags when only the description changes', async () => {
    const first = await handleListPublicWordbooks(request('/api/v1/wordbooks'), runtime())
    const reader = {
      ...runtime().releaseReader,
      async listAvailableWordbooks() {
        return [{ ...wordbook, description: '面向留学生活的任务词汇练习。' }]
      },
    }
    const changed = await handleListPublicWordbooks(
      request('/api/v1/wordbooks', {
        headers: { 'if-none-match': first.headers.get('etag') ?? '' },
      }),
      runtime({ releaseReader: reader }),
    )
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(first.headers.get('etag'))
  })

  it('rejects malformed IDs before reading the database', async () => {
    const read = vi.fn()
    const readers = runtime({
      releaseReader: {
        ...runtime().releaseReader,
        getWordbook: read,
        listActiveReleaseItems: read,
        getReleaseItem: read,
      },
    })
    const malformed = "' or 1=1"
    const cursor = Buffer.from(JSON.stringify(['v1', malformed, 1])).toString('base64url')
    const responses = [
      await handleGetWordbook(request('/api/v1/wordbooks/x'), { wordbookId: malformed }, readers),
      await handleListActiveReleaseItems(
        request('/api/v1/wordbooks/x/active-release/items'),
        { wordbookId: malformed },
        readers,
      ),
      await handleListActiveReleaseItems(
        request(`/api/v1/wordbooks/${wordbookId}/active-release/items?cursor=${cursor}`),
        { wordbookId },
        readers,
      ),
      await handleGetReleaseItem(
        request('/api/v1/release-items/x'),
        { releaseItemId: malformed },
        readers,
      ),
    ]
    expect(responses.map((response) => response.status)).toEqual([422, 422, 422, 422])
    expect(read).not.toHaveBeenCalled()
  })

  it('binds opaque pagination cursors to the release reader', async () => {
    const list = vi.fn(async () => ({
      status: 'available' as const,
      wordbookId,
      releaseId,
      totalWordCount: 2,
      items: [releaseItem()],
      nextCursor: { releaseId, position: 1 },
    }))
    const first = await handleListActiveReleaseItems(
      request(`/api/v1/wordbooks/${wordbookId}/active-release/items?limit=1`),
      { wordbookId },
      runtime({ releaseReader: { ...runtime().releaseReader, listActiveReleaseItems: list } }),
    )
    const cursor = (await first.json()).nextCursor as string
    expect(cursor).not.toContain(releaseId)
    expect(first.headers.get('etag')).toEqual(expect.any(String))

    await handleListActiveReleaseItems(
      request(
        `/api/v1/wordbooks/${wordbookId}/active-release/items?limit=1&cursor=${encodeURIComponent(cursor)}`,
      ),
      { wordbookId },
      runtime({ releaseReader: { ...runtime().releaseReader, listActiveReleaseItems: list } }),
    )
    expect(list).toHaveBeenLastCalledWith({
      wordbookId,
      limit: 1,
      cursor: { releaseId, position: 1 },
    })
  })

  it('blocks full content after revocation and marks available content no-store', async () => {
    const available = await handleGetReleaseItem(
      request(`/api/v1/release-items/${releaseItemId}`),
      { releaseItemId },
      runtime(),
    )
    expect(available.headers.get('cache-control')).toBe('no-store')

    const revoked = await handleGetReleaseItem(
      request(`/api/v1/release-items/${releaseItemId}`),
      { releaseItemId },
      runtime({
        releaseReader: {
          ...runtime().releaseReader,
          async getReleaseItem() {
            return { status: 'revoked' }
          },
        },
      }),
    )
    expect(revoked.status).toBe(410)
    expect(await revoked.json()).toMatchObject({ code: 'RELEASE_REVOKED' })
  })

  it('adds revoked Wordbooks only when Learning Facts returns history', async () => {
    const revokedWordbook = {
      ...wordbook,
      wordbookId: randomUUID(),
      availability: 'revoked' as const,
    }
    const response = await handleListMyWordbooks(
      request('/api/v1/me/wordbooks', { headers: { authorization: 'Bearer access' } }),
      runtime({
        releaseReader: {
          ...runtime().releaseReader,
          async getWordbook(id) {
            return id === revokedWordbook.wordbookId ? revokedWordbook : wordbook
          },
        },
        learningFacts: {
          ...runtime().learningFacts,
          async getLearningState() {
            return {
              currentWordbook: null,
              resumableSessions: [],
              lastLearnedAt: now,
              wordbooks: [
                {
                  wordbookId: revokedWordbook.wordbookId,
                  name: '已吊销词本',
                  availability: 'revoked',
                  progress: {
                    wordbookId: revokedWordbook.wordbookId,
                    totalWordCount: 1,
                    completedWordCount: 1,
                    inProgressWordCount: 0,
                    needsReviewCount: 0,
                    lastLearnedAt: now,
                  },
                  words: [],
                  learnedWords: [],
                },
              ],
            }
          },
        },
      }),
    )

    // The revoked Wordbook was fully completed but no longer counts as a completed Wordbook.
    expect(await response.json()).toMatchObject({
      completedWordbookCount: 0,
      items: [
        { availability: 'available', learning: { hasLearningHistory: false } },
        { availability: 'revoked', learning: { hasLearningHistory: true } },
      ],
    })
  })

  it('counts an available Wordbook as completed once every active word is completed', async () => {
    const response = await handleListMyWordbooks(
      request('/api/v1/me/wordbooks', { headers: { authorization: 'Bearer access' } }),
      runtime({
        learningFacts: {
          ...runtime().learningFacts,
          async getWordbookProgress() {
            return {
              wordbookId,
              availability: 'available',
              totalWordCount: 1,
              completedWordCount: 1,
              inProgressWordCount: 0,
              needsReviewCount: 0,
              lastLearnedAt: now,
            }
          },
        },
      }),
    )

    expect(await response.json()).toMatchObject({
      completedWordbookCount: 1,
      items: [{ totalWordCount: 1, learning: { completedWordCount: 1 } }],
    })
  })
})
