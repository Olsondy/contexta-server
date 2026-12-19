import { hashGeneratedContent } from '@/modules/content/generation/content-hash'
import {
  type ContentModule,
  sealContentModule,
} from '@/modules/content/generation/content-modules/registry'
import {
  type ContentPackageV2,
  contentPackageV2Schema,
} from '@/modules/content/generation/content-package-v2'
import {
  type AdminContentPackage,
  type AdminContentReadModel,
  adminContentPackageSchema,
  adminContentReadModelSchema,
  type GeneratedExerciseOutput,
  type GenerationInput,
  type LexicalOutput,
  projectGeneratedExerciseOutput,
  splitReadingTranslation,
} from '@/modules/content/generation/contracts'

type PackageUsage = {
  generationRunId?: string
  providerCallIds: string[]
  contentRepairCount: number
  totalInputTokens: number | null
  totalOutputTokens: number | null
  totalCacheTokens: number | null
  totalCostMicros: number | null
  totalLatencyMs: number
}

function readingTranslation(exercise: GeneratedExerciseOutput, index: number): string {
  const { paragraphs, translationZh } = exercise.anchorReading
  // Validation rejects a translation that does not match the paragraphs before this runs.
  return splitReadingTranslation(translationZh, paragraphs.length)?.[index] ?? translationZh
}

export function buildContentModulesV2(
  generationInput: GenerationInput,
  lexical: LexicalOutput,
  exercise: GeneratedExerciseOutput,
): ContentModule[] {
  const readingText = exercise.anchorReading.paragraphs.join(' ')
  const fallbackEvidence =
    exercise.anchorReading.targetOccurrences[0]?.text ?? lexical.senses[0]?.examples[0]?.targetText
  if (!fallbackEvidence || !readingText.includes(fallbackEvidence)) {
    throw new TypeError('主阅读必须包含至少一个可定位的目标词')
  }
  const readingContextKey = exercise.anchorReading.contextId
  // The model does not say which sense a related word or a reading occurrence belongs to, so a
  // sense is recorded only when the word has just one.
  const onlySenseKey = lexical.senses.length === 1 ? lexical.senses[0]?.senseKey : undefined

  const lexicalModule = sealContentModule({
    moduleKey: 'lexical-main',
    moduleType: 'lexical',
    schemaVersion: 'lexical.v1',
    position: 1,
    payload: {
      senses: lexical.senses.map((sense) => ({
        senseKey: sense.senseKey,
        position: sense.position,
        partOfSpeech: sense.partOfSpeech,
        definitionZh: sense.definitionZh,
        definitionEn: sense.definitionEn,
        usageNoteZh: sense.usageNote,
        examples: sense.examples.map((example) => ({
          exampleKey: `${sense.senseKey}-example-${example.position}`,
          ...example,
        })),
      })),
    },
  })
  const pronunciationModule = sealContentModule({
    moduleKey: 'pronunciation-main',
    moduleType: 'pronunciation',
    schemaVersion: 'pronunciation.v1',
    position: 2,
    payload: lexical.pronunciationText,
  })
  const relatedVocabularyModule = sealContentModule({
    moduleKey: 'related-vocabulary-main',
    moduleType: 'related-vocabulary',
    schemaVersion: 'related-vocabulary.v1',
    position: 3,
    payload: {
      items: lexical.relatedWords.map((item, index) => ({
        relatedWordKey: `related-${index + 1}`,
        position: index + 1,
        term: item.term,
        relation: item.relation,
        meaningZh: item.note,
        noteZh: item.note,
      })),
    },
  })
  const anchorReadingModule = sealContentModule({
    moduleKey: 'anchor-reading-main',
    moduleType: 'anchor-reading',
    schemaVersion: 'anchor-reading.v1',
    position: 4,
    payload: {
      contextKey: readingContextKey,
      title: {
        en: exercise.anchorReading.title,
        zh: exercise.anchorReading.titleZh,
      },
      paragraphs: exercise.anchorReading.paragraphs.map((paragraph, index) => ({
        paragraphKey: `paragraph-${index + 1}`,
        position: index + 1,
        textEn: paragraph,
        translationZh: readingTranslation(exercise, index),
      })),
      wordCount: exercise.anchorReading.wordCount,
      targetOccurrences: exercise.anchorReading.targetOccurrences.map((occurrence) => ({
        paragraphKey: `paragraph-${occurrence.paragraph}`,
        text: occurrence.text,
        ...(onlySenseKey ? { senseKey: onlySenseKey } : {}),
      })),
      originalityStatement: exercise.anchorReading.originalityStatement,
    },
  })
  const practiceSetModule = sealContentModule({
    moduleKey: 'practice-set-main',
    moduleType: 'practice-set',
    schemaVersion: 'practice-set.v1',
    position: 5,
    payload: {
      practiceSetKey: 'practice-main',
      questions: exercise.questions.map((question) => {
        const base = {
          questionKey: question.questionKey,
          position: question.position,
          focus:
            question.focus === 'reading_comprehension'
              ? ('reading-comprehension' as const)
              : ('vocabulary-in-context' as const),
          context: {
            contextKey: question.context.contextKey,
            text: { en: question.context.text, zh: question.context.translationZh },
            targetText: question.context.targetText,
          },
          prompt: { en: question.prompt, zh: question.promptZh },
          ...(question.senseKey ? { senseKey: question.senseKey } : {}),
        }
        if (question.format === 'true_false') {
          return {
            ...base,
            questionType: 'true-false.v1' as const,
            statement: { en: question.prompt, zh: question.promptZh },
            answer: { value: question.answer },
          }
        }
        return {
          ...base,
          questionType: 'single-choice.v1' as const,
          options: question.options.map((option, index) => ({
            optionKey: option.key,
            position: index + 1,
            text: { en: option.text, zh: option.translationZh },
          })),
          answer: { optionKey: question.answer },
        }
      }),
    },
  })
  const deepAnalysisModule = sealContentModule({
    moduleKey: 'deep-analysis-main',
    moduleType: 'deep-analysis',
    schemaVersion: 'deep-analysis.v1',
    position: 6,
    payload: {
      questionAnalyses: exercise.questions.map((question) => {
        if (question.format === 'true_false') {
          return {
            questionKey: question.questionKey,
            coreAnalysisZh: question.explanationZh,
            answerExplanationZh: question.explanationZh,
            evidence: [
              {
                contextKey: question.context.contextKey,
                quote: question.evidence.quote,
                explanationZh: question.evidence.explanationZh,
              },
            ],
            optionAnalyses: [],
          }
        }
        return {
          questionKey: question.questionKey,
          coreAnalysisZh: question.explanationZh,
          answerExplanationZh: question.explanationZh,
          evidence: [
            {
              contextKey: question.context.contextKey,
              quote: question.evidence.quote,
              explanationZh: question.evidence.explanationZh,
            },
          ],
          optionAnalyses: question.optionAnalyses,
          distractorComparison: question.distractorComparison,
        }
      }),
    },
  })

  const modules: ContentModule[] = [
    lexicalModule,
    pronunciationModule,
    relatedVocabularyModule,
    anchorReadingModule,
    practiceSetModule,
    deepAnalysisModule,
  ]
  const firstSense = lexical.senses[0]
  if (!firstSense) throw new TypeError('可选模块需要至少一个词义')
  if (generationInput.scheme.enabledOptionalModules.includes('morphology.v1')) {
    modules.push(
      sealContentModule({
        moduleKey: 'morphology-main',
        moduleType: 'morphology',
        schemaVersion: 'morphology.v1',
        position: modules.length + 1,
        payload: {
          summaryZh: `${generationInput.word.lemma} 以完整词形作为当前构词分析的基形。`,
          morphemes: [
            {
              morphemeKey: 'morpheme-base',
              position: 1,
              form: generationInput.word.lemma,
              kind: 'base',
              meaningZh: firstSense.definitionZh,
              contributionZh: '当前只记录完整基形，不声称已完成词源或词缀鉴定。',
            },
          ],
          senseKeys: lexical.senses.map((sense) => sense.senseKey),
        },
      }),
    )
  }
  if (generationInput.scheme.enabledOptionalModules.includes('memory-strategy.v1')) {
    modules.push(
      sealContentModule({
        moduleKey: 'memory-strategy-main',
        moduleType: 'memory-strategy',
        schemaVersion: 'memory-strategy.v1',
        position: modules.length + 1,
        payload: {
          strategies: [
            {
              strategyKey: 'strategy-context-recall',
              position: 1,
              kind: 'context-recall',
              cueZh: `回想主阅读中 ${generationInput.word.lemma} 出现的语境。`,
              explanationZh: '结合原文证据和词义建立回忆线索。',
              senseKey: firstSense.senseKey,
              questionKey: exercise.questions[0]?.questionKey,
            },
          ],
        },
      }),
    )
  }
  return modules
}

export function compileContentPackageV2(input: {
  generationInput: GenerationInput
  lexical: LexicalOutput
  exercise: GeneratedExerciseOutput
  usage: PackageUsage
}): ContentPackageV2 {
  const contentCallIds = input.usage.providerCallIds
  return contentPackageV2Schema.parse({
    schemaVersion: 'content-package.v2',
    contentStandardRef: input.generationInput.scheme.contentStandard,
    modules: buildContentModulesV2(input.generationInput, input.lexical, input.exercise),
    generationMetadata: {
      ...(input.usage.generationRunId ? { generationRunId: input.usage.generationRunId } : {}),
      providerCallIds: input.usage.providerCallIds,
      inputHash: input.generationInput.inputHash,
      workflowVersion: input.generationInput.scheme.workflowVersion,
      nodes: [
        {
          nodeKey: 'lexical',
          status: 'passed',
          repairCount: input.usage.contentRepairCount,
          providerCallIds: contentCallIds,
        },
        {
          nodeKey: 'reading-assets',
          status: 'passed',
          repairCount: input.usage.contentRepairCount,
          providerCallIds: contentCallIds,
        },
        {
          nodeKey: 'practice-set',
          status: 'passed',
          repairCount: input.usage.contentRepairCount,
          providerCallIds: contentCallIds,
        },
        {
          nodeKey: 'deep-analysis',
          status: 'passed',
          repairCount: input.usage.contentRepairCount,
          providerCallIds: contentCallIds,
        },
        ...(input.generationInput.scheme.enabledOptionalModules.includes('morphology.v1')
          ? [
              {
                nodeKey: 'morphology',
                status: 'passed' as const,
                repairCount: 0,
                providerCallIds: contentCallIds,
              },
            ]
          : []),
        ...(input.generationInput.scheme.enabledOptionalModules.includes('memory-strategy.v1')
          ? [
              {
                nodeKey: 'memory-strategy',
                status: 'passed' as const,
                repairCount: 0,
                providerCallIds: contentCallIds,
              },
            ]
          : []),
      ],
      totalInputTokens: input.usage.totalInputTokens,
      totalOutputTokens: input.usage.totalOutputTokens,
      totalCacheTokens: input.usage.totalCacheTokens,
      totalCostMicros: input.usage.totalCostMicros,
      totalLatencyMs: input.usage.totalLatencyMs,
    },
  })
}

function requiredModule<T extends ContentModule['moduleType']>(
  packageValue: ContentPackageV2,
  moduleType: T,
): Extract<ContentModule, { moduleType: T }> {
  const module = packageValue.modules.find((item) => item.moduleType === moduleType)
  if (!module) throw new TypeError(`内容包缺少 ${moduleType} 模块`)
  return module as Extract<ContentModule, { moduleType: T }>
}

export function projectContentPackageV2ToAdminDto(
  packageValue: ContentPackageV2,
): AdminContentPackage {
  const lexicalModule = requiredModule(packageValue, 'lexical')
  const pronunciationModule = requiredModule(packageValue, 'pronunciation')
  const relatedModule = requiredModule(packageValue, 'related-vocabulary')
  const learningPriorityModule = packageValue.modules.find(
    (item) => item.moduleType === 'learning-priority',
  )
  const readingModule = requiredModule(packageValue, 'anchor-reading')
  const practiceModule = requiredModule(packageValue, 'practice-set')
  const analysisModule = requiredModule(packageValue, 'deep-analysis')
  const projectionEvidence = readingModule.payload.targetOccurrences[0]?.text
  if (!projectionEvidence) throw new TypeError('主阅读缺少可用于管理端投影的目标词定位')
  const analyses = new Map(
    analysisModule.payload.questionAnalyses.map((analysis) => [analysis.questionKey, analysis]),
  )
  const lexical: LexicalOutput = {
    schemaVersion: 'lexical-output.v1',
    pronunciationText: pronunciationModule.payload,
    senses: lexicalModule.payload.senses.map((sense) => ({
      senseKey: sense.senseKey,
      position: sense.position,
      partOfSpeech: sense.partOfSpeech,
      definitionZh: sense.definitionZh,
      definitionEn: sense.definitionEn,
      usageNote: sense.usageNoteZh,
      examples: sense.examples.map(({ exampleKey: _exampleKey, ...example }) => example),
    })),
    relatedWords: relatedModule.payload.items.map((item) => ({
      term: item.term,
      relation: item.relation === 'confusable' ? ('collocation' as const) : item.relation,
      note: item.noteZh,
    })),
  }
  const lexicalSenseByKey = new Map(lexical.senses.map((sense) => [sense.senseKey, sense]))
  const exercise: GeneratedExerciseOutput = {
    schemaVersion: 'exercise-output.v1',
    anchorReading: {
      contextId: readingModule.payload.contextKey,
      title: readingModule.payload.title.en,
      titleZh: readingModule.payload.title.zh,
      paragraphs: readingModule.payload.paragraphs.map((paragraph) => paragraph.textEn),
      translationZh: readingModule.payload.paragraphs
        .map((paragraph) => paragraph.translationZh)
        .join('\n\n'),
      wordCount: readingModule.payload.wordCount,
      targetOccurrences: readingModule.payload.targetOccurrences.map((occurrence) => ({
        paragraph:
          readingModule.payload.paragraphs.find(
            (paragraph) => paragraph.paragraphKey === occurrence.paragraphKey,
          )?.position ?? 1,
        text: occurrence.text,
      })),
      originalityStatement: readingModule.payload.originalityStatement,
    },
    questions: practiceModule.payload.questions.map((question) => {
      const analysis = analyses.get(question.questionKey)
      if (!analysis) throw new TypeError(`题目 ${question.questionKey} 缺少深入解析`)
      const base = {
        questionKey: question.questionKey,
        position: question.position,
        focus:
          question.focus === 'reading-comprehension'
            ? ('reading_comprehension' as const)
            : ('vocabulary_in_context' as const),
        context: {
          contextKey: question.context.contextKey,
          text: question.context.text.en,
          translationZh: question.context.text.zh,
          targetText: question.context.targetText,
        },
        prompt: question.prompt.en,
        promptZh: question.prompt.zh,
        explanationZh: analysis.answerExplanationZh,
        evidence: {
          quote: analysis.evidence[0]?.quote ?? projectionEvidence,
          explanationZh: analysis.evidence[0]?.explanationZh ?? analysis.coreAnalysisZh,
        },
        ...(question.senseKey ? { senseKey: question.senseKey } : {}),
        ...(question.focus === 'vocabulary-in-context' && question.senseKey
          ? (() => {
              const sense = lexicalSenseByKey.get(question.senseKey)
              const example = sense?.examples[0]
              if (!sense || !example) {
                throw new TypeError(`词汇题 ${question.questionKey} 缺少可投影的词义学习支持`)
              }
              return {
                learningSupport: {
                  definitionZh: sense.definitionZh,
                  example: {
                    sentence: example.sentence,
                    translationZh: example.translationZh,
                  },
                  additionalMeanings: lexical.senses
                    .filter((item) => item.senseKey !== sense.senseKey)
                    .map((item) => ({
                      senseKey: item.senseKey,
                      definitionZh: item.definitionZh,
                    })),
                  confusionNoteZh: sense.usageNote,
                },
              }
            })()
          : {}),
      }
      if (question.questionType === 'true-false.v1') {
        return {
          ...base,
          format: 'true_false' as const,
          answer: question.answer.value,
          explanationAnswer: question.answer.value,
        }
      }
      return {
        ...base,
        format: 'single_choice' as const,
        answer: question.answer.optionKey,
        explanationAnswerKey: question.answer.optionKey,
        options: question.options.map((option) => ({
          key: option.optionKey,
          text: option.text.en,
          translationZh: option.text.zh,
        })),
        optionAnalyses: analysis.optionAnalyses,
        distractorComparison: (() => {
          if (!analysis.distractorComparison) {
            throw new TypeError(`单选题 ${question.questionKey} 缺少最强迷惑项对比`)
          }
          return analysis.distractorComparison
        })(),
      }
    }),
    originalityStatement: readingModule.payload.originalityStatement,
  }
  const lexicalNode = packageValue.generationMetadata.nodes.find(
    (node) => node.nodeKey === 'lexical',
  )
  const exerciseNode = packageValue.generationMetadata.nodes.find(
    (node) => node.nodeKey === 'reading-assets',
  )
  return adminContentPackageSchema.parse({
    schemaVersion: 'content-package.v1',
    lexical,
    exercise,
    editorialLearningPriority:
      learningPriorityModule?.moduleType === 'learning-priority'
        ? learningPriorityModule.payload
        : null,
    generationMetadata: {
      ...(packageValue.generationMetadata.generationRunId
        ? { generationRunId: packageValue.generationMetadata.generationRunId }
        : {}),
      providerCallIds: packageValue.generationMetadata.providerCallIds,
      inputHash: packageValue.generationMetadata.inputHash,
      lexicalOutputHash: hashGeneratedContent(lexical),
      exerciseOutputHash: hashGeneratedContent(exercise),
      stageIds: {},
      stageSummaries: {
        lexical: {
          validation: 'passed',
          repairCount: lexicalNode?.repairCount ?? 0,
        },
        exercise: {
          validation: 'passed',
          repairCount: exerciseNode?.repairCount ?? 0,
        },
      },
      totalInputTokens: packageValue.generationMetadata.totalInputTokens,
      totalOutputTokens: packageValue.generationMetadata.totalOutputTokens,
      totalCacheTokens: packageValue.generationMetadata.totalCacheTokens,
      totalCostMicros: packageValue.generationMetadata.totalCostMicros,
      totalLatencyMs: packageValue.generationMetadata.totalLatencyMs,
    },
  })
}

export function projectContentPackageV2ToAdminReadModel(
  packageValue: ContentPackageV2,
): AdminContentReadModel {
  const content = projectContentPackageV2ToAdminDto(packageValue)
  const exercise = projectGeneratedExerciseOutput(content.exercise)
  return adminContentReadModelSchema.parse({
    ...content,
    exercise,
    generationMetadata: {
      ...content.generationMetadata,
      exerciseOutputHash: hashGeneratedContent(exercise),
    },
  })
}
