import type { LearningPriorityLevel } from '@/modules/content/learning-priority/domain'

/** The word-list reference level, labelled “建议”. */
export type SuggestionView = { level: LearningPriorityLevel; basisLabel: string }

/** What the Word registry's priority column shows for one row (ADR 0096). */
export type PriorityCellView =
  | { kind: 'unassigned' }
  | {
      kind: 'single'
      level: LearningPriorityLevel | null
      reasonZh: string | null
      suggestion: SuggestionView | null
    }
  | {
      kind: 'summary'
      total: number
      set: number
      counts: Record<LearningPriorityLevel, number>
      /** Set scopes whose value differs from the suggestion. */
      differs: number
    }

/** “按建议填写未设置” for the registry's current filter result over all pages. */
export type SuggestionFillView = {
  pairCount: number
  wordCount: number
  byLevel: Record<LearningPriorityLevel, number>
  noSuggestionCount: number
  /** The filter the server recomputes the targets from. */
  filter: {
    q: string
    archived: string
    purpose: string
    theme: string
    priority: string
    from: string
    to: string
  }
}

/** Set, with a suggestion, and not the suggested level. */
export function differsFromSuggestion(
  level: LearningPriorityLevel | null,
  suggestion: SuggestionView | null,
): boolean {
  return Boolean(level && suggestion && suggestion.level !== level)
}

/** The one exact scope selected by the 用途 and 主题 filters. */
export type PriorityScopeView = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  wordbookNames: string[]
}

export type PrioritySheetScopeView = {
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
  wordbookNames: string[]
  level: LearningPriorityLevel | null
  reasonZh: string | null
  updatedByName: string | null
  updatedAt: string | null
}

export type PrioritySheetView = {
  word: { id: string; lemma: string; archived: boolean }
  /** The same for every scope: the rule does not depend on purpose or theme. */
  suggestion: SuggestionView | null
  scopes: PrioritySheetScopeView[]
}
