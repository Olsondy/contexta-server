import { assembleQuestionContent } from '@/modules/client-api/content-assembler'
import { clientContentSchemaVersion } from '@/modules/client-api/contracts/common'
import { revokedWordSummaryV1Schema } from '@/modules/client-api/contracts/content'
import {
  learningStateResponseV1Schema,
  trainingSessionSummaryV1Schema,
  trainingSessionV1Schema,
} from '@/modules/client-api/contracts/learning'
import type { RevokedReleaseReadOnlyWord } from '@/modules/content/release/learning-reader'
import type {
  FrozenTrainingSession,
  LearningState,
  TrainingSession,
} from '@/modules/learning-facts/contracts'
import type { SessionXpPreviews } from '@/modules/learning-rewards/xp-preview'

const publicPartsOfSpeech = new Set([
  'noun',
  'verb',
  'adjective',
  'adverb',
  'preposition',
  'conjunction',
  'pronoun',
  'interjection',
])

function needsReview(question: TrainingSession['questions'][number]) {
  return (
    question.state === 'answeredIncorrect' ||
    question.state === 'revealed' ||
    question.deferredAt !== null
  )
}

function iso(value: Date | null) {
  return value?.toISOString() ?? null
}

export function assembleTrainingSessionSummary(session: TrainingSession) {
  return trainingSessionSummaryV1Schema.parse({
    sessionId: session.id,
    version: session.version,
    status: session.status,
    purpose: session.purpose,
    wordbookId: session.wordbookId,
    releaseId: session.releaseId,
    releaseItemId: session.releaseItemId,
    wordId: session.wordId,
    questionCount: session.questionCount,
    handledQuestionCount: session.questions.filter((question) => question.state !== 'pending')
      .length,
    needsReviewCount: session.questions.filter(needsReview).length,
    lastActivityAt: session.updatedAt.toISOString(),
  })
}

export function assembleTrainingSession(
  session: FrozenTrainingSession,
  previews: SessionXpPreviews,
) {
  const questionsById = new Map(
    session.contentSnapshot.questions.map((question) => [question.questionId, question]),
  )
  const questions = [...session.questions]
    .sort((left, right) => left.position - right.position)
    .map((state) => {
      const frozen = questionsById.get(state.questionId)
      if (!frozen) throw new TypeError('Training Session references a missing frozen question')
      const xpPreview = previews.get(state.questionId)
      if (!xpPreview) throw new TypeError('Missing question XP preview')
      const content = assembleQuestionContent(frozen)
      const selectedAnswer =
        content.questionType === 'single-choice.v1'
          ? state.selectedAnswer?.selectedOptionId
            ? { selectedOptionId: state.selectedAnswer.selectedOptionId }
            : null
          : typeof state.selectedAnswer?.value === 'boolean'
            ? { value: state.selectedAnswer.value }
            : null
      return {
        ...content,
        xpPreview,
        state: state.state,
        selectedAnswer,
        correct: state.correct,
        handledAt: iso(state.handledAt),
        deferredAt: iso(state.deferredAt),
        needsReview: needsReview(state),
      }
    })
  return trainingSessionV1Schema.parse({
    clientSchemaVersion: clientContentSchemaVersion,
    sessionId: session.id,
    version: session.version,
    status: session.status,
    purpose: session.purpose,
    wordbookId: session.wordbookId,
    releaseId: session.releaseId,
    releaseItemId: session.releaseItemId,
    wordId: session.wordId,
    questions,
    questionCount: session.questionCount,
    handledQuestionCount: session.questions.filter((question) => question.state !== 'pending')
      .length,
    needsReviewCount: session.questions.filter(needsReview).length,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  })
}

export function assembleRevokedWord(word: RevokedReleaseReadOnlyWord) {
  return revokedWordSummaryV1Schema.parse({
    wordId: word.wordId,
    releaseItemId: word.releaseItemId,
    position: word.position,
    word: word.lemma,
    pronunciation: {
      uk: word.pronunciation.british ?? word.pronunciation.general,
      us: word.pronunciation.american ?? word.pronunciation.general,
    },
    senses: word.senses.map((sense) => ({
      senseId: sense.senseId,
      position: sense.position,
      partOfSpeech: publicPartsOfSpeech.has(sense.partOfSpeech) ? sense.partOfSpeech : 'other',
      definitionZh: sense.definitionZh,
    })),
  })
}

export function assembleLearningState(state: LearningState) {
  return learningStateResponseV1Schema.omit({ requestId: true }).parse({
    currentWordbook: state.currentWordbook,
    resumableSessions: state.resumableSessions.map(assembleTrainingSessionSummary),
    wordbooks: state.wordbooks.map((wordbook) => {
      const { wordbookId: _progressWordbookId, ...progress } = wordbook.progress
      return {
        wordbookId: wordbook.wordbookId,
        name: wordbook.name,
        availability: wordbook.availability,
        progress: { ...progress, lastLearnedAt: iso(progress.lastLearnedAt) },
        ...(wordbook.availability === 'revoked'
          ? { words: wordbook.words.map(assembleRevokedWord) }
          : {}),
      }
    }),
    lastLearnedAt: iso(state.lastLearnedAt),
  })
}
