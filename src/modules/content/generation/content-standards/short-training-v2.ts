import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type { LearningPurposeCode } from '@/modules/content/generation/learning-purpose'
import type {
  ContentStandardDefinition,
  ContentStandardIssue,
  ContentStandardValidationResult,
} from './contracts'
import { shortTrainingBaseManifest, validateShortTrainingModules } from './short-training-v1'

export const shortTrainingV2Manifest = {
  ...shortTrainingBaseManifest,
} as const

export type ShortTrainingV2ExecutionRules = {
  targetPurposes: LearningPurposeCode[]
  questionsPerItem: number
  questionDistribution: {
    readingSingleChoice: number
    vocabularySingleChoice: number
    readingTrueFalse: number
    vocabularyTrueFalse: number
  }
  readingLength: { minWords: number; maxWords: number }
  analysisDepth: 'summary' | 'standard' | 'detailed'
}

function moduleByType<T extends ContentModule['moduleType']>(
  modules: readonly ContentModule[],
  moduleType: T,
): Extract<ContentModule, { moduleType: T }> | undefined {
  return modules.find((module) => module.moduleType === moduleType) as
    | Extract<ContentModule, { moduleType: T }>
    | undefined
}

export function validateShortTrainingV2(
  modules: readonly ContentModule[],
): ContentStandardValidationResult {
  return validateShortTrainingModules(modules, undefined)
}

export function validateShortTrainingV2AgainstScheme(
  modules: readonly ContentModule[],
  rules: ShortTrainingV2ExecutionRules,
): ContentStandardValidationResult {
  const structural = validateShortTrainingModules(modules, rules.questionsPerItem)
  const issues: ContentStandardIssue[] = structural.success ? [] : [...structural.issues]
  const reading = moduleByType(modules, 'anchor-reading')
  const practiceSet = moduleByType(modules, 'practice-set')
  if (reading) {
    const wordCount = reading.payload.wordCount
    if (wordCount < rules.readingLength.minWords || wordCount > rules.readingLength.maxWords) {
      issues.push({
        code: 'READING_LENGTH_OUTSIDE_SCHEME',
        path: `${reading.moduleKey}.payload.wordCount`,
        messageZh: `主阅读词数必须位于 Scheme 冻结的 ${rules.readingLength.minWords}–${rules.readingLength.maxWords} 之间`,
      })
    }
  }
  if (practiceSet) {
    const actual = {
      readingSingleChoice: 0,
      vocabularySingleChoice: 0,
      readingTrueFalse: 0,
      vocabularyTrueFalse: 0,
    }
    for (const question of practiceSet.payload.questions) {
      const focus = question.focus === 'reading-comprehension' ? 'reading' : 'vocabulary'
      const kind = question.questionType === 'single-choice.v1' ? 'SingleChoice' : 'TrueFalse'
      const key = `${focus}${kind}` as keyof typeof actual
      actual[key] += 1
    }
    for (const [key, expected] of Object.entries(rules.questionDistribution)) {
      if (actual[key as keyof typeof actual] !== expected) {
        issues.push({
          code: 'QUESTION_DISTRIBUTION_MISMATCH',
          path: `${practiceSet.moduleKey}.payload.questions`,
          messageZh: `${key} 实际 ${actual[key as keyof typeof actual]} 道，Scheme 要求 ${expected} 道`,
        })
      }
    }
  }
  return issues.length === 0 ? { success: true, issues: [] } : { success: false, issues }
}

export const shortTrainingV2Definition: ContentStandardDefinition = {
  manifest: shortTrainingV2Manifest,
  validate: validateShortTrainingV2,
}
