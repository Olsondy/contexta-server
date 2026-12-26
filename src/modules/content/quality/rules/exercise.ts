import type { PracticeQuestionV1 } from '@/modules/content/generation/content-modules/practice-set-v1'
import type { ExerciseStatistics } from '../contracts'
import type { FindingDraft } from '../rule-catalog'
import {
  containsTargetForm,
  nearDuplicate,
  normalizedContent,
  sentences,
  statementQuestionForm,
  tokens,
} from '../text'
import type { NotApplicable, QualityRuleContext, RuleOutput } from './context'

type SingleChoice = Extract<PracticeQuestionV1, { questionType: 'single-choice.v1' }>
type TrueFalse = Extract<PracticeQuestionV1, { questionType: 'true-false.v1' }>

const absoluteWords = /\b(?:always|never|all|none|only|every|completely|entirely)\b/iu
const metaOption = /\b(?:all|none|both) of the above\b|以上(?:都|皆|均)/iu
const negativeStem = /\b(?:not|except)\b/iu

function correctOption(question: SingleChoice) {
  return question.options.find((option) => option.optionKey === question.answer.optionKey)
}

/** The correct option is the single longest and clearly longer than the runner-up. */
function correctIsClearlyLongest(question: SingleChoice): boolean {
  const answer = correctOption(question)
  if (!answer) return false
  const lengths = question.options
    .filter((option) => option.optionKey !== answer.optionKey)
    .map((option) => option.text.en.length)
  const runnerUp = Math.max(...lengths)
  return answer.text.en.length > runnerUp * 1.3
}

function correctIsLongest(question: SingleChoice): boolean {
  const answer = correctOption(question)
  if (!answer) return false
  return question.options.every(
    (option) =>
      option.optionKey === answer.optionKey || option.text.en.length < answer.text.en.length,
  )
}

function positionRules(moduleKey: string, choices: SingleChoice[]): FindingDraft[] {
  const positions = choices.flatMap((question) => {
    const answer = correctOption(question)
    return answer ? [answer.position] : []
  })
  if (positions.length < 3) return []
  const counts = new Map<number, number>()
  for (const position of positions) counts.set(position, (counts.get(position) ?? 0) + 1)
  const distribution = [...counts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([position, count]) => `第 ${position} 项 ${count} 题`)
    .join('，')
  if (counts.size === 1) {
    return [
      {
        ruleId: 'EX-ANSWER-SAME-POSITION',
        locator: { moduleKey, field: 'questions' },
        evidence: distribution,
        messageZh: `${positions.length} 道单选题的正确项都在同一位置，学习者可以靠位置作答`,
      },
    ]
  }
  const top = Math.max(...counts.values())
  if (positions.length >= 4 && top / positions.length > 0.6) {
    return [
      {
        ruleId: 'EX-ANSWER-POSITION-SKEW',
        locator: { moduleKey, field: 'questions' },
        evidence: distribution,
        messageZh: '单选题正确项集中在少数位置',
      },
    ]
  }
  return []
}

function longestRules(moduleKey: string, choices: SingleChoice[]): FindingDraft[] {
  const longest = choices.filter(correctIsLongest)
  if (choices.length >= 4 && longest.length / choices.length >= 0.75) {
    return [
      {
        ruleId: 'EX-ANSWER-LONGEST-PATTERN',
        locator: { moduleKey, field: 'questions' },
        evidence: longest.map((question) => question.questionKey).join('、'),
        messageZh: `${choices.length} 道单选题中 ${longest.length} 道的正确项是最长选项，学习者可以靠长度猜答案`,
      },
    ]
  }
  return choices.filter(correctIsClearlyLongest).map((question) => ({
    ruleId: 'EX-ANSWER-LONGEST',
    locator: { moduleKey, questionKey: question.questionKey, optionKey: question.answer.optionKey },
    evidence: correctOption(question)?.text.en ?? '',
    messageZh: '正确项明显比其他选项长，容易靠长度猜中',
  }))
}

function optionRules(
  context: QualityRuleContext,
  moduleKey: string,
  question: SingleChoice,
): FindingDraft[] {
  const findings: FindingDraft[] = []
  const locator = { moduleKey, questionKey: question.questionKey }
  const options = question.options
  for (const [index, left] of options.entries()) {
    for (const right of options.slice(index + 1)) {
      if (
        nearDuplicate(left.text.en, right.text.en) ||
        nearDuplicate(left.text.zh, right.text.zh)
      ) {
        findings.push({
          ruleId: 'EX-OPTION-DUP',
          locator: { ...locator, optionKey: right.optionKey },
          evidence: `${left.text.en} ｜ ${right.text.en}`,
          messageZh: `选项与 ${left.optionKey} 重复或几乎相同`,
        })
      }
    }
  }
  for (const option of options) {
    if (metaOption.test(option.text.en) || metaOption.test(option.text.zh)) {
      findings.push({
        ruleId: 'EX-OPTION-META',
        locator: { ...locator, optionKey: option.optionKey },
        evidence: option.text.en,
        messageZh: '“以上都”类选项会削弱题目的区分度',
      })
    }
    if (
      question.focus === 'vocabulary-in-context' &&
      containsTargetForm(option.text.en, context.lemma)
    ) {
      findings.push({
        ruleId: 'EX-OPTION-TARGET',
        locator: { ...locator, optionKey: option.optionKey },
        evidence: option.text.en,
        messageZh: '词汇题选项直接使用目标词，等于把答案线索写进选项',
      })
    }
  }
  const lengths = options.map((option) => option.text.en.length)
  if (Math.max(...lengths) > Math.min(...lengths) * 3) {
    findings.push({
      ruleId: 'EX-OPTION-LENGTH-SPREAD',
      locator,
      evidence: options.map((option) => option.text.en).join(' ｜ '),
      messageZh: '选项长短差异很大，形式不一致',
    })
  }

  const answer = correctOption(question)
  if (answer && tokens(answer.text.en).length >= 3) {
    const contextText = normalizedContent(question.context.text.en)
    const inContext = (text: string) => contextText.includes(normalizedContent(text))
    const distractorsCopied = options.some(
      (option) => option.optionKey !== answer.optionKey && inContext(option.text.en),
    )
    if (inContext(answer.text.en) && !distractorsCopied) {
      findings.push({
        ruleId: 'EX-ANSWER-COPY',
        locator: { ...locator, optionKey: answer.optionKey },
        evidence: answer.text.en,
        messageZh: '正确项逐字出现在语境中而干扰项没有，可以直接对照原文找答案',
      })
    }
  }

  return findings
}

function trueFalseRules(moduleKey: string, statements: TrueFalse[]): FindingDraft[] {
  const findings: FindingDraft[] = []
  for (const question of statements) {
    const locator = { moduleKey, questionKey: question.questionKey, field: 'statement' }
    const statement = normalizedContent(question.statement.en)
    const asked = (['en', 'zh'] as const).flatMap((language) => {
      const text = question.statement[language]
      const form = statementQuestionForm(text, language)
      return form ? [{ text, form }] : []
    })
    const worst = asked.find(({ form }) => form === 'open') ?? asked[0]
    if (worst) {
      findings.push({
        ruleId: worst.form === 'open' ? 'EX-TF-OPEN-QUESTION' : 'EX-TF-QUESTION',
        locator,
        evidence: worst.text,
        messageZh:
          worst.form === 'open'
            ? '判断题写成了开放式提问，没有可以判断对错的陈述'
            : '判断题写成了是非问句，应改为陈述句',
      })
    }
    if (
      tokens(question.statement.en).length >= 5 &&
      normalizedContent(question.context.text.en).includes(statement)
    ) {
      findings.push({
        ruleId: 'EX-TF-VERBATIM',
        locator,
        evidence: question.statement.en,
        messageZh: '判断命题照抄语境原句，不需要理解即可判断',
      })
    }
    if (absoluteWords.test(question.statement.en)) {
      findings.push({
        ruleId: 'EX-TF-ABSOLUTE',
        locator,
        evidence: question.statement.en,
        messageZh: '命题含 always／never／only 等绝对词，常被学习者当作“错误”的线索',
      })
    }
  }
  if (statements.length >= 4) {
    const trueCount = statements.filter((question) => question.answer.value).length
    if (trueCount === 0 || trueCount === statements.length) {
      findings.push({
        ruleId: 'EX-TF-ALL-SAME',
        locator: { moduleKey, field: 'questions' },
        evidence: `${statements.length} 道判断题全部为${trueCount === 0 ? '假' : '真'}`,
        messageZh: '判断题答案全真或全假，学习者可以猜出规律',
      })
    }
  }
  return findings
}

/** A question context that repeats a reading paragraph, or reuses a full reading sentence. */
function reusedReadingSentence(paragraphText: string, contextText: string): string | undefined {
  if (nearDuplicate(paragraphText, contextText, 0.8, 8)) return paragraphText
  const context = ` ${normalizedContent(contextText)} `
  return sentences(paragraphText).find(
    (sentence) =>
      tokens(sentence).length >= 8 &&
      (context.includes(` ${normalizedContent(sentence)} `) ||
        nearDuplicate(sentence, contextText, 0.8, 8)),
  )
}

function contextRules(
  context: QualityRuleContext,
  moduleKey: string,
  questions: PracticeQuestionV1[],
) {
  const findings: FindingDraft[] = []
  for (const [index, question] of questions.entries()) {
    const text = question.context.text.en
    const earlier = questions
      .slice(0, index)
      .find((other) => nearDuplicate(other.context.text.en, text, 0.8, 8))
    if (earlier) {
      findings.push({
        ruleId: 'EX-CONTEXT-DUP',
        locator: { moduleKey, questionKey: question.questionKey, field: 'context' },
        evidence: text,
        messageZh: `题目语境与 ${earlier.questionKey} 几乎相同`,
      })
      continue
    }
    for (const paragraph of context.reading?.payload.paragraphs ?? []) {
      const reused = reusedReadingSentence(paragraph.textEn, text)
      if (!reused) continue
      findings.push({
        ruleId: 'EX-CONTEXT-DUP',
        locator: { moduleKey, questionKey: question.questionKey, field: 'context' },
        evidence: text,
        messageZh: `题目语境照搬了主阅读段落 ${paragraph.paragraphKey} 的原句，题目应使用独立语境`,
      })
      break
    }
  }
  const promptCounts = new Map<string, PracticeQuestionV1[]>()
  for (const question of questions) {
    const key = normalizedContent(question.prompt.en)
    promptCounts.set(key, [...(promptCounts.get(key) ?? []), question])
  }
  for (const group of promptCounts.values()) {
    if (group.length < 3) continue
    findings.push({
      ruleId: 'EX-PROMPT-REPEAT',
      locator: { moduleKey, questionKey: group[0]?.questionKey, field: 'prompt' },
      evidence: group[0]?.prompt.en ?? '',
      messageZh: `${group.length} 道题使用完全相同的题干`,
    })
  }
  // Only real question stems count; true/false prompts are statements where negation is natural.
  for (const question of questions) {
    const stem = question.prompt.en
    if (
      question.questionType === 'single-choice.v1' &&
      stem.includes('?') &&
      negativeStem.test(stem) &&
      !/\b(?:NOT|EXCEPT)\b/u.test(stem)
    ) {
      findings.push({
        ruleId: 'EX-NEGATIVE-STEM',
        locator: { moduleKey, questionKey: question.questionKey, field: 'prompt' },
        evidence: question.prompt.en,
        messageZh: '否定式题干未用大写等方式强调，容易误读',
      })
    }
  }
  return findings
}

function distributionRule(
  context: QualityRuleContext,
  moduleKey: string,
  questions: PracticeQuestionV1[],
) {
  const expected = context.requirements?.questionDistribution
  if (!expected) return null
  const actual = {
    readingSingleChoice: 0,
    vocabularySingleChoice: 0,
    readingTrueFalse: 0,
    vocabularyTrueFalse: 0,
  }
  for (const question of questions) {
    const focus = question.focus === 'reading-comprehension' ? 'reading' : 'vocabulary'
    const kind = question.questionType === 'single-choice.v1' ? 'SingleChoice' : 'TrueFalse'
    actual[`${focus}${kind}`] += 1
  }
  const mismatched = (Object.keys(actual) as Array<keyof typeof actual>).filter(
    (key) => actual[key] !== expected[key],
  )
  if (mismatched.length === 0) return []
  return [
    {
      ruleId: 'EX-SCHEME-DISTRIBUTION',
      locator: { moduleKey, field: 'questions' },
      evidence: mismatched.map((key) => `${key} ${actual[key]}/${expected[key]}`).join('，'),
      messageZh: '题型数量与方案冻结的分配不一致',
    } satisfies FindingDraft,
  ]
}

export function exerciseRules(context: QualityRuleContext): RuleOutput & {
  statistics: ExerciseStatistics | null
} {
  const module = context.practice
  const notApplicable: NotApplicable[] = []
  if (!module) return { findings: [], notApplicable, statistics: null }
  const moduleKey = module.moduleKey
  const questions = module.payload.questions
  const choices = questions.filter(
    (question): question is SingleChoice => question.questionType === 'single-choice.v1',
  )
  const statements = questions.filter(
    (question): question is TrueFalse => question.questionType === 'true-false.v1',
  )

  const distribution = distributionRule(context, moduleKey, questions)
  if (distribution === null) {
    notApplicable.push({ ruleId: 'EX-SCHEME-DISTRIBUTION', reasonZh: '没有方案冻结的题型分配' })
  }
  const findings: FindingDraft[] = [
    ...(distribution ?? []),
    ...positionRules(moduleKey, choices),
    ...longestRules(moduleKey, choices),
    ...choices.flatMap((question) => optionRules(context, moduleKey, question)),
    ...trueFalseRules(moduleKey, statements),
    ...contextRules(context, moduleKey, questions),
  ]

  const answerPositionCounts: Record<string, number> = {}
  for (const question of choices) {
    const position = correctOption(question)?.position
    if (position !== undefined) {
      answerPositionCounts[position] = (answerPositionCounts[position] ?? 0) + 1
    }
  }
  return {
    findings,
    notApplicable,
    statistics: {
      singleChoiceCount: choices.length,
      answerPositionCounts,
      correctLongestCount: choices.filter(correctIsLongest).length,
      trueFalseCount: statements.length,
      trueCount: statements.filter((question) => question.answer.value).length,
    },
  }
}
