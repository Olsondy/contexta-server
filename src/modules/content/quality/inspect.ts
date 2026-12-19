import {
  type ContentModule,
  contentModuleSchema,
} from '@/modules/content/generation/content-modules/registry'
import { contentStandardRegistry } from '@/modules/content/generation/content-standards/registry'
import { containsCompleteTerm, unsafeContentErrors } from '@/modules/content/generation/validation'
import { revisionContentHash } from '@/modules/content/revision-content-hash'
import {
  QUALITY_RULESET_VERSION,
  type QualityDimension,
  type QualityInspectionInput,
  type QualityLocator,
  type QualityReport,
} from './contracts'
import { type FindingDraft, type QualityRuleId, toFinding } from './rule-catalog'
import { analysisRules } from './rules/analysis'
import { buildRuleContext, type NotApplicable, type QualityRuleContext } from './rules/context'
import { exerciseRules } from './rules/exercise'
import { languageRules } from './rules/language'
import { lexicalRules } from './rules/lexical'
import { pronunciationRules } from './rules/pronunciation'
import { readingRules } from './rules/reading'
import { relatedRules } from './rules/related'
import { scoreFindings } from './scoring'

const moduleDimension: Record<ContentModule['moduleType'], QualityDimension> = {
  pronunciation: 'pronunciation',
  lexical: 'lexical',
  'learning-priority': 'lexical',
  morphology: 'lexical',
  'memory-strategy': 'lexical',
  'anchor-reading': 'reading',
  'practice-set': 'exercise',
  'deep-analysis': 'analysis',
  'related-vocabulary': 'related',
}

/** Content-standard issue codes that describe analysis quality rather than a broken package. */
const standardCodeRules: Record<string, QualityRuleId | null> = {
  EVIDENCE_REF_INVALID: 'AN-EVIDENCE-NOT-FOUND',
  CORRECT_OPTION_ANALYSIS_INVALID: 'AN-ANSWER-MISMATCH',
  DISTRACTOR_ANALYSIS_INVALID: 'AN-DISTRACTOR-REF',
  OPTION_ANALYSIS_COVERAGE_INVALID: 'AN-OPTION-COVERAGE',
  TRUE_FALSE_ANALYSIS_INVALID: 'AN-OPTION-COVERAGE',
  TARGET_TEXT_NOT_FOUND: 'GATE-TARGET',
  // The reading rules report word-count drift with a tolerance instead of exact equality.
  WORD_COUNT_INVALID: null,
}

function locatorFromStandardPath(path: string, context: QualityRuleContext): QualityLocator {
  const moduleKey = path.split('.payload')[0]
  const analysisIndex = path.match(/questionAnalyses\[(\d+)\]/u)?.[1]
  const questionIndex = path.match(/questions\[(\d+)\]/u)?.[1]
  const questionKey =
    analysisIndex !== undefined
      ? context.analysis?.payload.questionAnalyses[Number(analysisIndex)]?.questionKey
      : questionIndex !== undefined
        ? context.practice?.payload.questions[Number(questionIndex)]?.questionKey
        : undefined
  return { moduleKey, questionKey, field: path }
}

function standardFindings(
  standardVersion: string,
  modules: readonly ContentModule[],
  context: QualityRuleContext,
): FindingDraft[] {
  const standard = contentStandardRegistry[standardVersion as keyof typeof contentStandardRegistry]
  const result = standard.validate(modules)
  if (result.success) return []
  return result.issues.flatMap((issue): FindingDraft[] => {
    const mapped = issue.code in standardCodeRules ? standardCodeRules[issue.code] : 'GATE-REF'
    if (mapped === null || mapped === undefined) return []
    return [
      {
        ruleId: mapped,
        locator: locatorFromStandardPath(issue.path, context),
        evidence: issue.code,
        messageZh: issue.messageZh,
      },
    ]
  })
}

function exampleTargetFindings(context: QualityRuleContext): FindingDraft[] {
  const module = context.lexical
  if (!module) return []
  return module.payload.senses.flatMap((sense) =>
    sense.examples.flatMap((example): FindingDraft[] =>
      containsCompleteTerm(example.sentence, example.targetText)
        ? []
        : [
            {
              ruleId: 'GATE-TARGET',
              locator: {
                moduleKey: module.moduleKey,
                senseKey: sense.senseKey,
                exampleKey: example.exampleKey,
                field: 'sentence',
              },
              evidence: example.sentence,
              messageZh: `例句不包含声明的目标词 ${example.targetText}`,
            },
          ],
    ),
  )
}

/** Copyright claims and injection commands block; decision wording is surfaced for review instead. */
const blockingSafetyCodes = new Set(['COPYRIGHT_FORBIDDEN', 'PROMPT_INJECTION_OUTPUT'])

// Decision wording patterns also match ordinary Chinese such as “通过…内容”, so they stay heuristic.
function safetyRule(code: string, repairable: boolean): QualityRuleId {
  if (blockingSafetyCodes.has(code) && !repairable) return 'GATE-SAFETY'
  return code === 'UNSUPPORTED_EXAM_FACT' ? 'SAFE-EXAM-FACT' : 'SAFE-WORDING'
}

function safetyFindings(modules: readonly ContentModule[]): FindingDraft[] {
  return modules.flatMap((module) =>
    unsafeContentErrors(module.payload).map(
      (error): FindingDraft => ({
        ruleId: safetyRule(error.code, error.repairable),
        dimension: moduleDimension[module.moduleType],
        locator: { moduleKey: module.moduleKey, field: error.path },
        evidence: error.code,
        messageZh: error.message,
      }),
    ),
  )
}

function gateOnly(input: QualityInspectionInput, draft: FindingDraft): QualityReport {
  const findings = [toFinding(draft)]
  return {
    rulesetVersion: QUALITY_RULESET_VERSION,
    revisionId: input.revisionId,
    contentHash: input.storedContentHash,
    ...scoreFindings(findings, []),
    findings,
    notApplicableRules: [],
    statistics: null,
  }
}

/** Pure, deterministic quality inspection of one Revision snapshot. */
export function inspectContentQuality(input: QualityInspectionInput): QualityReport {
  const { contentStandardKey, contentStandardVersion } = input
  if (
    !contentStandardKey ||
    !contentStandardVersion ||
    !(contentStandardVersion in contentStandardRegistry)
  ) {
    return gateOnly(input, {
      ruleId: 'GATE-SCHEMA',
      locator: {},
      evidence: String(contentStandardVersion),
      messageZh: '内容标准缺失或未注册，无法检查',
    })
  }

  const modules: ContentModule[] = []
  for (const [index, raw] of input.modules.entries()) {
    const parsed = contentModuleSchema.safeParse(raw)
    if (!parsed.success) {
      return gateOnly(input, {
        ruleId: 'GATE-SCHEMA',
        locator: { field: `modules[${index}]` },
        evidence: parsed.error.issues[0]?.message ?? '',
        messageZh: '内容模块无法按当前 Schema 解析',
      })
    }
    modules.push(parsed.data)
  }

  const context = buildRuleContext(input.lemma, modules, input.requirements)
  const drafts: FindingDraft[] = []
  const notApplicable: NotApplicable[] = []

  const computedHash = revisionContentHash(
    { standardKey: contentStandardKey, standardVersion: contentStandardVersion },
    modules,
  )
  if (input.storedContentHash !== computedHash) {
    drafts.push({
      ruleId: 'GATE-HASH',
      locator: {},
      evidence: input.storedContentHash ?? 'null',
      messageZh: '保存的内容 hash 与模块不一致，内容可能被绕过编辑流程修改',
    })
  }
  drafts.push(
    ...standardFindings(contentStandardVersion, modules, context),
    ...exampleTargetFindings(context),
    ...safetyFindings(modules),
    ...languageRules(context),
    ...pronunciationRules(context),
    ...analysisRules(context),
    ...relatedRules(context),
  )
  for (const output of [lexicalRules(context), readingRules(context)]) {
    drafts.push(...output.findings)
    notApplicable.push(...output.notApplicable)
  }
  const exercise = exerciseRules(context)
  drafts.push(...exercise.findings)
  notApplicable.push(...exercise.notApplicable)

  const findings = drafts.map(toFinding)
  const evaluated = [
    ...new Set(
      modules
        .filter((module) => module.moduleType !== 'learning-priority')
        .map((module) => moduleDimension[module.moduleType]),
    ),
  ]
  return {
    rulesetVersion: QUALITY_RULESET_VERSION,
    revisionId: input.revisionId,
    contentHash: computedHash,
    ...scoreFindings(findings, evaluated),
    findings,
    notApplicableRules: notApplicable,
    statistics: exercise.statistics,
  }
}
