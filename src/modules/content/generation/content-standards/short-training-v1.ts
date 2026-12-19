import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type { ContentStandardIssue, ContentStandardValidationResult } from './contracts'

export const shortTrainingBaseManifest = {
  standardKey: 'short-training',
  standardVersion: 'short-training.v2',
  titleZh: '短训练',
  descriptionZh: '一份完整的词义、双语阅读、可变题量练习和受控深度解析内容。',
  modules: [
    {
      moduleType: 'learning-priority',
      schemaVersion: 'learning-priority.v1',
      required: false,
      min: 0,
      max: 1,
    },
    {
      moduleType: 'lexical',
      schemaVersion: 'lexical.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'pronunciation',
      schemaVersion: 'pronunciation.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'related-vocabulary',
      schemaVersion: 'related-vocabulary.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'anchor-reading',
      schemaVersion: 'anchor-reading.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'practice-set',
      schemaVersion: 'practice-set.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'deep-analysis',
      schemaVersion: 'deep-analysis.v1',
      required: true,
      min: 1,
      max: 1,
    },
    {
      moduleType: 'morphology',
      schemaVersion: 'morphology.v1',
      required: false,
      min: 0,
      max: 1,
    },
    {
      moduleType: 'memory-strategy',
      schemaVersion: 'memory-strategy.v1',
      required: false,
      min: 0,
      max: 1,
    },
  ],
} as const

function normalized(value: string): string {
  return value.normalize('NFKC').replaceAll(/\s+/g, ' ').trim().toLocaleLowerCase('en-US')
}

function moduleByType<T extends ContentModule['moduleType']>(
  modules: readonly ContentModule[],
  moduleType: T,
): Extract<ContentModule, { moduleType: T }> | undefined {
  return modules.find((module) => module.moduleType === moduleType) as
    | Extract<ContentModule, { moduleType: T }>
    | undefined
}

function duplicateIssues(values: readonly string[], path: string, label: string) {
  const seen = new Set<string>()
  const issues: ContentStandardIssue[] = []
  for (const value of values) {
    if (seen.has(value)) {
      issues.push({ code: 'DUPLICATE_KEY', path, messageZh: `${label}必须唯一：${value}` })
    }
    seen.add(value)
  }
  return issues
}

function continuousPositionIssues(values: readonly number[], path: string, label: string) {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted.some((value, index) => value !== index + 1)
    ? [
        {
          code: 'POSITION_NOT_CONTINUOUS',
          path,
          messageZh: `${label}位置必须从 1 开始连续排列`,
        },
      ]
    : []
}

export function validateShortTrainingModules(
  modules: readonly ContentModule[],
  expectedQuestionCount: number | undefined,
): ContentStandardValidationResult {
  const issues: ContentStandardIssue[] = []
  const allowedVersions = new Set(
    shortTrainingBaseManifest.modules.map((item) => item.schemaVersion),
  )

  issues.push(
    ...duplicateIssues(
      modules.map((module) => module.moduleKey),
      'modules',
      '模块业务键',
    ),
  )
  issues.push(
    ...continuousPositionIssues(
      modules.map((module) => module.position),
      'modules.position',
      '模块',
    ),
  )

  for (const requirement of shortTrainingBaseManifest.modules) {
    const count = modules.filter(
      (module) => module.schemaVersion === requirement.schemaVersion,
    ).length
    if (count < requirement.min || count > requirement.max) {
      issues.push({
        code: 'MODULE_CARDINALITY_INVALID',
        path: `modules.${requirement.moduleType}`,
        messageZh: `${requirement.moduleType} 模块数量必须在 ${requirement.min}–${requirement.max} 之间`,
      })
    }
  }
  for (const module of modules) {
    if (!allowedVersions.has(module.schemaVersion)) {
      issues.push({
        code: 'MODULE_NOT_ALLOWED',
        path: `modules.${module.moduleKey}`,
        messageZh: `短训练标准不允许模块 ${module.schemaVersion}`,
      })
    }
  }

  const lexical = moduleByType(modules, 'lexical')
  const relatedVocabulary = moduleByType(modules, 'related-vocabulary')
  const reading = moduleByType(modules, 'anchor-reading')
  const practiceSet = moduleByType(modules, 'practice-set')
  const analysis = moduleByType(modules, 'deep-analysis')
  const morphology = moduleByType(modules, 'morphology')
  const memoryStrategy = moduleByType(modules, 'memory-strategy')

  if (!lexical || !reading || !practiceSet || !analysis) {
    return issues.length === 0 ? { success: true, issues: [] } : { success: false, issues }
  }

  const senseKeys = new Set(lexical.payload.senses.map((sense) => sense.senseKey))
  issues.push(
    ...duplicateIssues(
      lexical.payload.senses.map((sense) => sense.senseKey),
      `${lexical.moduleKey}.payload.senses`,
      '词义业务键',
    ),
    ...continuousPositionIssues(
      lexical.payload.senses.map((sense) => sense.position),
      `${lexical.moduleKey}.payload.senses.position`,
      '词义',
    ),
  )
  for (const [senseIndex, sense] of lexical.payload.senses.entries()) {
    issues.push(
      ...duplicateIssues(
        sense.examples.map((example) => example.exampleKey),
        `${lexical.moduleKey}.payload.senses[${senseIndex}].examples`,
        '例句业务键',
      ),
      ...continuousPositionIssues(
        sense.examples.map((example) => example.position),
        `${lexical.moduleKey}.payload.senses[${senseIndex}].examples.position`,
        '例句',
      ),
    )
  }

  if (relatedVocabulary) {
    for (const [index, item] of relatedVocabulary.payload.items.entries()) {
      if (item.senseKey && !senseKeys.has(item.senseKey)) {
        issues.push({
          code: 'SENSE_REF_INVALID',
          path: `${relatedVocabulary.moduleKey}.payload.items[${index}].senseKey`,
          messageZh: `相关词引用了不存在的词义 ${item.senseKey}`,
        })
      }
    }
  }

  const paragraphKeys = new Set(
    reading.payload.paragraphs.map((paragraph) => paragraph.paragraphKey),
  )
  issues.push(
    ...duplicateIssues(
      reading.payload.paragraphs.map((paragraph) => paragraph.paragraphKey),
      `${reading.moduleKey}.payload.paragraphs`,
      '段落业务键',
    ),
    ...continuousPositionIssues(
      reading.payload.paragraphs.map((paragraph) => paragraph.position),
      `${reading.moduleKey}.payload.paragraphs.position`,
      '段落',
    ),
  )
  const actualWordCount = reading.payload.paragraphs
    .flatMap((paragraph) => paragraph.textEn.trim().split(/\s+/u))
    .filter(Boolean).length
  if (actualWordCount !== reading.payload.wordCount) {
    issues.push({
      code: 'WORD_COUNT_INVALID',
      path: `${reading.moduleKey}.payload.wordCount`,
      messageZh: '主阅读声明词数必须等于英文段落实词数',
    })
  }
  for (const [index, occurrence] of reading.payload.targetOccurrences.entries()) {
    const paragraph = reading.payload.paragraphs.find(
      (item) => item.paragraphKey === occurrence.paragraphKey,
    )
    if (!paragraphKeys.has(occurrence.paragraphKey) || !paragraph) {
      issues.push({
        code: 'PARAGRAPH_REF_INVALID',
        path: `${reading.moduleKey}.payload.targetOccurrences[${index}].paragraphKey`,
        messageZh: `目标词定位引用了不存在的段落 ${occurrence.paragraphKey}`,
      })
    } else if (!normalized(paragraph.textEn).includes(normalized(occurrence.text))) {
      issues.push({
        code: 'TARGET_TEXT_NOT_FOUND',
        path: `${reading.moduleKey}.payload.targetOccurrences[${index}].text`,
        messageZh: '目标词定位文本必须能在引用段落中找到',
      })
    }
    if (occurrence.senseKey !== undefined && !senseKeys.has(occurrence.senseKey)) {
      issues.push({
        code: 'SENSE_REF_INVALID',
        path: `${reading.moduleKey}.payload.targetOccurrences[${index}].senseKey`,
        messageZh: `目标词定位引用了不存在的词义 ${occurrence.senseKey}`,
      })
    }
  }

  const questions = practiceSet.payload.questions
  if (expectedQuestionCount !== undefined && questions.length !== expectedQuestionCount) {
    issues.push({
      code: 'QUESTION_COUNT_INVALID',
      path: `${practiceSet.moduleKey}.payload.questions`,
      messageZh: `短训练题组必须包含 ${expectedQuestionCount} 道题`,
    })
  }
  issues.push(
    ...continuousPositionIssues(
      questions.map((question) => question.position),
      `${practiceSet.moduleKey}.payload.questions.position`,
      '题目',
    ),
  )
  const questionByKey = new Map(questions.map((question) => [question.questionKey, question]))
  for (const [index, question] of questions.entries()) {
    // Reading comprehension contexts test the passage and may leave the target word out.
    if (
      question.focus === 'vocabulary-in-context' &&
      !normalized(question.context.text.en).includes(normalized(question.context.targetText))
    ) {
      issues.push({
        code: 'TARGET_TEXT_NOT_FOUND',
        path: `${practiceSet.moduleKey}.payload.questions[${index}].context.targetText`,
        messageZh: '题目语境必须包含目标词定位文本',
      })
    }
    if (question.senseKey && !senseKeys.has(question.senseKey)) {
      issues.push({
        code: 'SENSE_REF_INVALID',
        path: `${practiceSet.moduleKey}.payload.questions[${index}].senseKey`,
        messageZh: `题目引用了不存在的词义 ${question.senseKey}`,
      })
    }
  }

  const analyses = analysis.payload.questionAnalyses
  issues.push(
    ...duplicateIssues(
      analyses.map((item) => item.questionKey),
      `${analysis.moduleKey}.payload.questionAnalyses`,
      '题目解析引用',
    ),
  )
  if (analyses.length !== questions.length) {
    issues.push({
      code: 'ANALYSIS_COVERAGE_INVALID',
      path: `${analysis.moduleKey}.payload.questionAnalyses`,
      messageZh: '深入解析必须恰好覆盖题组中的全部题目',
    })
  }
  for (const [analysisIndex, item] of analyses.entries()) {
    const question = questionByKey.get(item.questionKey)
    if (!question) {
      issues.push({
        code: 'QUESTION_REF_INVALID',
        path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}].questionKey`,
        messageZh: `深入解析引用了不存在的题目 ${item.questionKey}`,
      })
      continue
    }
    for (const [evidenceIndex, evidence] of item.evidence.entries()) {
      if (
        evidence.contextKey !== question.context.contextKey ||
        !normalized(question.context.text.en).includes(normalized(evidence.quote))
      ) {
        issues.push({
          code: 'EVIDENCE_REF_INVALID',
          path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}].evidence[${evidenceIndex}]`,
          messageZh: '解析证据必须能在本题语境中定位',
        })
      }
    }
    if (question.questionType === 'single-choice.v1') {
      const optionKeys = new Set(question.options.map((option) => option.optionKey))
      const analysisKeys = item.optionAnalyses.map((option) => option.optionKey)
      issues.push(
        ...duplicateIssues(
          analysisKeys,
          `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}].optionAnalyses`,
          '选项解析引用',
        ),
      )
      if (
        analysisKeys.length !== optionKeys.size ||
        analysisKeys.some((optionKey) => !optionKeys.has(optionKey))
      ) {
        issues.push({
          code: 'OPTION_ANALYSIS_COVERAGE_INVALID',
          path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}].optionAnalyses`,
          messageZh: '单选题必须且只能为当前题目的每个选项提供一条解析',
        })
      }
      const correctAnalysis = item.optionAnalyses.find(
        (option) => option.optionKey === question.answer.optionKey,
      )
      const distractors = item.optionAnalyses.filter(
        (option) => option.role === 'strongest-distractor',
      )
      if (correctAnalysis?.role !== 'correct') {
        issues.push({
          code: 'CORRECT_OPTION_ANALYSIS_INVALID',
          path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}].optionAnalyses`,
          messageZh: '正确选项的解析角色必须是 correct',
        })
      }
      if (
        distractors.length !== 1 ||
        distractors[0]?.optionKey === question.answer.optionKey ||
        !item.distractorComparison ||
        item.distractorComparison.correctOptionKey !== question.answer.optionKey ||
        item.distractorComparison.distractorOptionKey !== distractors[0]?.optionKey
      ) {
        issues.push({
          code: 'DISTRACTOR_ANALYSIS_INVALID',
          path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}]`,
          messageZh: '单选题必须有一个非正确的最强迷惑项，并与对比解析引用一致',
        })
      }
    } else if (item.optionAnalyses.length > 0 || item.distractorComparison) {
      issues.push({
        code: 'TRUE_FALSE_ANALYSIS_INVALID',
        path: `${analysis.moduleKey}.payload.questionAnalyses[${analysisIndex}]`,
        messageZh: '判断题不能携带单选项解析或最强迷惑项对比',
      })
    }
  }

  if (morphology) {
    for (const [index, senseKey] of morphology.payload.senseKeys.entries()) {
      if (!senseKeys.has(senseKey)) {
        issues.push({
          code: 'SENSE_REF_INVALID',
          path: `${morphology.moduleKey}.payload.senseKeys[${index}]`,
          messageZh: `构词分析引用了不存在的词义 ${senseKey}`,
        })
      }
    }
  }

  if (memoryStrategy) {
    for (const [index, strategy] of memoryStrategy.payload.strategies.entries()) {
      if (strategy.senseKey && !senseKeys.has(strategy.senseKey)) {
        issues.push({
          code: 'SENSE_REF_INVALID',
          path: `${memoryStrategy.moduleKey}.payload.strategies[${index}].senseKey`,
          messageZh: `记忆提示引用了不存在的词义 ${strategy.senseKey}`,
        })
      }
      if (strategy.questionKey && !questionByKey.has(strategy.questionKey)) {
        issues.push({
          code: 'QUESTION_REF_INVALID',
          path: `${memoryStrategy.moduleKey}.payload.strategies[${index}].questionKey`,
          messageZh: `记忆提示引用了不存在的题目 ${strategy.questionKey}`,
        })
      }
    }
  }

  return issues.length === 0 ? { success: true, issues: [] } : { success: false, issues }
}
