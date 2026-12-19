import type {
  QualityAction,
  QualityDimension,
  QualityFinding,
  QualityGrade,
  QualitySeverity,
} from './contracts'

export const dimensionWeights: Record<QualityDimension, number> = {
  exercise: 30,
  analysis: 20,
  lexical: 20,
  reading: 10,
  related: 10,
  pronunciation: 10,
}

export const gradeThresholds = { A: 90, B: 75, C: 60 } as const

/** One rule may cost at most twice its single penalty, so a repeated pattern cannot zero a dimension. */
const ruleCapMultiplier = 2
const localEditShare = 0.7
const regenerateExercisesBelow = 50
const regenerateMajorCount = 3

export type QualityScore = {
  score: number | null
  grade: QualityGrade
  action: QualityAction
  dimensionScores: Partial<Record<QualityDimension, number>>
  severityCounts: Record<QualitySeverity, number>
}

function dimensionScore(findings: QualityFinding[]): number {
  const byRule = new Map<string, { total: number; single: number }>()
  for (const finding of findings) {
    const current = byRule.get(finding.ruleId) ?? { total: 0, single: finding.penalty }
    byRule.set(finding.ruleId, { total: current.total + finding.penalty, single: current.single })
  }
  let deducted = 0
  for (const { total, single } of byRule.values()) {
    deducted += Math.min(total, single * ruleCapMultiplier)
  }
  return Math.max(0, 100 - deducted)
}

function locatorKey(finding: QualityFinding): string {
  const { locator } = finding
  const item =
    locator.questionKey ??
    locator.exampleKey ??
    locator.senseKey ??
    locator.paragraphKey ??
    locator.relatedWordKey ??
    ''
  return `${locator.moduleKey ?? ''}|${item}|${locator.field ?? ''}`
}

/** Most of the penalty sits in pronunciation or in one field, so editing beats regenerating. */
function isLocalized(findings: QualityFinding[]): boolean {
  const penalized = findings.filter((finding) => finding.penalty > 0)
  const total = penalized.reduce((sum, finding) => sum + finding.penalty, 0)
  if (total === 0) return false
  const pronunciation = penalized
    .filter((finding) => finding.dimension === 'pronunciation')
    .reduce((sum, finding) => sum + finding.penalty, 0)
  if (pronunciation / total >= localEditShare) return true
  const byLocator = new Map<string, number>()
  for (const finding of penalized) {
    const key = locatorKey(finding)
    byLocator.set(key, (byLocator.get(key) ?? 0) + finding.penalty)
  }
  return Math.max(...byLocator.values()) / total >= localEditShare
}

export function scoreFindings(
  findings: QualityFinding[],
  evaluatedDimensions: readonly QualityDimension[],
): QualityScore {
  const severityCounts: Record<QualitySeverity, number> = {
    blocker: 0,
    major: 0,
    minor: 0,
    hint: 0,
  }
  for (const finding of findings) severityCounts[finding.severity] += 1

  if (severityCounts.blocker > 0) {
    return { score: null, grade: 'F', action: 'must_fix', dimensionScores: {}, severityCounts }
  }

  const dimensionScores: Partial<Record<QualityDimension, number>> = {}
  let weighted = 0
  let weightTotal = 0
  for (const dimension of evaluatedDimensions) {
    const value = dimensionScore(findings.filter((finding) => finding.dimension === dimension))
    dimensionScores[dimension] = value
    weighted += value * dimensionWeights[dimension]
    weightTotal += dimensionWeights[dimension]
  }
  const score = weightTotal === 0 ? 0 : Math.round(weighted / weightTotal)

  const determinateMajors = findings.filter(
    (finding) => finding.severity === 'major' && finding.kind === 'determinate',
  )
  const coreDeterminateMajors = determinateMajors.filter(
    (finding) => finding.dimension === 'exercise' || finding.dimension === 'analysis',
  ).length
  const anyMajor = severityCounts.major > 0

  let grade: QualityGrade
  if (score < gradeThresholds.C || coreDeterminateMajors >= regenerateMajorCount) grade = 'D'
  else if (score < gradeThresholds.B || determinateMajors.length > 0) grade = 'C'
  else if (score < gradeThresholds.A || anyMajor) grade = 'B'
  else grade = 'A'

  let action: QualityAction
  if (grade === 'A') action = 'sample_review'
  else if (grade === 'B') action = 'quick_review'
  else if (isLocalized(findings)) action = 'local_edit'
  else if ((dimensionScores.exercise ?? 100) < regenerateExercisesBelow) {
    action = 'regenerate_exercises'
  } else action = grade === 'D' ? 'regenerate' : 'item_review'

  return { score, grade, action, dimensionScores, severityCounts }
}
