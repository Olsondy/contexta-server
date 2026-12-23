import { randomUUID } from 'node:crypto'
import type {
  ContentGenerationAdapter,
  ProviderContentInput,
  ProviderGenerateOptions,
  ProviderGenerationRequest,
  ProviderGenerationResult,
} from '@/modules/content/generation/adapter'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import type {
  GeneratedContentQuestion,
  GeneratedExerciseOutput,
  LexicalOutput,
} from '@/modules/content/generation/contracts'

function lexicalOutput(input: ProviderContentInput): LexicalOutput {
  const lemma = input.word.lemma
  return {
    schemaVersion: 'lexical-output.v1',
    // A fixed IPA placeholder: the mock never claims a real pronunciation, but must pass the
    // same single-IPA validation as real output.
    pronunciationText: {
      ipa: '/mɑk/',
      us: '/mɑk/',
      uk: '/mɒk/',
    },
    senses: [
      {
        senseKey: 'sense-1',
        position: 1,
        partOfSpeech: 'adjective',
        definitionZh: `${lemma} 的内部试运行词义候选`,
        definitionEn: `Internal trial definition candidate for ${lemma}.`,
        usageNote: '仅用于验证结构和工作流；必须由编辑补充并复核真实用法。',
        examples: [
          {
            position: 1,
            sentence: `Digital displays are ${lemma} in large railway stations.`,
            translationZh: '数字显示屏在大型火车站里随处可见。',
            targetText: lemma,
          },
          {
            position: 2,
            sentence: `The once rare material became ${lemma} in household products.`,
            translationZh: '这种曾经罕见的材料后来广泛存在于家用产品中。',
            targetText: lemma,
          },
        ],
      },
    ],
    relatedWords: [
      { term: `${lemma}-related`, relation: 'derivative', note: '内部试运行相关词占位。' },
    ],
  }
}

function exerciseOutput(input: ProviderContentInput): GeneratedExerciseOutput {
  const lemma = input.word.lemma
  const paragraph1 = `At a coastal research center, planners noticed that ${lemma} digital sensors had become part of every routine. The devices recorded temperature, water levels, and equipment use, allowing the team to compare small changes over several months. Because the tools were so common, new volunteers often treated their readings as background information rather than evidence that required careful interpretation.`
  const paragraph2 =
    'During one storm, however, a damaged sensor reported an unusual pattern. A technician checked the original measurements before the group changed its schedule, and the review prevented a costly mistake. The episode reminded the team that even familiar systems need regular scrutiny. Useful technology can support good decisions, but only when people understand its limits and verify surprising results. Afterward, supervisors added a short verification step to every weekly meeting and training session.'
  const transferText = `In a different office, ${lemma} reminder screens helped employees notice routine safety checks without interrupting their work.`
  // Each question gets its own scene so the mock passes the independent-context rule (ADR 0025).
  const scenes = [
    ['harbor office', 'tide charts', 'dock workers', 'unload cargo', 'dawn'],
    ['mountain clinic', 'patient files', 'nurses', 'sort medicine', 'lunch'],
    ['city library', 'return slips', 'volunteers', 'shelve novels', 'closing'],
    ['river ferry', 'boarding passes', 'deckhands', 'secure ropes', 'departure'],
    ['school kitchen', 'menu cards', 'cooks', 'prepare soup', 'recess'],
    ['museum archive', 'catalog labels', 'curators', 'restore paintings', 'opening'],
    ['bus depot', 'route sheets', 'drivers', 'inspect brakes', 'rush hour'],
    ['farm cooperative', 'seed packets', 'growers', 'plant barley', 'rainfall'],
    ['theater workshop', 'costume tags', 'tailors', 'mend jackets', 'rehearsal'],
    ['airport tower', 'flight strips', 'controllers', 'clear runways', 'sunset'],
    ['hospital ward', 'visitor badges', 'porters', 'move beds', 'midnight'],
    ['village bakery', 'order notes', 'bakers', 'shape loaves', 'sunrise'],
    ['hilltop observatory', 'star maps', 'astronomers', 'align lenses', 'nightfall'],
    ['postal center', 'parcel stickers', 'clerks', 'weigh boxes', 'noon'],
    ['railway yard', 'signal logs', 'engineers', 'couple wagons', 'dusk'],
    ['wildlife park', 'feeding charts', 'keepers', 'clean enclosures', 'feeding time'],
    ['textile factory', 'thread spools', 'weavers', 'repair looms', 'shift change'],
    ['radio newsroom', 'script folders', 'editors', 'check quotes', 'broadcast'],
    ['county courthouse', 'case folders', 'ushers', 'seat jurors', 'recess'],
    ['botanical greenhouse', 'watering tags', 'gardeners', 'prune orchids', 'evening'],
  ] as const
  const questionContext = (
    position: number,
    focus: 'reading_comprehension' | 'vocabulary_in_context',
  ) => {
    const [place, things, people, task, moment] =
      scenes[(position - 1) % scenes.length] ?? scenes[0]
    return focus === 'vocabulary_in_context'
      ? `Inside the ${place}, ${lemma} ${things} sat beside every desk, so the ${people} could ${task} before ${moment} without asking anyone.`
      : `Inside the ${place}, ${lemma} ${things} sat beside every desk, so the ${people} could ${task} before ${moment}. Because the ${things} looked ordinary, newcomers ignored them at first. Later a supervisor showed how the ${things} recorded each change, and the ${people} began checking them daily, which prevented a costly delay.`
  }
  const readingEvidence = {
    common:
      'Because the tools were so common, new volunteers often treated their readings as background information rather than evidence that required careful interpretation.',
    verification:
      'A technician checked the original measurements before the group changed its schedule, and the review prevented a costly mistake.',
    conclusion:
      'Useful technology can support good decisions, but only when people understand its limits and verify surprising results.',
    change:
      'Afterward, supervisors added a short verification step to every weekly meeting and training session.',
  }
  const learningSupport = {
    definitionZh: `${lemma} 的内部试运行词义候选`,
    example: {
      sentence: `Digital displays are ${lemma} in large railway stations.`,
      translationZh: '数字显示屏在大型火车站里随处可见。',
    },
    additionalMeanings: [],
    confusionNoteZh: '内部试运行候选用于检查语境词义与易混用法结构，仍需人工复核语言质量。',
  }
  const singleChoice = (inputQuestion: {
    position: number
    focus: 'reading_comprehension' | 'vocabulary_in_context'
    contextRef: 'anchor-reading' | 'transfer-office'
    prompt: string
    answer: 'a' | 'b' | 'c' | 'd'
    explanationZh: string
    evidence: string
    options: Array<{ key: 'a' | 'b' | 'c' | 'd'; text: string; translationZh: string }>
  }): GeneratedContentQuestion => {
    const strongestDistractor =
      inputQuestion.options.find((option) => option.key !== inputQuestion.answer)?.key ?? 'b'
    const contextText = questionContext(inputQuestion.position, inputQuestion.focus)
    return {
      questionKey: `question-${inputQuestion.position}`,
      position: inputQuestion.position,
      format: 'single_choice',
      focus: inputQuestion.focus,
      context: {
        contextKey: `question-context-${inputQuestion.position}`,
        text: contextText,
        translationZh: `这是第 ${inputQuestion.position} 题的独立原创双语语境。`,
        targetText: lemma,
      },
      prompt: inputQuestion.prompt,
      promptZh: `第 ${inputQuestion.position} 题：请根据语境选择最合适的答案。`,
      answer: inputQuestion.answer,
      explanationAnswerKey: inputQuestion.answer,
      explanationZh: inputQuestion.explanationZh,
      evidence: {
        quote: contextText,
        explanationZh: '所引句子直接支持该题答案。',
      },
      ...(inputQuestion.focus === 'vocabulary_in_context'
        ? { senseKey: 'sense-1', learningSupport }
        : {}),
      options: inputQuestion.options,
      optionAnalyses: inputQuestion.options.map((option) => ({
        optionKey: option.key,
        role:
          option.key === inputQuestion.answer
            ? ('correct' as const)
            : option.key === strongestDistractor
              ? ('strongest-distractor' as const)
              : ('excluded' as const),
        analysisZh:
          option.key === inputQuestion.answer
            ? inputQuestion.explanationZh
            : '该选项不能由所引用的语境证据完整支持。',
      })),
      distractorComparison: {
        correctOptionKey: inputQuestion.answer,
        distractorOptionKey: strongestDistractor,
        overviewZh: '结合题干限定与原文证据比较正确项和最强迷惑项。',
        correctPointZh: inputQuestion.explanationZh,
        distractorPointZh: '该迷惑项与语境局部相关，但不满足题干的完整限定。',
        conclusionZh: '以能够被原文直接支持且完整回答题干的选项为准。',
      },
    }
  }

  const questionTemplates: GeneratedContentQuestion[] = [
    singleChoice({
      position: 1,
      focus: 'reading_comprehension',
      contextRef: 'anchor-reading',
      prompt: 'What is the main purpose of the passage?',
      answer: 'b',
      explanationZh: '文章通过传感器事件说明，常见系统仍需要理解、核验和持续检查。',
      evidence: readingEvidence.conclusion,
      options: [
        {
          key: 'a',
          text: 'To argue that all digital sensors should be removed',
          translationZh: '主张移除所有数字传感器',
        },
        {
          key: 'b',
          text: 'To show why familiar systems still require careful verification',
          translationZh: '说明熟悉的系统仍需认真核验',
        },
        {
          key: 'c',
          text: 'To compare the prices of several research tools',
          translationZh: '比较多种研究工具的价格',
        },
        {
          key: 'd',
          text: 'To describe a storm without discussing human decisions',
          translationZh: '只描述风暴而不讨论人的决策',
        },
      ],
    }),
    singleChoice({
      position: 2,
      focus: 'reading_comprehension',
      contextRef: 'anchor-reading',
      prompt: 'What did the technician do before the group changed its schedule?',
      answer: 'c',
      explanationZh: '技术员先核对原始测量数据，避免了代价高昂的错误。',
      evidence: readingEvidence.verification,
      options: [
        {
          key: 'a',
          text: 'Replaced every sensor immediately',
          translationZh: '立即更换所有传感器',
        },
        { key: 'b', text: 'Cancelled the training program', translationZh: '取消培训计划' },
        { key: 'c', text: 'Checked the original measurements', translationZh: '核对原始测量数据' },
        { key: 'd', text: 'Ignored the unusual pattern', translationZh: '忽略异常模式' },
      ],
    }),
    singleChoice({
      position: 3,
      focus: 'reading_comprehension',
      contextRef: 'anchor-reading',
      prompt: 'What can be inferred about the new volunteers?',
      answer: 'a',
      explanationZh: '他们因设备过于常见而低估了读数需要解释和核验。',
      evidence: readingEvidence.common,
      options: [
        {
          key: 'a',
          text: 'They sometimes underestimated the need to interpret routine data',
          translationZh: '他们有时低估了日常数据需要解释',
        },
        {
          key: 'b',
          text: 'They designed the damaged sensor',
          translationZh: '他们设计了损坏的传感器',
        },
        {
          key: 'c',
          text: 'They refused to use any technology',
          translationZh: '他们拒绝使用任何技术',
        },
        {
          key: 'd',
          text: 'They had worked at the center for many years',
          translationZh: '他们已在中心工作多年',
        },
      ],
    }),
    singleChoice({
      position: 4,
      focus: 'reading_comprehension',
      contextRef: 'anchor-reading',
      prompt: 'Why does the passage mention the weekly verification step?',
      answer: 'd',
      explanationZh: '该细节说明团队把事故教训转化成了持续的工作流程。',
      evidence: readingEvidence.change,
      options: [
        {
          key: 'a',
          text: 'To introduce a different research center',
          translationZh: '引入另一个研究中心',
        },
        {
          key: 'b',
          text: 'To prove that meetings caused the sensor failure',
          translationZh: '证明会议导致传感器故障',
        },
        {
          key: 'c',
          text: 'To show that the storm ended all research',
          translationZh: '说明风暴终止了所有研究',
        },
        {
          key: 'd',
          text: 'To illustrate a lasting procedural change',
          translationZh: '说明一项持续性的流程改变',
        },
      ],
    }),
    singleChoice({
      position: 5,
      focus: 'vocabulary_in_context',
      contextRef: 'anchor-reading',
      prompt: `In the first paragraph, ${lemma} most nearly describes sensors that are what?`,
      answer: 'a',
      explanationZh: '上下文说明这些传感器已进入每项日常工作，因此强调广泛、常见的状态。',
      evidence: `planners noticed that ${lemma} digital sensors had become part of every routine`,
      options: [
        {
          key: 'a',
          text: 'Widely present in ordinary routines',
          translationZh: '广泛存在于日常流程中',
        },
        { key: 'b', text: 'Available only during emergencies', translationZh: '只在紧急情况可用' },
        { key: 'c', text: 'Hidden from every employee', translationZh: '对所有员工隐藏' },
        { key: 'd', text: 'Too expensive to operate', translationZh: '运行成本过高' },
      ],
    }),
    singleChoice({
      position: 6,
      focus: 'vocabulary_in_context',
      contextRef: 'anchor-reading',
      prompt: `Which phrase best preserves the contextual meaning of ${lemma} digital sensors?`,
      answer: 'c',
      explanationZh: '“present throughout the center”保留了目标词在本文中表示广泛存在的含义。',
      evidence: `planners noticed that ${lemma} digital sensors had become part of every routine`,
      options: [
        { key: 'a', text: 'recently purchased sensors', translationZh: '最近购买的传感器' },
        { key: 'b', text: 'temporarily damaged sensors', translationZh: '暂时损坏的传感器' },
        {
          key: 'c',
          text: 'sensors present throughout the center',
          translationZh: '遍布中心的传感器',
        },
        {
          key: 'd',
          text: 'sensors reserved for one technician',
          translationZh: '仅供一名技术员使用的传感器',
        },
      ],
    }),
    singleChoice({
      position: 7,
      focus: 'vocabulary_in_context',
      contextRef: 'transfer-office',
      prompt: `What does ${lemma} suggest about the reminder screens in the office context?`,
      answer: 'b',
      explanationZh: '迁移语境把屏幕描述为日常工作中普遍存在的提醒工具。',
      evidence: transferText,
      options: [
        { key: 'a', text: 'They appeared only once a year', translationZh: '它们每年只出现一次' },
        {
          key: 'b',
          text: 'They were common across the workplace',
          translationZh: '它们在工作场所很常见',
        },
        {
          key: 'c',
          text: 'They were difficult to notice because they were broken',
          translationZh: '它们因损坏而难以注意',
        },
        {
          key: 'd',
          text: 'They replaced every safety procedure',
          translationZh: '它们取代了所有安全流程',
        },
      ],
    }),
    singleChoice({
      position: 8,
      focus: 'vocabulary_in_context',
      contextRef: 'transfer-office',
      prompt: `Which situation contrasts most clearly with the use of ${lemma} in the transfer context?`,
      answer: 'd',
      explanationZh: '只在一处短暂出现与“普遍存在于办公环境”的含义形成最明显对比。',
      evidence: transferText,
      options: [
        {
          key: 'a',
          text: 'Screens appear in several shared rooms',
          translationZh: '屏幕出现在多个共享房间',
        },
        {
          key: 'b',
          text: 'Employees encounter reminders during routine work',
          translationZh: '员工在日常工作中看到提醒',
        },
        {
          key: 'c',
          text: 'The office uses reminders across different teams',
          translationZh: '办公室在不同团队中使用提醒',
        },
        {
          key: 'd',
          text: 'A single temporary sign appears in one corner',
          translationZh: '一个临时标牌只出现在一个角落',
        },
      ],
    }),
    {
      questionKey: 'question-9',
      position: 9,
      format: 'true_false',
      focus: 'reading_comprehension',
      context: {
        contextKey: 'question-context-9',
        text: questionContext(9, 'reading_comprehension'),
        translationZh: '这是第 9 题的独立原创双语语境。',
        targetText: lemma,
      },
      prompt: 'The team introduced a regular verification step after the sensor incident.',
      promptZh: '传感器事件发生后，团队引入了定期核验步骤。',
      answer: true,
      explanationAnswer: true,
      explanationZh: '原文明确说明主管随后在每周会议和培训中增加了核验步骤。',
      evidence: {
        quote: questionContext(9, 'reading_comprehension'),
        explanationZh: '该语境直接陈述了流程变化。',
      },
    },
    {
      questionKey: 'question-10',
      position: 10,
      format: 'true_false',
      focus: 'vocabulary_in_context',
      context: {
        contextKey: 'question-context-10',
        text: questionContext(10, 'vocabulary_in_context'),
        translationZh: '这是第 10 题的独立原创双语语境。',
        targetText: lemma,
      },
      prompt: `${lemma} describes reminder screens that appeared only once and were quickly removed.`,
      promptZh: `${lemma} 描述的是只出现一次并很快被移除的提醒屏幕。`,
      answer: false,
      explanationAnswer: false,
      explanationZh: '迁移语境描述的是融入日常工作的普遍提醒屏幕，而非一次性临时标牌。',
      evidence: {
        quote: questionContext(10, 'vocabulary_in_context'),
        explanationZh: '该语境体现屏幕在日常工作中的持续存在。',
      },
      senseKey: 'sense-1',
      learningSupport,
    },
  ]

  const blueprint = input.scheme.contentRules.questionBlueprint
  let nextQuestionPosition = 1
  const takeQuestions = (
    format: GeneratedContentQuestion['format'],
    focus: GeneratedContentQuestion['focus'],
    count: number,
  ): GeneratedContentQuestion[] => {
    const pool = questionTemplates.filter(
      (question) => question.format === format && question.focus === focus,
    )
    return Array.from({ length: count }, (_, index) => {
      const template = structuredClone(pool[index % pool.length])
      if (!template) throw new Error(`Mock question template missing for ${format}/${focus}`)
      const position = nextQuestionPosition++
      const cycle = Math.floor(index / pool.length)
      return {
        ...template,
        questionKey: `question-${position}`,
        position,
        context: {
          contextKey: `question-context-${position}`,
          text: questionContext(position, focus),
          translationZh: `这是第 ${position} 题的独立原创双语语境。`,
          targetText: lemma,
        },
        evidence: {
          quote: questionContext(position, focus),
          explanationZh: template.evidence.explanationZh,
        },
        prompt: cycle === 0 ? template.prompt : `${template.prompt} (variant ${cycle + 1})`,
        promptZh: cycle === 0 ? template.promptZh : `${template.promptZh}（变体 ${cycle + 1}）`,
      }
    })
  }
  const questions: GeneratedContentQuestion[] = [
    ...takeQuestions('single_choice', 'reading_comprehension', blueprint.readingSingleChoice),
    ...takeQuestions('single_choice', 'vocabulary_in_context', blueprint.vocabularySingleChoice),
    ...takeQuestions('true_false', 'reading_comprehension', blueprint.readingTrueFalse),
    ...takeQuestions('true_false', 'vocabulary_in_context', blueprint.vocabularyTrueFalse),
  ]
  return {
    schemaVersion: 'exercise-output.v1',
    anchorReading: {
      contextId: 'anchor-reading',
      title: 'Checking Familiar Systems',
      titleZh: '核验熟悉的系统',
      paragraphs: [paragraph1, paragraph2],
      translationZh:
        '一家沿海研究中心广泛使用数字传感器。一次异常读数促使技术员核对原始数据，避免了错误决策。\n\n团队由此建立了持续核验日常系统的流程。本段为 Contexta 内部试运行原创候选，仅用于流程检查。',
      wordCount: [paragraph1, paragraph2].join(' ').split(/\s+/u).length,
      targetOccurrences: [{ paragraph: 1, text: input.word.lemma }],
      originalityStatement:
        'Original Contexta internal-trial practice content; not an official exam item.',
    },
    questions,
    originalityStatement:
      'Original Contexta internal-trial practice content; not an official exam item.',
  }
}

export class MockAgentContentGenerationProvider implements ContentGenerationAdapter {
  async generate(
    request: ProviderGenerationRequest,
    options: ProviderGenerateOptions,
  ): Promise<ProviderGenerationResult> {
    if (options.signal?.aborted) {
      throw new ProviderGenerationError({
        message: 'Mock provider call was cancelled',
        category: 'cancelled',
        retryable: false,
      })
    }

    const startedAt = new Date()
    const value = {
      schemaVersion: 'generated-content.v1' as const,
      lexical: lexicalOutput(request.input.contentInput),
      exercise: exerciseOutput(request.input.contentInput),
    }
    const completedAt = new Date()

    return {
      value,
      provider: 'mock',
      model: request.model,
      supplierRequestId: `mock-${randomUUID()}`,
      finishReason: 'stop',
      usage: {
        inputTokens: 100,
        outputTokens: 200,
        cacheTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
      },
      billedCostMicros: 0,
      billedCurrency: 'CNY',
      costSource: 'provider_reported',
      priceCatalogVersionId: null,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      latencyMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
      metadata: { mock: true },
    }
  }
}

export const mockAgentContentGenerationProvider = new MockAgentContentGenerationProvider()
