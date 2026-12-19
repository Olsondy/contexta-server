import type { QualityAction, QualityFinding, QualityGrade, QualitySeverity } from './contracts'
import { QUALITY_RULESET_VERSION } from './contracts'
import { qualityRuleCatalog } from './rule-catalog'

export type QualityScope = {
  wordId: string
  lemma: string
  revisionId: string
  revisionNumber: number
  purposeId: string
  purposeName: string
  themeId: string
  themeName: string
}
export type QualityTarget = {
  id: string
  label: string
  tab: 'reading' | 'questions'
  questionKey?: string
}
export type ReportFinding = Omit<QualityFinding, 'penalty'> & {
  index: number
  title: string
  suggestion: string
  target: QualityTarget | null
}
export type QualityReportView = {
  scope: QualityScope
  contentHash: string | null
  status: 'ready' | 'stale' | 'unrated'
  report: {
    id: string
    rulesetVersion: string
    createdAt: string
    grade: QualityGrade
    action: QualityAction
    findings: ReportFinding[]
  } | null
  contentChanged: boolean
  rulesChanged: boolean
}
export type QualityReportResult = QualityReportView | { status: 'error' }

export const severityLabel: Record<QualitySeverity, string> = {
  blocker: '阻断',
  major: '重大',
  minor: '轻微',
  hint: '提示',
}
const severityOrder: Record<QualitySeverity, number> = { blocker: 0, major: 1, minor: 2, hint: 3 }

/** Scope locators to visible sections. Never guess a question or a field absent from the locator. */
export function qualityTarget(finding: QualityFinding): QualityTarget | null {
  const { locator, dimension } = finding
  const q = locator.questionKey
  if (q) {
    const part =
      dimension === 'analysis'
        ? locator.field?.startsWith('distractorComparison')
          ? 'comparison'
          : 'analysis'
        : locator.field === 'context'
          ? 'context'
          : locator.field === 'prompt' || locator.field === 'statement'
            ? 'prompt'
            : 'options'
    return {
      id: `question:${q}:${part}`,
      label: `题目 · ${part === 'analysis' ? '答案与解析' : part === 'comparison' ? '干扰项对比' : part === 'context' ? '题目语境' : part === 'prompt' ? '题干' : '选项'}`,
      tab: 'questions',
      questionKey: q,
    }
  }
  if (dimension === 'pronunciation') return { id: 'pronunciation', label: '发音', tab: 'reading' }
  if (dimension === 'lexical')
    return {
      id: locator.senseKey ? `sense:${locator.senseKey}` : 'lexical',
      label: '词义与例句',
      tab: 'reading',
    }
  if (dimension === 'related') return { id: 'related', label: '相关词汇', tab: 'reading' }
  if (dimension === 'reading') return { id: 'reading', label: '词卡阅读', tab: 'reading' }
  if (dimension === 'exercise' && locator.field === 'questions')
    return { id: 'question-index', label: '题目索引', tab: 'questions' }
  return null
}

function suggestion(finding: QualityFinding): string {
  if (finding.ruleId === 'AN-ANSWER-LETTER' || finding.ruleId === 'AN-ANSWER-MISMATCH')
    return '对照语境与选项确认正确答案，统一答案和解析中的引用，再检查新报告。'
  if (finding.ruleId.startsWith('GATE-'))
    return '检查内容结构与引用，修复所列问题后再核对报告；无法修复时重新生成。'
  const byDimension = {
    pronunciation: '核对所列音标与口音，修正发音字段后再检查报告。',
    lexical: '对照词义与例句核实所列问题，修改对应字段后再检查报告。',
    reading: '对照阅读原文、译文与方案要求核实问题，修改对应内容后再检查报告。',
    exercise: '核对题干、选项、答案与语境；调整选项时同步核对答案和解析引用。',
    analysis: '对照题目原文核实答案、证据与选项解析，修正不一致之处。',
    related: '核对相关词及其关系分类，修正重复、冲突或不合适的词条。',
    gate: '先核实原文和问题说明，再修改内容并检查新报告。',
  }
  return byDimension[finding.dimension]
}

export function presentQualityReport(
  scope: QualityScope,
  currentHash: string | null,
  stored: {
    id: string
    contentHash: string
    rulesetVersion: string
    createdAt: Date
    grade: QualityGrade
    action: QualityAction
    findings: QualityFinding[]
  } | null,
): QualityReportView {
  const contentChanged = Boolean(stored && stored.contentHash !== currentHash)
  const rulesChanged = Boolean(stored && stored.rulesetVersion !== QUALITY_RULESET_VERSION)
  return {
    scope,
    contentHash: currentHash,
    status: !stored ? 'unrated' : contentChanged || rulesChanged ? 'stale' : 'ready',
    contentChanged,
    rulesChanged,
    report: stored
      ? {
          id: stored.id,
          rulesetVersion: stored.rulesetVersion,
          createdAt: stored.createdAt.toISOString(),
          grade: stored.grade,
          action: stored.action,
          findings: stored.findings
            .map((finding, index) => ({
              ruleId: finding.ruleId,
              dimension: finding.dimension,
              kind: finding.kind,
              severity: finding.severity,
              locator: finding.locator,
              evidence: finding.evidence,
              messageZh: finding.messageZh,
              index,
              title:
                qualityRuleCatalog[finding.ruleId as keyof typeof qualityRuleCatalog]?.titleZh ??
                finding.messageZh,
              suggestion: suggestion(finding),
              target: contentChanged || rulesChanged ? null : qualityTarget(finding),
            }))
            .sort(
              (a, b) => severityOrder[a.severity] - severityOrder[b.severity] || a.index - b.index,
            ),
        }
      : null,
  }
}

/** A concurrent edit may make a freshly read report newer than the text already on the page. */
export function bindQualityReport(
  view: QualityReportResult,
  renderedHash?: string,
): QualityReportResult {
  if (view.status !== 'ready' || renderedHash === undefined || view.contentHash === renderedHash)
    return view
  return {
    ...view,
    status: 'stale',
    contentChanged: true,
    report: view.report
      ? { ...view.report, findings: view.report.findings.map((f) => ({ ...f, target: null })) }
      : null,
  }
}

export function reportSummary(view: QualityReportResult): string {
  if (view.status === 'error') return '暂时无法读取质检报告'
  if (view.status === 'unrated') return '内容已生成，等待首次评级'
  if (view.status === 'stale')
    return view.contentChanged ? '内容已更新，等待重算' : '规则已更新，等待重算'
  const findings = view.report?.findings ?? []
  const blockers = findings.filter((f) => f.severity === 'blocker').length
  const majors = findings.filter((f) => f.severity === 'major').length
  if (blockers) return `${blockers} 项阻断问题，需先修复`
  if (majors) return `${majors} 项重大问题，需核实原文`
  return findings.length ? `${findings.length} 项发现，建议复核` : '未发现规则问题，建议抽查'
}

export function downgradeReason(view: QualityReportView): string {
  const report = view.report
  if (!report) return '评级完成后，可查看问题与建议。'
  if (report.grade === 'F') return '命中阻断问题，需先修复内容结构、安全或引用问题。'
  if (
    report.grade === 'C' &&
    report.findings.some((f) => f.severity === 'major' && f.kind === 'determinate')
  )
    return '命中确定性重大问题，等级最高为 C。请先核实所列问题。'
  if (
    report.grade === 'B' &&
    report.findings.some((f) => f.severity === 'major' && f.kind === 'heuristic')
  )
    return '命中启发式重大问题，等级最高为 B。需结合原文快速复核。'
  if (report.grade === 'A') return '已检查的规则未发现需要降级的问题，仍需按人工审核流程抽查。'
  return '等级综合反映所列问题的严重度与分布，请按建议动作核实原文。'
}

/** Only these local list pages can be preserved when navigating from a quality report. */
export function qualityReportReturnHref(returnTo?: string): string | undefined {
  return ['/dashboard/words', '/dashboard/tasks'].some(
    (path) => returnTo === path || returnTo?.startsWith(`${path}?`),
  )
    ? returnTo
    : undefined
}

/** All parameters are built here; no external return destination or old snapshot can locate content. */
export function qualityEvidenceHref(
  view: QualityReportView,
  finding: ReportFinding,
  returnTo?: string,
) {
  if (view.status !== 'ready' || !view.report || !finding.target) return null
  const scope = view.scope
  const params = new URLSearchParams({
    purpose: scope.purposeId,
    theme: scope.themeId,
    revision: scope.revisionId,
    tab: finding.target.tab,
    qualityReport: view.report.id,
    qualityFinding: String(finding.index),
  })
  if (finding.target.questionKey) params.set('question', finding.target.questionKey)
  const returnHref = qualityReportReturnHref(returnTo)
  if (returnHref) params.set('returnTo', returnHref)
  return `/dashboard/words/${scope.wordId}?${params}#quality-evidence`
}
