import type { ReleaseContentSnapshot } from '@/modules/content/release/contracts'
import type { RevokedReleaseReadOnlyWord } from '@/modules/content/release/learning-reader'
import type { AccountLevel } from '@/modules/learning-rewards/buddy-progression'
import type { DailyRewardProgress, FixedRewardOutcome } from '@/modules/learning-rewards/repository'

export const trainingSessionStatuses = ['inProgress', 'completed', 'superseded', 'revoked'] as const
export type TrainingSessionStatus = (typeof trainingSessionStatuses)[number]
export const trainingSessionPurposes = ['practice', 'review'] as const
export type TrainingSessionPurpose = (typeof trainingSessionPurposes)[number]
export const trainingQuestionStates = [
  'pending',
  'answeredCorrect',
  'answeredIncorrect',
  'revealed',
] as const
export type TrainingQuestionState = (typeof trainingQuestionStates)[number]

export type TrainingQuestionSummary = {
  questionId: string
  position: number
  state: TrainingQuestionState
  selectedAnswer: { selectedOptionId?: string; value?: boolean } | null
  correct: boolean | null
  handledAt: Date | null
  deferredAt: Date | null
}

export type TrainingSession = {
  id: string
  accountId: string
  environment: 'local' | 'test' | 'staging' | 'production'
  wordbookId: string
  wordId: string
  releaseId: string
  releaseItemId: string
  revisionId: string
  snapshotSchemaVersion: ReleaseContentSnapshot['schemaVersion']
  snapshotHash: string
  purpose: TrainingSessionPurpose
  status: TrainingSessionStatus
  version: number
  questionCount: number
  questions: TrainingQuestionSummary[]
  createdAt: Date
  updatedAt: Date
}

export type FrozenTrainingSession = TrainingSession & {
  contentSnapshot: ReleaseContentSnapshot
}

export type CreateOrResumeTrainingSessionResult = {
  session: TrainingSession
  frozenSession: FrozenTrainingSession
  created: boolean
}
export type AppendTrainingEventResult = {
  session: TrainingSession
  frozenSession: FrozenTrainingSession
  acceptedEvent: 'answer' | 'reveal' | 'skip'
  completed: boolean
  idempotent: boolean
  reward: FixedRewardOutcome & {
    level: AccountLevel
    sessionLevelUp: { from: number; to: number } | null
    sessionXpGranted: number
    xpTotal: number
    pointsBalance: number
    goalPlan?: Awaited<
      ReturnType<typeof import('@/modules/learning-rewards/goal-plan-repository').readGoalPlan>
    >
    goalPlanAchievedByEvent?: boolean
    daily: DailyRewardProgress
  }
}

export type WordLearningState = {
  wordbookId: string
  wordId: string
  revisionId: string
  inProgressSession: TrainingSession | null
  completed: boolean
  needsReviewCount: number
  nextPurpose: TrainingSessionPurpose
  contentUpdated: boolean
}

export type WordbookProgress = {
  wordbookId: string
  availability: 'available' | 'revoked' | 'unavailable'
  totalWordCount: number
  completedWordCount: number
  inProgressWordCount: number
  needsReviewCount: number
  lastLearnedAt: Date | null
}

/** Account history in one Wordbook across every Release it has had. */
export type WordbookLearningTotals = {
  firstLearnedAt: Date | null
  totalHandledQuestionCount: number
}

export type Bookmark = {
  wordId: string
  lemma: string
  contextWordbookId: string
  contextAvailable: boolean
  availableContexts: Array<{
    wordbookId: string
    wordbookName: string
    releaseId: string
    releaseItemId: string
  }>
  createdAt: Date
  updatedAt: Date
}

export type SevenDayNewWordStatistics = {
  timezone: string
  totalNewWordCount: number
  totalHandledQuestionCount: number
  goalReachedDayCount: number
  days: Array<{
    date: string
    newWordCount: number
    handledQuestionCount: number
    goalReached: boolean | null
  }>
}

export type RevokedWordbookTombstone = {
  wordbookId: string
  name: string
  availability: 'revoked'
  progress: Omit<WordbookProgress, 'availability'>
  words: RevokedReleaseReadOnlyWord[]
  learnedWords: Array<{ wordId: string; lemma: string }>
}

export type AvailableLearningStateWordbook = {
  wordbookId: string
  name: string
  availability: 'available'
  progress: Omit<WordbookProgress, 'availability'>
}

export type LearningState = {
  currentWordbook: {
    wordbookId: string
    name: string
    availability: 'available' | 'revoked'
    hasLearningHistory: boolean
  } | null
  resumableSessions: TrainingSession[]
  wordbooks: Array<AvailableLearningStateWordbook | RevokedWordbookTombstone>
  lastLearnedAt: Date | null
}

export interface LearningFactsService {
  createOrResumeTrainingSession(input: unknown): Promise<CreateOrResumeTrainingSessionResult>
  getTrainingSession(input: unknown): Promise<FrozenTrainingSession>
  appendTrainingEvent(input: unknown): Promise<AppendTrainingEventResult>
  getLearningState(input: unknown): Promise<LearningState>
  getWordLearningState(input: unknown): Promise<WordLearningState>
  getWordbookProgress(input: unknown): Promise<WordbookProgress>
  getWordbookLearningTotals(input: unknown): Promise<Map<string, WordbookLearningTotals>>
  setBookmark(input: unknown): Promise<Bookmark>
  removeBookmark(input: unknown): Promise<{ removed: boolean }>
  listBookmarks(input: unknown): Promise<Bookmark[]>
  setCurrentWordbook(input: unknown): Promise<{ wordbookId: string | null }>
  getCurrentWordbook(input: unknown): Promise<{
    wordbookId: string
    name: string
    availability: 'available' | 'revoked'
    hasLearningHistory: boolean
  } | null>
  getSevenDayNewWordStatistics(input: unknown): Promise<SevenDayNewWordStatistics>
  getRevokedWordbookTombstone(input: unknown): Promise<RevokedWordbookTombstone | null>
}
