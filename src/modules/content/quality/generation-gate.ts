import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type {
  GeneratedContentOutput,
  GenerationInput,
} from '@/modules/content/generation/contracts'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { GenerationValidationError } from '@/modules/content/generation/validation'
import type { QualityLocator } from './contracts'
import type { FindingDraft, QualityRuleId } from './rule-catalog'
import { analysisRules } from './rules/analysis'
import { buildRuleContext } from './rules/context'
import { exerciseRules } from './rules/exercise'
import { languageRules } from './rules/language'
import { relatedRules } from './rules/related'
import { optionLetterReference } from './text'

/**
 * Clear-cut quality rules that also run right after generation (ADR 0092). Their findings join
 * the single repair request; content that still fails is saved as a draft and graded, not dropped.
 * Pronunciation is checked earlier, inside the generation validation itself.
 */
const generationGateRules: ReadonlySet<QualityRuleId> = new Set<QualityRuleId>([
  'AN-TF-CONFLICT',
  'EX-CONTEXT-DUP',
  'EX-OPTION-TARGET',
  'EX-TF-OPEN-QUESTION',
  'EX-TF-QUESTION',
  'LANG-EN-CJK',
  'REL-COLLOCATION-NO-TARGET',
])

const statementInstruction =
  '判断题的 prompt 与 promptZh 都改写为可以判断对错的陈述句，不得提问，并与该题答案和解析保持一致'

const repairInstruction: Partial<Record<QualityRuleId, string>> = {
  'AN-TF-CONFLICT':
    '保留分配的答案，按语境重新核对：把 prompt 与 promptZh 的陈述改到符合该答案，explanationZh 同步改写',
  'EX-CONTEXT-DUP': '为这道题另写独立语境，不得照搬词卡阅读或其他题目的句子',
  'EX-OPTION-TARGET': '词汇题选项不得出现目标词或其变形，改写为不含目标词的释义',
  'EX-TF-OPEN-QUESTION': statementInstruction,
  'EX-TF-QUESTION': statementInstruction,
  'LANG-EN-CJK': '该字段必须用英文书写，中文只写在对应的中文字段',
  'REL-COLLOCATION-NO-TARGET':
    '搭配必须是包含目标词的固定组合；同主题词不是搭配，删除或改为包含目标词的搭配',
}

function outputPath(locator: QualityLocator): string {
  if (locator.relatedWordKey) return `lexical.relatedWords[term=${locator.relatedWordKey}]`
  // These findings are fixed across both stems and the explanation, so the scope is the question.
  if (
    locator.questionKey &&
    (locator.field === 'statement' || locator.field === 'answerExplanationZh')
  ) {
    return `exercise.questions[questionKey=${locator.questionKey}]`
  }
  // Module fields carry an `.en` side; a true/false statement is the generated prompt.
  const field = (locator.field ?? '').replace(/\.en$/u, '').replace(/^statement$/u, 'prompt')
  if (locator.questionKey) {
    return `exercise.questions[questionKey=${locator.questionKey}].${locator.optionKey ? 'options' : field}`
  }
  if (locator.exampleKey) return `lexical.senses[senseKey=${locator.senseKey}].examples`
  if (locator.senseKey) return `lexical.senses[senseKey=${locator.senseKey}].${field}`
  if (locator.paragraphKey) return 'exercise.anchorReading.paragraphs'
  if (field === 'title') return 'exercise.anchorReading.title'
  return field
}

/** Runs the gate rules on the modules a validated output compiles to. */
export function qualityGateErrors(
  lemma: string,
  modules: readonly ContentModule[],
): GenerationValidationError[] {
  const context = buildRuleContext(lemma, modules, null)
  const findings: FindingDraft[] = [
    ...analysisRules(context),
    ...exerciseRules(context).findings,
    ...relatedRules(context),
    ...languageRules(context),
  ]
  return findings
    .filter((finding) => generationGateRules.has(finding.ruleId))
    .map((finding) => ({
      code: 'QUALITY_RULE_VIOLATION' as const,
      path: outputPath(finding.locator),
      message: `${finding.messageZh}；${repairInstruction[finding.ruleId] ?? ''}。原文：${finding.evidence.slice(0, 200)}`,
      repairable: true,
    }))
}

type GeneratedQuestion = GeneratedContentOutput['exercise']['questions'][number]

/** Whether the question's explanation prose names options by letter, so moving them would break it. */
function citesOptionLetters(question: Extract<GeneratedQuestion, { format: 'single_choice' }>) {
  const comparison = question.distractorComparison
  return [
    question.explanationZh,
    question.evidence.explanationZh,
    ...question.optionAnalyses.map((analysis) => analysis.analysisZh),
    comparison.overviewZh,
    comparison.correctPointZh,
    comparison.distractorPointZh,
    comparison.conclusionZh,
  ].some((text) => optionLetterReference(text) !== null)
}

/**
 * Moves each single-choice answer to a planned position so the set uses all four positions
 * evenly, whatever order the model wrote. Keys follow the position, so `a` stays first; every
 * reference to a key is remapped. Deterministic, so a resumed run produces the same order.
 * A question whose prose names options by letter keeps the model's order, so those letters stay
 * true; the prompt asks for prose without letters.
 */
export function balanceAnswerPositions(
  output: GeneratedContentOutput,
  input: GenerationInput,
): GeneratedContentOutput {
  const balanced = structuredClone(output)
  const choices = balanced.exercise.questions.filter(
    (question) => question.format === 'single_choice',
  )
  const seed = stableGenerationHash({
    word: input.word.normalizedLemma,
    questions: choices.map((question) => question.questionKey),
  })
  // A seeded order of the four positions, repeated across the questions.
  const plan = [0, 1, 2, 3].sort(
    (left, right) =>
      Number.parseInt(seed.slice(left * 2, left * 2 + 2), 16) -
        Number.parseInt(seed.slice(right * 2, right * 2 + 2), 16) || left - right,
  )
  for (const [index, question] of choices.entries()) {
    const keysByPosition = question.options.map((option) => option.key)
    const correct = question.options.find((option) => option.key === question.answer)
    if (!correct || question.options.length !== plan.length || citesOptionLetters(question))
      continue
    const others = question.options.filter((option) => option !== correct)
    const target = plan[index % plan.length] ?? 0
    const reordered = [...others.slice(0, target), correct, ...others.slice(target)]
    const rename = new Map(
      reordered.map((option, position) => [option.key, keysByPosition[position] ?? option.key]),
    )
    const key = (value: string) => rename.get(value) ?? value
    question.options = reordered.map((option) => ({ ...option, key: key(option.key) }))
    question.answer = key(question.answer)
    question.explanationAnswerKey = key(question.explanationAnswerKey)
    question.optionAnalyses = question.optionAnalyses.map((analysis) => ({
      ...analysis,
      optionKey: key(analysis.optionKey),
    }))
    question.distractorComparison = {
      ...question.distractorComparison,
      correctOptionKey: key(question.distractorComparison.correctOptionKey),
      distractorOptionKey: key(question.distractorComparison.distractorOptionKey),
    }
  }
  return balanced
}
