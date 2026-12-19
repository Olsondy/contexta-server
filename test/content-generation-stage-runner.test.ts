import { describe, expect, it } from 'vitest'
import type {
  ContentGenerationAdapter,
  ProviderGenerateOptions,
  ProviderGenerationRequest,
  ProviderGenerationResult,
} from '@/modules/content/generation/adapter'
import { projectContentPackageV2ToAdminDto } from '@/modules/content/generation/content-package-v2-adapter'
import type { GeneratedContentOutput } from '@/modules/content/generation/contracts'
import { SENSE_ALLOCATION_HEADING } from '@/modules/content/generation/creation-card'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import {
  renderContentRepairPrompt,
  runGenerationStages,
  stableGenerationCallId,
} from '@/modules/content/generation/stage-runner'
import { validGenerationInput } from './fixtures/generation-input'

class RecordingProvider implements ContentGenerationAdapter {
  readonly requests: ProviderGenerationRequest[] = []

  constructor(
    private readonly transform?: (
      result: ProviderGenerationResult,
      request: ProviderGenerationRequest,
    ) => ProviderGenerationResult,
  ) {}

  async generate(request: ProviderGenerationRequest, options: ProviderGenerateOptions) {
    this.requests.push(request)
    const result = await new MockAgentContentGenerationProvider().generate(request, options)
    return this.transform?.(result, request) ?? result
  }
}

function breakAnswerExplanation(result: ProviderGenerationResult): ProviderGenerationResult {
  const value = structuredClone(result.value) as GeneratedContentOutput
  const question = value.exercise.questions.find((item) => item.format === 'single_choice')
  if (question?.format === 'single_choice') question.explanationAnswerKey = 'wrong-answer'
  return { ...result, value }
}

describe('single-pass content generation runner', () => {
  it('uses one Provider call to produce one complete word package', async () => {
    const provider = new RecordingProvider()
    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual(['content_generate'])
    expect(provider.requests[0]).toMatchObject({
      expectedSchema: 'generated-content.v1',
      prompt: { content: 'Generate one complete generated-content.v1 candidate.' },
    })
    expect(
      result.status === 'succeeded'
        ? result.package.modules.find((module) => module.moduleType === 'practice-set')?.payload
            .questions
        : [],
    ).toHaveLength(10)
    if (result.status !== 'succeeded') throw new Error('complete generation must succeed')
    expect(
      result.package.generationMetadata.nodes
        .filter((node) =>
          ['lexical', 'reading-assets', 'practice-set', 'deep-analysis'].includes(node.nodeKey),
        )
        .every((node) => node.providerCallIds.includes(provider.requests[0]?.callId ?? '')),
    ).toBe(true)
  })

  it('gives each reading paragraph its own translation when the model used single line breaks', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.translationZh = '第一段译文。\n第二段译文。'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('complete generation must succeed')
    expect(provider.requests).toHaveLength(1)
    const reading = result.package.modules.find((module) => module.moduleType === 'anchor-reading')
    expect(
      reading?.moduleType === 'anchor-reading'
        ? reading.payload.paragraphs.map((paragraph) => paragraph.translationZh)
        : [],
    ).toEqual(['第一段译文。', '第二段译文。'])
  })

  it('asks for a repair when the translation cannot be matched to the paragraphs', async () => {
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return result
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.translationZh = '两段英文只对应这一段译文。'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt.content).toContain('anchorReading.translationZh')
  })

  it('reconstructs independent question contexts and vocabulary learning support', async () => {
    const input = validGenerationInput()
    const result = await runGenerationStages(input, new RecordingProvider())
    if (result.status !== 'succeeded') throw new Error('complete generation must succeed')

    const projection = projectContentPackageV2ToAdminDto(result.package)
    const vocabularyQuestions = projection.exercise.questions.filter(
      (question) => question.focus === 'vocabulary_in_context',
    )

    expect(
      new Set(projection.exercise.questions.map((question) => question.context.contextKey)).size,
    ).toBe(projection.exercise.questions.length)
    expect(vocabularyQuestions).toHaveLength(5)
    expect(vocabularyQuestions.every((question) => question.learningSupport)).toBe(true)
    expect(vocabularyQuestions[0]?.learningSupport?.definitionZh).toBe(
      projection.lexical.senses[0]?.definitionZh,
    )
  })

  it('canonicalizes derived counts, locators, and lexical support before validation', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.wordCount = 1
      value.exercise.anchorReading.targetOccurrences = [{ paragraph: 2, text: 'wrong-target' }]
      const vocabularyQuestion = value.exercise.questions.find(
        (question) => question.focus === 'vocabulary_in_context',
      )
      if (vocabularyQuestion?.learningSupport) {
        vocabularyQuestion.senseKey = 'missing-sense'
        vocabularyQuestion.learningSupport.definitionZh = 'rewritten definition'
        vocabularyQuestion.learningSupport.example = {
          sentence: 'rewritten example',
          translationZh: '被改写的例句',
        }
        Object.assign(vocabularyQuestion.learningSupport.example, {
          targetText: 'ubiquitous',
        })
      }
      const singleChoiceQuestion = value.exercise.questions.find(
        (question) => question.format === 'single_choice',
      )
      if (singleChoiceQuestion?.format === 'single_choice') {
        const optionKeyMap = new Map(
          singleChoiceQuestion.options.map((option) => [option.key, option.key.toUpperCase()]),
        )
        for (const option of singleChoiceQuestion.options) {
          option.key = optionKeyMap.get(option.key) ?? option.key
        }
        singleChoiceQuestion.answer =
          optionKeyMap.get(singleChoiceQuestion.answer) ?? singleChoiceQuestion.answer
        singleChoiceQuestion.explanationAnswerKey =
          optionKeyMap.get(singleChoiceQuestion.explanationAnswerKey) ??
          singleChoiceQuestion.explanationAnswerKey
        for (const analysis of singleChoiceQuestion.optionAnalyses) {
          analysis.optionKey = optionKeyMap.get(analysis.optionKey) ?? analysis.optionKey
        }
        singleChoiceQuestion.distractorComparison.correctOptionKey =
          optionKeyMap.get(singleChoiceQuestion.distractorComparison.correctOptionKey) ??
          singleChoiceQuestion.distractorComparison.correctOptionKey
        singleChoiceQuestion.distractorComparison.distractorOptionKey =
          optionKeyMap.get(singleChoiceQuestion.distractorComparison.distractorOptionKey) ??
          singleChoiceQuestion.distractorComparison.distractorOptionKey
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(1)
  })

  it('records the target word as written when it only appears capitalized', async () => {
    const capitalize = (text: string) => text.replaceAll(/\bubiquitous/gi, 'Ubiquitous')
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.paragraphs =
        value.exercise.anchorReading.paragraphs.map(capitalize)
      const vocabularyQuestion = value.exercise.questions.find(
        (question) => question.focus === 'vocabulary_in_context',
      )
      if (!vocabularyQuestion) throw new Error('fixture must include a vocabulary question')
      vocabularyQuestion.context.text = capitalize(vocabularyQuestion.context.text)
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('a capitalized target must still compile')
    const projection = projectContentPackageV2ToAdminDto(result.package)
    expect(projection.exercise.anchorReading.targetOccurrences.map((item) => item.text)).toEqual(
      expect.arrayContaining(['Ubiquitous']),
    )
    const question = projection.exercise.questions.find(
      (item) => item.focus === 'vocabulary_in_context',
    )
    expect(question?.context.targetText).toBe('Ubiquitous')
  })

  it('rewrites model identifiers into content keys and keeps every reference aligned', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      const sense = value.lexical.senses[0]
      if (!sense) throw new Error('fixture must have a sense')
      const original = sense.senseKey
      sense.senseKey = 'Abandon.Give_Up'
      value.exercise.anchorReading.contextId = 'reading.main'
      for (const question of value.exercise.questions) {
        question.questionKey = `q.${question.position}`
        if (question.senseKey === original) question.senseKey = 'Abandon.Give_Up'
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('identifier rewrite must succeed')
    expect(provider.requests).toHaveLength(1)
    const lexical = result.package.modules.find((module) => module.moduleType === 'lexical')
    expect(lexical?.payload.senses[0]).toMatchObject({
      senseKey: 'abandon-give-up',
      examples: [
        { exampleKey: 'abandon-give-up-example-1' },
        { exampleKey: 'abandon-give-up-example-2' },
      ],
    })
    const practice = result.package.modules.find((module) => module.moduleType === 'practice-set')
    const keys = practice?.payload.questions.map((question) => question.questionKey)
    expect(keys?.[0]).toBe('q-1')
    expect(
      practice?.payload.questions
        .filter((question) => question.focus === 'vocabulary-in-context')
        .every((question) => question.senseKey === 'abandon-give-up'),
    ).toBe(true)
  })

  it.each([
    ['accepts', 'reading_comprehension', 1],
    ['repairs', 'vocabulary_in_context', 2],
  ] as const)('%s a %s context without the target word', async (_, focus, calls) => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.questions = value.exercise.questions.map((question) =>
        question.focus === focus
          ? JSON.parse(JSON.stringify(question).replaceAll('ubiquitous', 'common'))
          : question,
      )
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(provider.requests).toHaveLength(calls)
    if (focus === 'reading_comprehension') {
      if (result.status !== 'succeeded') throw new Error('a reading context may omit the word')
      const practice = result.package.modules.find((item) => item.moduleType === 'practice-set')
      const reading = practice?.payload.questions.filter(
        (question) => question.focus === 'reading-comprehension',
      )
      expect(reading?.length).toBeGreaterThan(0)
      for (const question of reading ?? []) {
        expect(question.context.targetText).toBe('ubiquitous')
        expect(question.context.text.en).not.toContain('ubiquitous')
      }
    }
  })

  it('places an originality statement written beside the exercise without a repair', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      const statement = value.exercise.originalityStatement
      Reflect.deleteProperty(value.exercise, 'originalityStatement')
      Reflect.deleteProperty(value.exercise.anchorReading, 'originalityStatement')
      Reflect.set(value, 'originalityStatement', statement)
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('a misplaced statement must be placed')
    expect(provider.requests).toHaveLength(1)
  })

  it('packages an evidence quote that differs from its context only in punctuation', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      for (const question of value.exercise.questions) {
        question.evidence.quote = `${question.evidence.quote.replace(/[.,;:!?]+$/u, '')}!”`
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('a punctuation-only quote must package')
    expect(provider.requests).toHaveLength(1)
    const practice = result.package.modules.find((item) => item.moduleType === 'practice-set')
    const analysis = result.package.modules.find((item) => item.moduleType === 'deep-analysis')
    const contexts = new Map(
      (practice?.payload.questions ?? []).map((question) => [
        question.context.contextKey,
        question.context.text.en,
      ]),
    )
    const evidence = (analysis?.payload.questionAnalyses ?? []).flatMap((item) => item.evidence)
    expect(evidence.length).toBeGreaterThan(0)
    for (const item of evidence) expect(contexts.get(item.contextKey)).toContain(item.quote)
  })

  it('reads a focus that folds in the question format as that focus', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      for (const question of value.exercise.questions) {
        Reflect.set(question, 'focus', `${question.focus.split('_')[0]}_${question.format}`)
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('a folded focus must resolve')
    expect(provider.requests).toHaveLength(1)
  })

  it('reads an option cited by its exact text as that option', async () => {
    let expected: string[] = []
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      expected = []
      for (const question of value.exercise.questions) {
        if (question.format !== 'single_choice') continue
        const correct = question.options.find((option) => option.key === question.answer)
        if (!correct) throw new Error('fixture answer must be an option key')
        expected.push(correct.text)
        question.answer = ` ${correct.text} `
        question.explanationAnswerKey = correct.text
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    if (result.status !== 'succeeded') throw new Error('option text must resolve to its key')
    expect(provider.requests).toHaveLength(1)
    const practice = result.package.modules.find((module) => module.moduleType === 'practice-set')
    const answered = practice?.payload.questions.flatMap((question) =>
      question.questionType === 'single-choice.v1'
        ? [
            question.options.find((option) => option.optionKey === question.answer.optionKey)?.text
              .en,
          ]
        : [],
    )
    expect(answered).toEqual(expected)
  })

  it('asks for a repair when an answer matches no option key or text', async () => {
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return result
      const value = structuredClone(result.value) as GeneratedContentOutput
      const question = value.exercise.questions.find((item) => item.format === 'single_choice')
      const correct = question?.options.find((option) => option.key === question.answer)
      if (!question || !correct) throw new Error('fixture must have a single-choice question')
      question.answer = `${correct.text} instead`
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt.content).toContain('ANSWER_INVALID')
  })

  it('asks for a repair when an identifier cannot be rewritten into a content key', async () => {
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return result
      const value = structuredClone(result.value) as GeneratedContentOutput
      const question = value.exercise.questions[0]
      if (question) question.questionKey = '第一题'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
    expect(provider.requests[1]?.prompt.content).toContain('IDENTIFIER_INVALID')
  })

  it('keeps only Scheme facts in the minimum Provider DTO', async () => {
    const provider = new RecordingProvider()
    const input = validGenerationInput()

    await runGenerationStages(input, provider)

    expect(Object.keys(provider.requests[0]?.input.contentInput ?? {}).sort()).toEqual([
      'approvedContexts',
      'scheme',
      'word',
    ])
    const serialized = JSON.stringify(provider.requests[0]?.input)
    expect(serialized).not.toContain('admin-test')
    expect(serialized).not.toContain('routingSnapshot')
    expect(serialized).not.toContain('promptSnapshot')
    expect(serialized).not.toContain('createdAt')
  })

  it('uses a changed twenty-question Scheme without a hardcoded ten-question total', async () => {
    const input = validGenerationInput()
    input.scheme.contentRules.questionBlueprint = {
      readingSingleChoice: 8,
      vocabularySingleChoice: 8,
      readingTrueFalse: 2,
      vocabularyTrueFalse: 2,
    }
    const result = await runGenerationStages(input, new RecordingProvider())

    expect(result.status).toBe('succeeded')
    expect(
      result.status === 'succeeded'
        ? result.package.modules.find((module) => module.moduleType === 'practice-set')?.payload
            .questions
        : [],
    ).toHaveLength(20)
  })

  it('uses only the frozen model and Prompt Pack snapshot', async () => {
    const input = validGenerationInput()
    input.routingSnapshot.content.model = 'batch-selected-model'
    input.promptTemplates.task = 'Frozen complete-content prompt.'
    const provider = new RecordingProvider((result, request) => ({
      ...result,
      model: request.model,
    }))

    await runGenerationStages(input, provider)

    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]).toMatchObject({
      model: 'batch-selected-model',
      prompt: { content: 'Frozen complete-content prompt.' },
    })
  })

  it('uses at most one configured repair for a repairable complete-output failure', async () => {
    const provider = new RecordingProvider((result, request) =>
      request.operation === 'content_generate' ? breakAnswerExplanation(result) : result,
    )

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
    expect(provider.requests[1]?.prompt.content).not.toContain('{{candidate}}')
    expect(provider.requests[1]?.prompt.content).not.toContain('{{errors}}')
    expect(provider.requests[1]?.prompt.content).toContain(
      validGenerationInput().promptTemplates.task,
    )
    expect(provider.requests[1]?.prompt.content).toContain('ANSWER_EXPLANATION_MISMATCH')
    expect(provider.requests[1]?.prompt.content).toContain(
      'anchorReading.wordCount 必须用 paragraphs 合并后按空白分词重新计算',
    )
    expect(provider.requests[1]?.prompt.content).toContain(
      'learningSupport 的 definitionZh、example 和 additionalMeanings 必须逐字复制',
    )
    expect(provider.requests[1]?.prompt.content).toContain('允许逐字引用的 lexical 清单')
    expect(provider.requests[1]?.prompt.content).toContain('"senseKey":"sense-1"')
    const rules = validGenerationInput().scheme.contentRules
    expect(provider.requests[1]?.prompt.content).toContain(
      `主阅读：${rules.anchorReading.minWords}–${rules.anchorReading.maxWords} 个英文词`,
    )
    expect(provider.requests[1]?.prompt.content).toMatch(/本次只改：第 \d+ 题/u)
  })

  it('does not tell a repair to keep an area the errors ask it to change', () => {
    const input = validGenerationInput()
    const prompt = renderContentRepairPrompt(
      input.promptTemplates.repair,
      input.promptTemplates.task,
      {},
      [
        {
          code: 'TARGET_WORD_MISSING',
          path: 'questions[3].context.targetText',
          message: 'x',
          repairable: true,
        },
        {
          code: 'BLUEPRINT_MISMATCH',
          path: 'anchorReading.paragraphs',
          message: 'x',
          repairable: true,
        },
      ],
      input.scheme.contentRules,
    )

    expect(prompt).toContain('本次只改：第 4 题；主阅读。未列出的其他题目和词义内容逐字保留原值')
  })

  it('asks for a quality repair but keeps the valid draft when the repair comes back broken', async () => {
    let copied = ''
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return breakAnswerExplanation(result)
      const value = structuredClone(result.value) as GeneratedContentOutput
      const question = value.exercise.questions.find(
        (item) => item.focus === 'vocabulary_in_context',
      )
      copied = value.exercise.anchorReading.paragraphs[0]?.split('. ')[0] ?? ''
      copied = `${copied}.`
      if (question) {
        question.context.text = copied
        question.evidence.quote = copied
      }
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
    expect(provider.requests[1]?.prompt.content).toContain('QUALITY_RULE_VIOLATION')
    if (result.status !== 'succeeded') return
    const practice = result.package.modules.find((module) => module.moduleType === 'practice-set')
    expect(JSON.stringify(practice)).toContain(copied)
  })

  it('asks once to fix the sense allocation and keeps the valid draft if it stays off', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      const sense = value.lexical.senses[0]
      if (sense) value.lexical.senses.push({ ...sense, senseKey: 'sense-extra', position: 2 })
      return { ...result, value }
    })
    const base = validGenerationInput()
    const input = {
      ...base,
      promptTemplates: {
        ...base.promptTemplates,
        task: `${base.promptTemplates.task}\n${SENSE_ALLOCATION_HEADING}：`,
      },
    }

    const result = await runGenerationStages(input, provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
    expect(provider.requests[1]?.prompt.content).toContain('SENSE_ALLOCATION_MISMATCH')
  })

  it('sends lexical and exercise problems to the single repair together', async () => {
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return result
      const broken = breakAnswerExplanation(result)
      const value = broken.value as GeneratedContentOutput
      const example = value.lexical.senses[0]?.examples[0]
      if (example) example.sentence = 'This sentence leaves the target out.'
      return broken
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt.content).toContain('TARGET_WORD_MISSING')
    expect(provider.requests[1]?.prompt.content).toContain('ANSWER_EXPLANATION_MISMATCH')
  })

  it('does not repair a non-repairable official-content claim', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.originalityStatement =
        'This is an official TOEFL question from TPO.'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result).toMatchObject({
      status: 'failed',
      stage: 'content',
      errors: expect.arrayContaining([
        expect.objectContaining({ code: 'COPYRIGHT_FORBIDDEN', repairable: false }),
      ]),
    })
    expect(provider.requests).toHaveLength(1)
  })

  it('fails without a repair call when the Provider text could not be parsed', async () => {
    const provider = new RecordingProvider((result) => ({
      ...result,
      value: '{"schemaVersion":"generated-content.v1","lexical":{',
    }))

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result).toMatchObject({
      status: 'failed',
      stage: 'content',
      errors: [{ code: 'OUTPUT_NOT_JSON', repairable: false }],
    })
    expect(provider.requests).toHaveLength(1)
  })

  it('reports the answer and validation result of each call that was rejected or repaired', async () => {
    const diagnostics: unknown[] = []
    const provider = new RecordingProvider((result, request) =>
      request.operation === 'content_generate'
        ? { ...breakAnswerExplanation(result), responseText: 'first answer' }
        : { ...result, responseText: 'repaired answer', syntaxRepairCount: 1 },
    )

    const result = await runGenerationStages(validGenerationInput(), provider, {
      callbacks: { onProviderCallDiagnostics: (item) => void diagnostics.push(item) },
    })

    expect(result.status).toBe('succeeded')
    expect(diagnostics).toEqual([
      {
        callId: provider.requests[0]?.callId,
        responseText: 'first answer',
        validationErrors: [expect.objectContaining({ code: 'ANSWER_EXPLANATION_MISMATCH' })],
      },
      {
        callId: provider.requests[1]?.callId,
        responseText: 'repaired answer',
        validationErrors: [],
      },
    ])
  })

  it('reports nothing for a call that passed validation untouched', async () => {
    const diagnostics: unknown[] = []

    await runGenerationStages(validGenerationInput(), new RecordingProvider(), {
      callbacks: { onProviderCallDiagnostics: (item) => void diagnostics.push(item) },
    })

    expect(diagnostics).toEqual([])
  })

  it('repairs an exam name written into the output instead of failing outright', async () => {
    const provider = new RecordingProvider((result, request) => {
      if (request.operation !== 'content_generate') return result
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.originalityStatement =
        'Original practice text designed around 雅思 writing scenarios.'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
    expect(provider.requests[1]?.prompt.content).toContain('UNSUPPORTED_EXAM_FACT')
    expect(provider.requests[1]?.prompt.content).toContain('删除这些名称')
    expect(provider.requests[1]?.prompt.content).toContain('（雅思）')
  })

  it('fails when the repaired output still names an exam', async () => {
    const provider = new RecordingProvider((result) => {
      const value = structuredClone(result.value) as GeneratedContentOutput
      value.exercise.anchorReading.originalityStatement =
        'Original practice text designed around 雅思 writing scenarios.'
      return { ...result, value }
    })

    const result = await runGenerationStages(validGenerationInput(), provider)

    expect(result).toMatchObject({
      status: 'failed',
      errors: expect.arrayContaining([expect.objectContaining({ code: 'UNSUPPORTED_EXAM_FACT' })]),
    })
    expect(provider.requests).toHaveLength(2)
  })

  it('resumes a fully validated output without another Provider call', async () => {
    let content: GeneratedContentOutput | undefined
    await runGenerationStages(validGenerationInput(), new MockAgentContentGenerationProvider(), {
      callbacks: {
        onStageSucceeded(_stage, output) {
          content = output
        },
      },
    })
    if (!content) throw new Error('fixture content stage must succeed')
    content.exercise.anchorReading.wordCount = 1
    const provider = new RecordingProvider()

    const result = await runGenerationStages(validGenerationInput(), provider, {
      resumeContent: content,
    })

    expect(result.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(0)
  })

  it('reserves limits before the optional repair call', async () => {
    const input = validGenerationInput()
    input.routingSnapshot.maxCalls = 1
    const provider = new RecordingProvider((result, request) =>
      request.operation === 'content_generate' ? breakAnswerExplanation(result) : result,
    )

    await expect(runGenerationStages(input, provider)).rejects.toMatchObject({
      code: 'CALL_LIMIT_EXCEEDED',
      stage: 'content',
    })
    expect(provider.requests.map((request) => request.operation)).toEqual(['content_generate'])
  })

  it('keeps generate and repair after an earlier call came back empty', async () => {
    const provider = new RecordingProvider((result, request) =>
      request.operation === 'content_generate' ? breakAnswerExplanation(result) : result,
    )

    const result = await runGenerationStages(validGenerationInput(), provider, {
      previousUsage: { callCount: 0, unansweredCallCount: 1, totalTokens: 0, totalCostMicros: 0 },
    })

    expect(result.status).toBe('succeeded')
    expect(provider.requests.map((request) => request.operation)).toEqual([
      'content_generate',
      'content_repair',
    ])
  })

  it('stops once empty calls reach the job attempt limit', async () => {
    const input = validGenerationInput()
    const provider = new RecordingProvider()

    await expect(
      runGenerationStages(input, provider, {
        previousUsage: {
          callCount: 0,
          unansweredCallCount: input.routingSnapshot.executionPolicy.maxJobAttempts,
          totalTokens: 0,
          totalCostMicros: 0,
        },
      }),
    ).rejects.toMatchObject({ code: 'CALL_LIMIT_EXCEEDED' })
    expect(provider.requests).toHaveLength(0)
  })

  it('caps the repair output allowance to the remaining run token budget', async () => {
    const input = validGenerationInput()
    input.routingSnapshot.maxTotalTokens = 16_000
    const provider = new RecordingProvider((result, request) =>
      request.operation === 'content_generate' ? breakAnswerExplanation(result) : result,
    )

    const result = await runGenerationStages(input, provider)

    expect(result.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]?.maxOutputTokens).toBeGreaterThan(0)
    expect(provider.requests[1]?.maxOutputTokens).toBeLessThan(
      provider.requests[0]?.maxOutputTokens ?? 0,
    )
  })

  it('uses stable call IDs from the persisted Run attempt', async () => {
    const runId = '00000000-0000-4000-8000-000000000099'
    const provider = new RecordingProvider()

    await runGenerationStages(validGenerationInput(), provider, {
      createCallId: (operation) => stableGenerationCallId({ runId, attempt: 2, operation }),
    })

    expect(provider.requests[0]?.callId).toBe(
      stableGenerationCallId({ runId, attempt: 2, operation: 'content_generate' }),
    )
  })

  it('accepts a response model alias while preserving requested and returned model IDs', async () => {
    const input = validGenerationInput()
    input.routingSnapshot.content.model = 'gemini-3.8-flash-high'
    const provider = new RecordingProvider((result) => ({
      ...result,
      model: 'gemini-3.8-flash',
    }))
    const recorded: Array<{ requested: string; returned: string }> = []

    const result = await runGenerationStages(input, provider, {
      callbacks: {
        onProviderCall(call) {
          recorded.push({ requested: call.request.model, returned: call.result.model })
        },
      },
    })

    expect(result.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]?.model).toBe('gemini-3.8-flash-high')
    expect(recorded).toEqual([{ requested: 'gemini-3.8-flash-high', returned: 'gemini-3.8-flash' }])
    expect(input.routingSnapshot.content.model).toBe('gemini-3.8-flash-high')
  })

  it('rejects a Provider identity that differs from the frozen route', async () => {
    const provider = new RecordingProvider((result) => ({
      ...result,
      provider: 'unexpected-provider',
    }))

    await expect(runGenerationStages(validGenerationInput(), provider)).rejects.toMatchObject({
      category: 'rejected',
      retryable: false,
    })
  })
})
