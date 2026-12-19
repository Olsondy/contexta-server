import { z } from 'zod'
import type { ClientReleaseReader } from '@/modules/content/release/client-reader'
import type {
  ReleaseContentSnapshot,
  ReleaseSnapshotQuestion,
} from '@/modules/content/release/contracts'
import type { LearnerIdentityService } from '@/modules/learner-identity'
import { evaluateAnswer, requestHash, type SubmittedAnswer } from '@/modules/learning-facts/domain'
import { ShareChallengeError, shareChallengeTokenPattern } from '@/modules/share-challenges/domain'
import type {
  IssuedShareChallenge,
  ShareChallengeEnvironment,
  ShareChallengeRepository,
  StoredShareChallenge,
} from '@/modules/share-challenges/repository'
import type { ShareImagePublisher } from '@/modules/share-challenges/share-image'

const idempotencyKeySchema = z.string().trim().min(8).max(160)
const tokenSchema = z.string().regex(shareChallengeTokenPattern)

const issueSchema = z.strictObject({
  accountId: z.uuid(),
  sessionId: z.uuid(),
  questionId: z.uuid(),
  idempotencyKey: idempotencyKeySchema,
})

const readSchema = z.strictObject({ accountId: z.uuid(), token: tokenSchema })

const answerSchema = readSchema.extend({
  answer: z.union([
    z.strictObject({ selectedOptionId: z.string().min(1).max(200) }),
    z.strictObject({ value: z.boolean() }),
  ]),
  idempotencyKey: idempotencyKeySchema,
})

export type IssueShareChallengeInput = z.input<typeof issueSchema>
export type ReadShareChallengeInput = z.input<typeof readSchema>
export type AnswerShareChallengeInput = z.input<typeof answerSchema>

/** A challenge whose question is still in its Wordbook's Active Release, or only the Wordbook. */
type ShareChallengeQuestionView =
  | {
      status: 'available'
      wordbookId: string
      releaseId: string
      releaseItemId: string
      wordId: string
      /** The frozen item, for the word and its pronunciation in the challenge header. */
      snapshot: ReleaseContentSnapshot
      question: ReleaseSnapshotQuestion
    }
  | { status: 'unavailable'; wordbookId: string }

/** What a reader sees; `sharedByMe` lets the sharer's client disable answering up front. */
export type ShareChallengeView =
  | (Extract<ShareChallengeQuestionView, { status: 'available' }> & { sharedByMe: boolean })
  | Extract<ShareChallengeQuestionView, { status: 'unavailable' }>

export type IssuedShareChallengeWithImage = IssuedShareChallenge & {
  /** Signed URL of the question's share card, or null when it is not ready within its budget. */
  shareImageUrl: string | null
}

export type ShareChallengeAnswerResult = {
  correct: boolean
  questionAccuracy: number | null
  wordbookId: string
  question: ReleaseSnapshotQuestion
}

export type ShareChallengeServiceDependencies = {
  repository: ShareChallengeRepository
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  releaseReader: Pick<ClientReleaseReader, 'getReleaseItem'>
  environment: ShareChallengeEnvironment
  /** Draws the WeChat card image; without it every share falls back to the default card. */
  shareImage?: ShareImagePublisher
  now?: () => Date
}

export type ShareChallengeService = {
  /** Issues a share token for a question of the learner's own session, answered or not (ADR 0103). */
  issue(input: IssueShareChallengeInput): Promise<IssuedShareChallengeWithImage>
  /** Reads the shared question; counts an open unless the reader is the sharer. */
  read(input: ReadShareChallengeInput): Promise<ShareChallengeView>
  /**
   * Grades a friend's answer against the frozen question; no learning facts or rewards are written.
   * The sharer answers in training instead, so the challenge cannot reveal a pending solution.
   */
  answer(input: AnswerShareChallengeInput): Promise<ShareChallengeAnswerResult>
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new ShareChallengeError('请检查挑战请求', 'INVALID_INPUT', {
      fields: parsed.error.issues.map((issue) => issue.path.join('.')),
    })
  }
  return parsed.data
}

export function createShareChallengeService(
  dependencies: ShareChallengeServiceDependencies,
): ShareChallengeService {
  const now = dependencies.now ?? (() => new Date())

  async function find(token: string): Promise<StoredShareChallenge> {
    const challenge = await dependencies.repository.findByToken(token, dependencies.environment)
    if (!challenge) throw new ShareChallengeError('挑战不存在', 'SHARE_CHALLENGE_NOT_FOUND')
    return challenge
  }

  /** The question only while the challenge's Release is still its Wordbook's Active Release. */
  async function view(challenge: StoredShareChallenge): Promise<ShareChallengeQuestionView> {
    const result = await dependencies.releaseReader.getReleaseItem(challenge.releaseItemId)
    const question =
      result.status === 'available' && result.item.releaseId === challenge.releaseId
        ? result.item.snapshot.questions.find(
            (candidate) => candidate.questionId === challenge.questionId,
          )
        : undefined
    if (result.status !== 'available' || !question) {
      return { status: 'unavailable', wordbookId: challenge.wordbookId }
    }
    return {
      status: 'available',
      wordbookId: result.item.wordbookId,
      releaseId: result.item.releaseId,
      releaseItemId: result.item.releaseItemId,
      wordId: result.item.wordId,
      snapshot: result.item.snapshot,
      question,
    }
  }

  async function shareImageUrl(issued: IssuedShareChallenge, questionId: string) {
    if (!dependencies.shareImage) return null
    const result = await dependencies.releaseReader.getReleaseItem(issued.releaseItemId)
    const question =
      result.status === 'available'
        ? result.item.snapshot.questions.find((candidate) => candidate.questionId === questionId)
        : undefined
    if (!question) return null
    return dependencies.shareImage({
      releaseItemId: issued.releaseItemId,
      questionId,
      content: { context: question.context.text.en, targetText: question.context.targetText },
    })
  }

  return {
    async issue(rawInput) {
      const input = parse(issueSchema, rawInput)
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      const issued = await dependencies.repository.issue({
        ...input,
        requestHash: requestHash(input),
        at: now(),
      })
      return { ...issued, shareImageUrl: await shareImageUrl(issued, input.questionId) }
    },

    async read(rawInput) {
      const input = parse(readSchema, rawInput)
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      const challenge = await find(input.token)
      const result = await view(challenge)
      const sharedByMe = challenge.sharerAccountId === input.accountId
      if (!sharedByMe) await dependencies.repository.recordOpen(challenge.id, now())
      return result.status === 'available' ? { ...result, sharedByMe } : result
    },

    async answer(rawInput) {
      const input = parse(answerSchema, rawInput)
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      const challenge = await find(input.token)
      if (challenge.sharerAccountId === input.accountId) {
        throw new ShareChallengeError('自己分享的题请在练习中作答', 'OWN_SHARE_CHALLENGE')
      }
      const current = await view(challenge)
      if (current.status !== 'available') {
        throw new ShareChallengeError('这道题已更新', 'SHARE_CHALLENGE_UNAVAILABLE', {
          wordbookId: current.wordbookId,
        })
      }
      const answer: SubmittedAnswer = input.answer
      const isSingleChoice = current.question.type === 'single_choice'
      const answersSingleChoice = 'selectedOptionId' in answer
      if (isSingleChoice !== answersSingleChoice) {
        throw new ShareChallengeError('答案类型与题目不匹配', 'INVALID_INPUT', {
          fields: ['answer'],
        })
      }
      const { correct, questionAccuracy } = await dependencies.repository.recordAnswer({
        challengeId: challenge.id,
        accountId: input.accountId,
        correct: evaluateAnswer(current.question, answer),
        idempotencyKey: input.idempotencyKey,
        requestHash: requestHash({ token: input.token, answer }),
        at: now(),
      })
      return {
        correct,
        questionAccuracy,
        wordbookId: current.wordbookId,
        question: current.question,
      }
    },
  }
}
