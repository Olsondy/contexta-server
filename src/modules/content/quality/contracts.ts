import type { PartOfSpeech } from './rule-catalog'

export const QUALITY_RULESET_VERSION = 'quality-ruleset.v6'

export const qualityDimensions = [
  'pronunciation',
  'lexical',
  'reading',
  'exercise',
  'analysis',
  'related',
] as const

export type QualityDimension = (typeof qualityDimensions)[number]
export type QualitySeverity = 'blocker' | 'major' | 'minor' | 'hint'
export type QualityRuleKind = 'determinate' | 'heuristic'
export type QualityGrade = 'A' | 'B' | 'C' | 'D' | 'F'
export type QualityAction =
  | 'sample_review'
  | 'quick_review'
  | 'item_review'
  | 'local_edit'
  | 'regenerate_exercises'
  | 'regenerate'
  | 'must_fix'

export type QualityLocator = {
  moduleKey?: string
  questionKey?: string
  optionKey?: string
  senseKey?: string
  exampleKey?: string
  paragraphKey?: string
  relatedWordKey?: string
  field?: string
}

export type QualityFinding = {
  ruleId: string
  dimension: QualityDimension | 'gate'
  kind: QualityRuleKind
  severity: QualitySeverity
  locator: QualityLocator
  evidence: string
  messageZh: string
  penalty: number
}

/** Frozen requirements that only exist for content produced from an Approved Scheme. */
export type QualityRequirements = {
  questionDistribution?: {
    readingSingleChoice: number
    vocabularySingleChoice: number
    readingTrueFalse: number
    vocabularyTrueFalse: number
  }
  readingLength?: { minWords: number; maxWords: number }
  difficulty?: 'B1' | 'B2' | 'C1'
  senseHintPartsOfSpeech?: PartOfSpeech[]
}

export type QualityInspectionInput = {
  revisionId: string
  lemma: string
  contentStandardKey: string | null
  contentStandardVersion: string | null
  storedContentHash: string | null
  /** Raw module rows; parsing happens inside so a broken package becomes a gate finding. */
  modules: unknown[]
  requirements: QualityRequirements | null
}

export type ExerciseStatistics = {
  singleChoiceCount: number
  answerPositionCounts: Record<string, number>
  correctLongestCount: number
  trueFalseCount: number
  trueCount: number
}

export type QualityReport = {
  rulesetVersion: typeof QUALITY_RULESET_VERSION
  revisionId: string
  contentHash: string | null
  score: number | null
  grade: QualityGrade
  action: QualityAction
  dimensionScores: Partial<Record<QualityDimension, number>>
  findings: QualityFinding[]
  severityCounts: Record<QualitySeverity, number>
  notApplicableRules: Array<{ ruleId: string; reasonZh: string }>
  statistics: ExerciseStatistics | null
}
