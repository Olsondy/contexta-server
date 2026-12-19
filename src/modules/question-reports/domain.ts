/** Problem categories a learner can choose when reporting a practice question (ADR 0094). */
export const questionReportCategories = [
  'answer_wrong',
  'question_problem',
  'explanation_unclear',
  'translation_wrong',
  'audio_problem',
  'other',
] as const
export type QuestionReportCategory = (typeof questionReportCategories)[number]

export const questionReportCategoryLabels: Record<QuestionReportCategory, string> = {
  answer_wrong: '答案有误',
  question_problem: '原文、题目或选项有问题',
  explanation_unclear: '解析看不懂',
  translation_wrong: '翻译有误',
  audio_problem: '发音或音频有问题',
  other: '其他',
}

export const questionReportStatuses = ['open', 'confirmed', 'dismissed'] as const
export type QuestionReportStatus = (typeof questionReportStatuses)[number]

/** New reports one account may submit per business day. */
export const questionReportDailyLimit = 30
export const questionReportNoteMaxLength = 200

export type QuestionReportErrorCode =
  | 'INVALID_INPUT'
  | 'QUESTION_NOT_FOUND'
  | 'REPORT_LIMIT_REACHED'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'REPORT_NOT_FOUND'
  | 'REPORT_ALREADY_DISPOSED'
  | 'INSUFFICIENT_PERMISSION'

export class QuestionReportError extends Error {
  constructor(
    message: string,
    readonly code: QuestionReportErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'QuestionReportError'
  }
}

/** Trimmed note, or null when the learner left it empty. */
export function normalizeReportNote(note: string | null | undefined): string | null {
  const trimmed = note?.trim() ?? ''
  return trimmed ? trimmed : null
}
