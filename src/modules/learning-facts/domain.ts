import { createHash } from 'node:crypto'
import type { ReleaseSnapshotQuestion } from '@/modules/content/release/contracts'

export type LearningFactsErrorCode =
  | 'INVALID_INPUT'
  | 'ACCOUNT_UNAVAILABLE'
  | 'RELEASE_CHANGED'
  | 'RELEASE_REVOKED'
  | 'CONTENT_UNAVAILABLE'
  | 'CONTENT_UPDATED'
  | 'NO_TRAINING_QUESTIONS'
  | 'NO_REVIEW_QUESTIONS'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_TERMINAL'
  | 'PRACTICE_CLOCK_CONFLICT'
  | 'QUESTION_NOT_FOUND'
  | 'QUESTION_ALREADY_ANSWERED'
  | 'SESSION_VERSION_CONFLICT'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'CLIENT_EVENT_ID_CONFLICT'
  | 'WORD_NOT_AVAILABLE_IN_CONTEXT'
  | 'WORDBOOK_UNAVAILABLE'
  | 'INSUFFICIENT_POINTS'
  | 'BUDDY_NOT_AVAILABLE'
  | 'BUDDY_ALREADY_OWNED'
  | 'BUDDY_NOT_OWNED'
  | 'BUDDY_FORM_NOT_AVAILABLE'
  | 'BUDDY_FORM_LOCKED'

export class LearningFactsError extends Error {
  constructor(
    message: string,
    readonly code: LearningFactsErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'LearningFactsError'
  }
}

export type SubmittedAnswer = { selectedOptionId: string } | { value: boolean }

export function evaluateAnswer(
  question: ReleaseSnapshotQuestion,
  answer: SubmittedAnswer,
): boolean {
  if (question.type === 'single_choice' && 'selectedOptionId' in answer) {
    return question.answerOptionId === answer.selectedOptionId
  }
  if (question.type === 'true_false' && 'value' in answer) return question.answer === answer.value
  throw new LearningFactsError('答案类型与题目不匹配', 'INVALID_INPUT')
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
