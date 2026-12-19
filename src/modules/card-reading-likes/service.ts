import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  CardReadingLikeError,
  type CardReadingLikeState,
} from '@/modules/card-reading-likes/domain'
import type { CardReadingLikeRepository } from '@/modules/card-reading-likes/repository'
import type { LearnerIdentityService } from '@/modules/learner-identity'

const targetSchema = z.strictObject({
  accountId: z.uuid(),
  wordId: z.uuid(),
  cardReadingHash: z.string().regex(/^[0-9a-f]{64}$/),
})
const setSchema = targetSchema.extend({
  liked: z.boolean(),
  idempotencyKey: z.string().trim().min(8).max(160),
})

export type CardReadingLikeTargetInput = z.input<typeof targetSchema>
export type SetCardReadingLikeInput = z.input<typeof setSchema>

export type CardReadingLikeServiceDependencies = {
  repository: CardReadingLikeRepository
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  now?: () => Date
}

export type CardReadingLikeService = {
  get(input: CardReadingLikeTargetInput): Promise<CardReadingLikeState>
  /** Likes or unlikes one card reading for the learner (ADR 0097). */
  set(input: SetCardReadingLikeInput): Promise<CardReadingLikeState>
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new CardReadingLikeError('请检查点赞请求', 'INVALID_INPUT', {
      fields: parsed.error.issues.map((issue) => issue.path.join('.')),
    })
  }
  return parsed.data
}

export function createCardReadingLikeService(
  dependencies: CardReadingLikeServiceDependencies,
): CardReadingLikeService {
  const now = dependencies.now ?? (() => new Date())
  return {
    async get(rawInput) {
      const input = parse(targetSchema, rawInput)
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      return dependencies.repository.getState(input)
    },
    async set(rawInput) {
      const input = parse(setSchema, rawInput)
      await dependencies.learnerIdentity.requireCapability(input.accountId, 'ordinaryAccess')
      return dependencies.repository.setLiked({
        ...input,
        requestHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
        at: now(),
      })
    },
  }
}
