import type {
  AdminContentReadModel,
  GeneratedQuestion,
} from '@/modules/content/generation/contracts'

export const partOfSpeechLabels = {
  adjective: 'adj.',
  adverb: 'adv.',
  conjunction: 'conj.',
  interjection: 'interj.',
  noun: 'noun',
  other: 'other',
  preposition: 'prep.',
  pronoun: 'pron.',
  verb: 'verb',
} as const

export const questionFormatLabels = {
  single_choice: '单选题 · 4 个选项',
  true_false: '判断题 · 正确/错误',
} as const

export const questionFocusLabels = {
  reading_comprehension: '阅读理解',
  vocabulary_in_context: '语境词汇',
} as const

export function generatedQuestionAnswerLabel(question: GeneratedQuestion): string {
  return question.format === 'single_choice'
    ? question.answer.toUpperCase()
    : question.answer
      ? '正确'
      : '错误'
}

const internalTrialCopyReplacements: ReadonlyArray<readonly [string, string]> = [
  ['/mock/', '待补充'],
  [' 的 Mock 词义候选', ' 的内部试运行词义候选'],
  ['Mock definition candidate for ', 'Internal trial definition candidate for '],
  ['Mock 相关词占位。', '内部试运行相关词占位。'],
  [
    'Mock 候选用于验证语境词义与易混用法结构，仍需人工复核语言质量。',
    '内部试运行候选用于检查语境词义与易混用法结构，仍需人工复核语言质量。',
  ],
  ['Contexta Mock 原创候选，仅验证离线工作流。', 'Contexta 内部试运行原创候选，仅用于流程检查。'],
  [
    'Original Contexta mock practice content; not an official exam item.',
    'Original Contexta internal-trial practice content; not an official exam item.',
  ],
  [
    'Mock 内容只用于验证工作流，不能作为真实模型质量结论。',
    '当前内容由内部试运行流程生成，请在提交审核前完成人工复核。',
  ],
]

function replaceInternalTrialCopy(text: string): string {
  return internalTrialCopyReplacements.reduce(
    (result, [from, to]) => result.replaceAll(from, to),
    text,
  )
}

function mapOperatorCopy<T>(value: T): T {
  if (typeof value === 'string') return replaceInternalTrialCopy(value) as T
  if (Array.isArray(value)) return value.map((item) => mapOperatorCopy(item)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapOperatorCopy(item)]),
    ) as T
  }
  return value
}

type OperatorPresentablePackage = {
  lexical: unknown
  exercise: unknown
}

export function presentGeneratedContentForOperators<T extends OperatorPresentablePackage>(
  content: T,
  provider: string,
): T {
  if (provider !== 'mock') return content
  return {
    ...content,
    lexical: mapOperatorCopy(content.lexical),
    exercise: mapOperatorCopy(content.exercise),
  }
}

export function summarizeGeneratedQuestionBlueprint(content: AdminContentReadModel): {
  readingSingleChoice: number
  vocabularySingleChoice: number
  readingTrueFalse: number
  vocabularyTrueFalse: number
} {
  const questions = content.exercise.questions
  return {
    readingSingleChoice: questions.filter(
      (question) =>
        question.format === 'single_choice' && question.focus === 'reading_comprehension',
    ).length,
    vocabularySingleChoice: questions.filter(
      (question) =>
        question.format === 'single_choice' && question.focus === 'vocabulary_in_context',
    ).length,
    readingTrueFalse: questions.filter(
      (question) => question.format === 'true_false' && question.focus === 'reading_comprehension',
    ).length,
    vocabularyTrueFalse: questions.filter(
      (question) => question.format === 'true_false' && question.focus === 'vocabulary_in_context',
    ).length,
  }
}
