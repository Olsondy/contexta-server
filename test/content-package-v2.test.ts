import { describe, expect, it } from 'vitest'
import { practiceSetModuleV1Schema } from '@/modules/content/generation/content-modules/practice-set-v1'
import {
  contentModuleRegistry,
  sealContentModule,
} from '@/modules/content/generation/content-modules/registry'
import { contentPackageV2Schema } from '@/modules/content/generation/content-package-v2'
import { contentStandardRegistry } from '@/modules/content/generation/content-standards/registry'
import { validateShortTrainingV2AgainstScheme } from '@/modules/content/generation/content-standards/short-training-v2'
import {
  generationWorkflowIssues,
  generationWorkflowRegistry,
} from '@/modules/content/generation/generation-workflows/registry'

function lexicalModule(position = 1) {
  return sealContentModule({
    moduleKey: 'lexical-main',
    moduleType: 'lexical',
    schemaVersion: 'lexical.v1',
    position,
    payload: {
      senses: [
        {
          senseKey: 'sense-1',
          position: 1,
          partOfSpeech: 'adjective',
          definitionZh: '无处不在的；普遍存在的',
          definitionEn: 'Present, appearing, or found everywhere.',
          usageNoteZh: '用于描述在某个环境中随处可见的事物。',
          examples: [
            {
              exampleKey: 'example-1',
              position: 1,
              sentence: 'Digital displays are ubiquitous in large railway stations.',
              translationZh: '数字显示屏在大型火车站里随处可见。',
              targetText: 'ubiquitous',
            },
            {
              exampleKey: 'example-2',
              position: 2,
              sentence: 'The material became ubiquitous in household products.',
              translationZh: '这种材料后来广泛存在于家用产品中。',
              targetText: 'ubiquitous',
            },
          ],
        },
      ],
    },
  })
}

function pronunciationModule(position = 2) {
  return sealContentModule({
    moduleKey: 'pronunciation-main',
    moduleType: 'pronunciation',
    schemaVersion: 'pronunciation.v1',
    position,
    payload: {
      ipa: '/juːˈbɪkwɪtəs/',
      us: '/juːˈbɪkwɪtəs/',
      uk: '/juːˈbɪkwɪtəs/',
    },
  })
}

function relatedVocabularyModule(position = 3) {
  return sealContentModule({
    moduleKey: 'related-vocabulary-main',
    moduleType: 'related-vocabulary',
    schemaVersion: 'related-vocabulary.v1',
    position,
    payload: {
      items: [
        {
          relatedWordKey: 'related-1',
          position: 1,
          term: 'widespread',
          relation: 'synonym',
          meaningZh: '广泛存在的',
          noteZh: '更强调分布范围广。',
          senseKey: 'sense-1',
        },
      ],
    },
  })
}

function learningPriorityModule(position = 4) {
  return sealContentModule({
    moduleKey: 'learning-priority-main',
    moduleType: 'learning-priority',
    schemaVersion: 'learning-priority.v1',
    position,
    payload: {
      level: 'high',
      reasonZh: '运营人员建议优先掌握。',
      basis: 'editorial_assessment',
    },
  })
}

const readingWords = Array.from({ length: 120 }, (_, index) =>
  index === 20 ? 'ubiquitous' : `word${index}`,
)

function readingModule(position = 5) {
  return sealContentModule({
    moduleKey: 'anchor-reading-main',
    moduleType: 'anchor-reading',
    schemaVersion: 'anchor-reading.v1',
    position,
    payload: {
      contextKey: 'context-main',
      title: { en: 'The Systems We Stop Seeing', zh: '被我们忽视的系统' },
      paragraphs: [
        {
          paragraphKey: 'paragraph-1',
          position: 1,
          textEn: readingWords.slice(0, 60).join(' '),
          translationZh: '这是第一段经过人工审核前的中文翻译候选。',
        },
        {
          paragraphKey: 'paragraph-2',
          position: 2,
          textEn: readingWords.slice(60).join(' '),
          translationZh: '这是第二段经过人工审核前的中文翻译候选。',
        },
      ],
      wordCount: 120,
      targetOccurrences: [{ paragraphKey: 'paragraph-1', text: 'ubiquitous', senseKey: 'sense-1' }],
      originalityStatement: 'Contexta 原创非官方语境练习候选。',
    },
  })
}

function singleChoiceQuestion(position: number) {
  const contextText =
    position % 2 === 0
      ? `In scenario ${position}, ubiquitous reminder screens helped every office team notice routine safety checks during ordinary daily work.`
      : `At station ${position}, ubiquitous monitoring screens appeared in every corridor and office. Staff relied on these familiar devices during routine work, yet one unexpected result led them to inspect earlier records, correct a planning error, and establish careful weekly checks for the entire team.`
  return {
    questionKey: `question-${position}`,
    position,
    questionType: 'single-choice.v1' as const,
    focus:
      position % 2 === 0 ? ('vocabulary-in-context' as const) : ('reading-comprehension' as const),
    context: {
      contextKey: `question-context-${position}`,
      text: { en: contextText, zh: `这是第 ${position} 题的中文语境。` },
      targetText: 'ubiquitous',
    },
    prompt: { en: `Question ${position}`, zh: `第 ${position} 题` },
    ...(position % 2 === 0 ? { senseKey: 'sense-1' } : {}),
    options: ['a', 'b', 'c', 'd'].map((optionKey, index) => ({
      optionKey: `q${position}-${optionKey}`,
      position: index + 1,
      text: { en: `Option ${optionKey}`, zh: `选项 ${optionKey}` },
    })),
    answer: { optionKey: `q${position}-a` },
  }
}

function trueFalseQuestion(position: number) {
  const contextText = `At station ${position}, ubiquitous monitoring screens appeared in every corridor and office. Staff relied on these familiar devices during routine work, yet one unexpected result led them to inspect earlier records, correct a planning error, and establish careful weekly checks for the entire team.`
  return {
    questionKey: `question-${position}`,
    position,
    questionType: 'true-false.v1' as const,
    focus: 'reading-comprehension' as const,
    context: {
      contextKey: `question-context-${position}`,
      text: { en: contextText, zh: `这是第 ${position} 题的中文语境。` },
      targetText: 'ubiquitous',
    },
    prompt: { en: `Statement ${position}`, zh: `判断陈述 ${position}` },
    statement: { en: `Statement ${position}`, zh: `判断陈述 ${position}` },
    answer: { value: true },
  }
}

function practiceModule(position = 6, questionCount = 10) {
  return practiceSetModuleV1Schema.parse(
    sealContentModule({
      moduleKey: 'practice-set-main',
      moduleType: 'practice-set',
      schemaVersion: 'practice-set.v1',
      position,
      payload: {
        practiceSetKey: 'practice-main',
        questions: [
          ...Array.from({ length: 8 }, (_, index) => singleChoiceQuestion(index + 1)),
          ...Array.from({ length: questionCount - 8 }, (_, index) => trueFalseQuestion(index + 9)),
        ],
      },
    }),
  )
}

function deepAnalysisModule(position = 7, questionCount = 10) {
  return sealContentModule({
    moduleKey: 'deep-analysis-main',
    moduleType: 'deep-analysis',
    schemaVersion: 'deep-analysis.v1',
    position,
    payload: {
      questionAnalyses: Array.from({ length: questionCount }, (_, index) => {
        const questionPosition = index + 1
        const singleChoice = questionPosition <= 8
        return {
          questionKey: `question-${questionPosition}`,
          coreAnalysisZh: '本题需要结合主阅读中的目标词和上下文判断。',
          answerExplanationZh: '正确答案与原文证据和词义保持一致。',
          evidence: [
            {
              contextKey: `question-context-${questionPosition}`,
              quote: 'ubiquitous',
              explanationZh: '该词出现在主阅读第一段。',
            },
          ],
          optionAnalyses: singleChoice
            ? [
                {
                  optionKey: `q${questionPosition}-a`,
                  role: 'correct' as const,
                  analysisZh: '这是唯一与原文一致的选项。',
                },
                {
                  optionKey: `q${questionPosition}-b`,
                  role: 'strongest-distractor' as const,
                  analysisZh: '该选项表面相关，但判断维度不同。',
                },
                {
                  optionKey: `q${questionPosition}-c`,
                  role: 'excluded' as const,
                  analysisZh: '该选项缺少原文证据。',
                },
                {
                  optionKey: `q${questionPosition}-d`,
                  role: 'excluded' as const,
                  analysisZh: '该选项与语境方向相反。',
                },
              ]
            : [],
          ...(singleChoice
            ? {
                distractorComparison: {
                  correctOptionKey: `q${questionPosition}-a`,
                  distractorOptionKey: `q${questionPosition}-b`,
                  overviewZh: '两个选项都能与主题产生表面联系。',
                  correctPointZh: '正确项直接符合原文证据。',
                  distractorPointZh: '迷惑项改变了原文的判断维度。',
                  conclusionZh: '应依据原文证据而不是表面搭配选择。',
                },
              }
            : {}),
        }
      }),
    },
  })
}

function morphologyModule(position = 8) {
  return sealContentModule({
    moduleKey: 'morphology-main',
    moduleType: 'morphology',
    schemaVersion: 'morphology.v1',
    position,
    payload: {
      summaryZh: '该词由表示“到处”的构词成分发展而来。',
      morphemes: [
        {
          morphemeKey: 'morpheme-1',
          position: 1,
          form: 'ubi',
          kind: 'root',
          meaningZh: '哪里、到处',
          contributionZh: '帮助理解“无处不在”的核心语义。',
        },
      ],
      senseKeys: ['sense-1'],
    },
  })
}

function memoryStrategyModule(position = 9) {
  return sealContentModule({
    moduleKey: 'memory-strategy-main',
    moduleType: 'memory-strategy',
    schemaVersion: 'memory-strategy.v1',
    position,
    payload: {
      strategies: [
        {
          strategyKey: 'strategy-1',
          position: 1,
          kind: 'context-recall',
          cueZh: '回想车站里随处可见的数字屏幕。',
          explanationZh: '用熟悉场景固定“无处不在”的语义。',
          senseKey: 'sense-1',
          questionKey: 'question-1',
        },
      ],
    },
  })
}

function validModules(questionCount = 10) {
  return [
    lexicalModule(),
    pronunciationModule(),
    relatedVocabularyModule(),
    learningPriorityModule(),
    readingModule(),
    practiceModule(6, questionCount),
    deepAnalysisModule(7, questionCount),
    morphologyModule(),
    memoryStrategyModule(),
  ]
}

function validPackage() {
  return {
    schemaVersion: 'content-package.v2',
    contentStandardRef: {
      standardKey: 'short-training',
      standardVersion: 'short-training.v2',
    },
    modules: validModules(),
    generationMetadata: {
      providerCallIds: [],
      inputHash: '0'.repeat(64),
      workflowVersion: 'short-training-workflow.v2',
      nodes: [],
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheTokens: 0,
      totalCostMicros: 0,
      totalLatencyMs: 0,
    },
  }
}

describe('content package v2', () => {
  it('registers the bounded short-training capabilities and workflow', () => {
    expect(Object.keys(contentModuleRegistry)).toEqual([
      'lexical.v1',
      'learning-priority.v1',
      'pronunciation.v1',
      'related-vocabulary.v1',
      'anchor-reading.v1',
      'practice-set.v1',
      'deep-analysis.v1',
      'morphology.v1',
      'memory-strategy.v1',
    ])
    expect(contentStandardRegistry['short-training.v2'].manifest.modules).toHaveLength(9)
    expect(
      generationWorkflowIssues(generationWorkflowRegistry['short-training-workflow.v2']),
    ).toEqual([])
  })

  it('validates a variable question count and distribution against the frozen v2 Scheme', () => {
    const result = validateShortTrainingV2AgainstScheme(validModules(20), {
      targetPurposes: ['ielts'],
      questionsPerItem: 20,
      questionDistribution: {
        readingSingleChoice: 4,
        vocabularySingleChoice: 4,
        readingTrueFalse: 12,
        vocabularyTrueFalse: 0,
      },
      readingLength: { minWords: 100, maxWords: 140 },
      analysisDepth: 'detailed',
    })

    expect(result).toEqual({ success: true, issues: [] })
  })

  it('accepts a complete ten-question short-training package', () => {
    const parsed = contentPackageV2Schema.parse(validPackage())

    expect(parsed.modules).toHaveLength(9)
    expect(parsed.contentStandardRef.standardVersion).toBe('short-training.v2')
  })

  it('rejects undeclared fields inside a registered module', () => {
    const contentPackage = validPackage()
    const lexical = contentPackage.modules[0]
    if (!lexical) throw new Error('fixture must include lexical module')
    const candidate = {
      ...contentPackage,
      modules: [{ ...lexical, arbitrary: 'not-allowed' }, ...contentPackage.modules.slice(1)],
    }

    expect(contentPackageV2Schema.safeParse(candidate).success).toBe(false)
  })

  it('rejects a package missing a required module', () => {
    const contentPackage = validPackage()
    contentPackage.modules = contentPackage.modules.filter(
      (module) => module.schemaVersion !== 'deep-analysis.v1',
    )

    expect(contentPackageV2Schema.safeParse(contentPackage).success).toBe(false)
  })

  it('rejects a short-training package with fewer than ten questions', () => {
    const contentPackage = validPackage()
    const practice = practiceModule(6)
    const payload = {
      ...practice.payload,
      questions: practice.payload.questions.slice(0, 9),
    }
    contentPackage.modules[5] = sealContentModule({
      moduleKey: practice.moduleKey,
      moduleType: practice.moduleType,
      schemaVersion: practice.schemaVersion,
      position: practice.position,
      payload,
    })

    expect(contentPackageV2Schema.safeParse(contentPackage).success).toBe(false)
  })

  it('rejects cross-module references that do not resolve', () => {
    const contentPackage = validPackage()
    const practice = practiceModule(6)
    const firstQuestion = practice.payload.questions[0]
    if (!firstQuestion) throw new Error('fixture must include questions')
    const payload = {
      ...practice.payload,
      questions: [
        {
          ...firstQuestion,
          context: { ...firstQuestion.context, contextKey: 'missing-context' },
        },
        ...practice.payload.questions.slice(1),
      ],
    }
    contentPackage.modules[5] = sealContentModule({
      moduleKey: practice.moduleKey,
      moduleType: practice.moduleType,
      schemaVersion: practice.schemaVersion,
      position: practice.position,
      payload,
    })

    expect(contentPackageV2Schema.safeParse(contentPackage).success).toBe(false)
  })

  it('rejects a module whose content hash was changed after sealing', () => {
    const contentPackage = validPackage()
    const lexical = contentPackage.modules[0]
    if (!lexical) throw new Error('fixture must include lexical module')
    contentPackage.modules[0] = { ...lexical, contentHash: 'f'.repeat(64) }

    expect(contentPackageV2Schema.safeParse(contentPackage).success).toBe(false)
  })
})
