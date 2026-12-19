import type { WordbookCoverPresetKey } from '@/modules/content/wordbook-cover-presets'

export type DateRange = { from: string; to: string; timeZone: string; start: Date; end: Date }
export type OverviewBlock<T> = { status: 'ready'; data: T; asOf: string } | { status: 'error' }
export type Stock = {
  words: number
  drafts: number
  review: number
  published: number
  accounts?: number
}
export type Totals = { tasks: number; modelVersions?: number; audioTasks?: number }
/** Grades of the latest Revision with content in each content line (ADR 0092). */
export type QualitySummary = {
  grades: Record<'A' | 'B' | 'C' | 'D' | 'F', number>
  unrated: number
  /** D and F together. */
  low: number
  total: number
}
/** Learner question reports awaiting disposition (ADR 0094). */
export type FeedbackSummary = { open: number; recent: number }
export type TaskSummary = {
  failed: number
  pending: number
  running: number
  items: Array<{
    id: string
    title: string
    purpose: string
    failed: number
    pending: number
    running: number
  }>
}
export type LearningTrend = {
  learners: number
  registrations: number
  points: Array<{ date: string; learners: number; registrations: number }>
}
export type BookUsage = {
  total: number
  page: number
  items: Array<{ id: string; name: string; purpose: string; learners: number }>
}
/**
 * New accounts by first-touch acquisition source with D1 / D7 retention (ADR 0103). Retention
 * counts only accounts whose day 1 / day 7 has already started; a retained account has a
 * practice day on exactly that business day.
 */
export type AcquisitionSummary = {
  items: Array<{
    scene: number | null
    channel: string | null
    /** Whether a single-question challenge link brought these accounts. */
    challenge: boolean
    accounts: number
    d1Eligible: number
    d1Retained: number
    d7Eligible: number
    d7Retained: number
  }>
  /** Challenges shared in the range: aggregate counters and the new accounts they brought. */
  challenges: {
    shares: number
    opens: number
    answers: number
    correct: number
    newAccounts: number
  }
}
export type BookUsageFilter = { query: string; sort: 'people' | 'name'; page: number }
export type PublishingSummary = {
  total: number
  items: Array<{
    id: string
    name: string
    version: number | null
    purpose: string
    coverPresetKey: WordbookCoverPresetKey
    add: number
    update: number
    remove: number
  }>
}
export type ModelOverview = {
  versions: number
  calls: number
  succeeded: number
  failed: number
  running: number
  cancelled: number
  unknown: number
  inputTokens: number
  outputTokens: number
  missingTokens: number
  missingCost: number
  costs: Array<{ currency: string; source: string; micros: number; calls: number }>
  points: Array<{ date: string; versions: number }>
  purposes: Array<{ id: string; name: string; versions: number }>
  audio: { submitted: number; failed: number }
}
export type AudioCurrent = { pending: number; running: number }
