import { describe, expect, it } from 'vitest'
import {
  type ContentModule,
  sealContentModule,
} from '@/modules/content/generation/content-modules/registry'
import type { GeneratedContentOutput } from '@/modules/content/generation/contracts'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import type { QualityInspectionInput, QualityReport } from '@/modules/content/quality/contracts'
import {
  balanceAnswerPositions,
  qualityGateErrors,
} from '@/modules/content/quality/generation-gate'
import { inspectContentQuality } from '@/modules/content/quality/inspect'
import { optionLetterReference, statementQuestionForm } from '@/modules/content/quality/text'
import { revisionContentHash } from '@/modules/content/revision-content-hash'
import { validGenerationInput } from './fixtures/generation-input'

const lemma = 'ubiquitous'
const standardRef = { standardKey: 'short-training', standardVersion: 'short-training.v2' }
const scenes = [
  'In the library, ubiquitous reminder screens helped volunteers notice overdue returns before closing.',
  'Ubiquitous delivery robots now crowd the narrow paths between the science buildings every afternoon.',
  'Because charging cables were ubiquitous in the dorm, nobody bothered to bring a spare adapter.',
  'The museum guide joked that ubiquitous selfie sticks had changed how visitors moved through galleries.',
  'At the harbour, ubiquitous gulls waited beside the fish market while traders unloaded crates.',
  'During the festival, ubiquitous paper lanterns lit the riverside path long after sunset.',
  'Ubiquitous coffee carts on campus made it easy for tired students to grab breakfast quickly.',
  'In the old factory town, ubiquitous brick chimneys still marked where the mills once stood.',
]
const chinese = (length: number) => '这是经过人工核对的中文译文内容'.repeat(10).slice(0, length)

type Overrides = {
  pronunciation?: { ipa: string; us: string; uk: string }
  definitionEn?: string
  answerPositions?: number[]
  related?: Array<{ term: string; relation: 'synonym' | 'antonym' | 'derivative' | 'collocation' }>
  conclusionZh?: string
}

function singleChoice(index: number, answerPosition: number) {
  const position = index + 1
  const vocabulary = index % 2 === 0
  return {
    questionKey: `question-${position}`,
    position,
    questionType: 'single-choice.v1' as const,
    focus: vocabulary ? ('vocabulary-in-context' as const) : ('reading-comprehension' as const),
    context: {
      contextKey: `question-context-${position}`,
      text: {
        en: scenes[index] ?? '',
        zh: chinese(30),
      },
      targetText: lemma,
    },
    prompt: { en: `What does the context in item ${position} suggest?`, zh: `第 ${position} 题` },
    ...(vocabulary ? { senseKey: 'sense-1' } : {}),
    options: ['a', 'b', 'c', 'd'].map((key, optionIndex) => ({
      optionKey: `q${position}-${key}`,
      position: optionIndex + 1,
      text: { en: `Choice ${key} for item ${position}`, zh: `第 ${position} 题选项 ${key}` },
    })),
    answer: { optionKey: `q${position}-${['a', 'b', 'c', 'd'][answerPosition - 1]}` },
  }
}

function trueFalse(index: number, value: boolean) {
  const position = index + 1
  return {
    questionKey: `question-${position}`,
    position,
    questionType: 'true-false.v1' as const,
    focus: 'reading-comprehension' as const,
    context: {
      contextKey: `question-context-${position}`,
      text: {
        en: scenes[index] ?? '',
        zh: chinese(30),
      },
      targetText: lemma,
    },
    prompt: { en: `Judge statement ${position}.`, zh: `判断第 ${position} 题` },
    statement: {
      en: `The scene in item ${position} takes place indoors.`,
      zh: `第 ${position} 题场景在室内`,
    },
    answer: { value },
  }
}

function modules(overrides: Overrides = {}): ContentModule[] {
  const answerPositions = overrides.answerPositions ?? [1, 2, 3, 4]
  const questions = [
    ...answerPositions.map((answer, index) => singleChoice(index, answer)),
    ...[true, false, true, false].map((value, index) =>
      trueFalse(answerPositions.length + index, value),
    ),
  ]
  const paragraph = (start: number) =>
    Array.from({ length: 60 }, (_, index) =>
      index === 5 && start === 0 ? lemma : `item${start + index}`,
    ).join(' ')
  return [
    sealContentModule({
      moduleKey: 'lexical-main',
      moduleType: 'lexical',
      schemaVersion: 'lexical.v1',
      position: 1,
      payload: {
        senses: [
          {
            senseKey: 'sense-1',
            position: 1,
            partOfSpeech: 'adjective',
            definitionZh: '无处不在的；普遍存在的',
            definitionEn: overrides.definitionEn ?? 'Present, appearing, or found everywhere.',
            usageNoteZh: '用于描述在某个环境中随处可见的事物。',
            examples: [
              {
                exampleKey: 'example-1',
                position: 1,
                sentence: 'Digital displays are ubiquitous in large railway stations.',
                translationZh: '数字显示屏在大型火车站里随处可见。',
                targetText: lemma,
              },
              {
                exampleKey: 'example-2',
                position: 2,
                sentence: 'Plastic packaging became ubiquitous in household products.',
                translationZh: '塑料包装后来广泛存在于家用产品中。',
                targetText: lemma,
              },
            ],
          },
        ],
      },
    }),
    sealContentModule({
      moduleKey: 'pronunciation-main',
      moduleType: 'pronunciation',
      schemaVersion: 'pronunciation.v1',
      position: 2,
      payload: overrides.pronunciation ?? {
        ipa: '/juːˈbɪkwɪtəs/',
        us: '/juːˈbɪkwɪtəs/',
        uk: '/juːˈbɪkwɪtəs/',
      },
    }),
    sealContentModule({
      moduleKey: 'related-vocabulary-main',
      moduleType: 'related-vocabulary',
      schemaVersion: 'related-vocabulary.v1',
      position: 3,
      payload: {
        items: (
          overrides.related ?? [
            { term: 'widespread', relation: 'synonym' },
            { term: 'ubiquitous presence', relation: 'collocation' },
          ]
        ).map((item, index) => ({
          relatedWordKey: `related-${index + 1}`,
          position: index + 1,
          term: item.term,
          relation: item.relation,
          meaningZh: '相关释义',
          noteZh: '使用说明',
        })),
      },
    }),
    sealContentModule({
      moduleKey: 'anchor-reading-main',
      moduleType: 'anchor-reading',
      schemaVersion: 'anchor-reading.v1',
      position: 4,
      payload: {
        contextKey: 'context-main',
        title: { en: 'Screens Everywhere', zh: '无处不在的屏幕' },
        paragraphs: [0, 60].map((start, index) => ({
          paragraphKey: `paragraph-${index + 1}`,
          position: index + 1,
          textEn: paragraph(start),
          translationZh: chinese(90),
        })),
        wordCount: 120,
        targetOccurrences: [{ paragraphKey: 'paragraph-1', text: lemma, senseKey: 'sense-1' }],
        originalityStatement: 'Contexta 原创非官方语境练习候选。',
      },
    }),
    sealContentModule({
      moduleKey: 'practice-set-main',
      moduleType: 'practice-set',
      schemaVersion: 'practice-set.v1',
      position: 5,
      payload: { practiceSetKey: 'practice-main', questions },
    }),
    sealContentModule({
      moduleKey: 'deep-analysis-main',
      moduleType: 'deep-analysis',
      schemaVersion: 'deep-analysis.v1',
      position: 6,
      payload: {
        questionAnalyses: questions.map((question) => {
          const correct =
            question.questionType === 'single-choice.v1' ? question.answer.optionKey : undefined
          const distractor =
            question.questionType === 'single-choice.v1'
              ? question.options.find((option) => option.optionKey !== correct)?.optionKey
              : undefined
          return {
            questionKey: question.questionKey,
            coreAnalysisZh: '本题需要结合本题语境中的目标词判断其含义。',
            answerExplanationZh: '正确答案与本题语境的证据和词义保持一致，可以直接对照原文确认。',
            evidence: [
              {
                contextKey: question.context.contextKey,
                quote: lemma,
                explanationZh: '目标词出现在本题语境中。',
              },
            ],
            optionAnalyses:
              question.questionType === 'single-choice.v1'
                ? question.options.map((option) => ({
                    optionKey: option.optionKey,
                    role:
                      option.optionKey === correct
                        ? ('correct' as const)
                        : option.optionKey === distractor
                          ? ('strongest-distractor' as const)
                          : ('excluded' as const),
                    analysisZh: '选项分析。',
                  }))
                : [],
            ...(question.questionType === 'single-choice.v1' && correct && distractor
              ? {
                  distractorComparison: {
                    correctOptionKey: correct,
                    distractorOptionKey: distractor,
                    overviewZh: '对比概述。',
                    correctPointZh: '正确项要点。',
                    distractorPointZh: '干扰项要点。',
                    conclusionZh: overrides.conclusionZh ?? '结论。',
                  },
                }
              : {}),
          }
        }),
      },
    }),
  ] as ContentModule[]
}

function inspect(
  contentModules: ContentModule[],
  options: Partial<QualityInspectionInput> = {},
): QualityReport {
  return inspectContentQuality({
    revisionId: '00000000-0000-4000-8000-000000000001',
    lemma,
    contentStandardKey: standardRef.standardKey,
    contentStandardVersion: standardRef.standardVersion,
    storedContentHash: revisionContentHash(standardRef, contentModules),
    modules: contentModules,
    requirements: null,
    ...options,
  })
}

const ruleIds = (report: QualityReport) => report.findings.map((finding) => finding.ruleId)

describe('content quality inspection', () => {
  it('grades well-formed content as A with no penalized findings', () => {
    const report = inspect(modules())
    expect(report.findings.filter((finding) => finding.penalty > 0)).toEqual([])
    expect(report).toMatchObject({ grade: 'A', score: 100, action: 'sample_review' })
  })

  it('blocks content whose stored hash no longer matches its modules', () => {
    const report = inspect(modules(), { storedContentHash: 'f'.repeat(64) })
    expect(ruleIds(report)).toContain('GATE-HASH')
    expect(report).toMatchObject({ grade: 'F', score: null, action: 'must_fix' })
  })

  it('blocks content that cannot be parsed against its module schema', () => {
    const broken = modules().map((module) =>
      module.moduleType === 'lexical' ? { ...module, payload: { senses: [] } } : module,
    )
    const report = inspect(broken as ContentModule[])
    expect(ruleIds(report)).toEqual(['GATE-SCHEMA'])
    expect(report.grade).toBe('F')
  })

  it('blocks Chinese written into English fields and sends it to the generation repair', () => {
    const content = modules().map((module) => {
      if (module.moduleType === 'anchor-reading') {
        const { contentHash: _hash, ...rest } = module
        return sealContentModule({
          ...rest,
          payload: {
            ...module.payload,
            title: { en: '数字证据与能源预测', zh: '数字证据与能源预测' },
          },
        })
      }
      if (module.moduleType === 'practice-set') {
        const { contentHash: _hash, ...envelope } = module
        const [first, ...rest] = module.payload.questions
        if (first?.questionType !== 'single-choice.v1') throw new Error('fixture changed')
        const options = first.options.map((option, index) =>
          index === 0 ? { ...option, text: { en: '（果实或蔬菜的）果肉', zh: '果肉' } } : option,
        )
        return sealContentModule({
          ...envelope,
          payload: { ...module.payload, questions: [{ ...first, options }, ...rest] },
        })
      }
      return module
    })
    const report = inspect(content)
    const findings = report.findings.filter((finding) => finding.ruleId === 'LANG-EN-CJK')
    expect(findings.map((finding) => [finding.dimension, finding.locator.field])).toEqual([
      ['reading', 'title.en'],
      ['exercise', 'text.en'],
    ])
    expect(report).toMatchObject({ grade: 'F', action: 'must_fix' })
    expect(qualityGateErrors(lemma, content).map((error) => error.path)).toEqual([
      'exercise.anchorReading.title',
      'exercise.questions[questionKey=question-1].options',
    ])
  })

  it.each([
    {
      statement: { en: 'What did the team do after checking?', zh: '团队核对记录后做了什么？' },
      ruleId: 'EX-TF-OPEN-QUESTION',
      grade: 'C',
    },
    {
      statement: { en: 'The largest increase came last.', zh: '最大增幅发生在最后一个学期吗？' },
      ruleId: 'EX-TF-QUESTION',
      grade: 'A',
    },
  ])('sends a true/false question to the repair as $ruleId', ({ statement, ruleId, grade }) => {
    const content = modules().map((module) => {
      if (module.moduleType !== 'practice-set') return module
      const { contentHash: _hash, ...envelope } = module
      const questions = module.payload.questions.map((question) =>
        question.questionKey === 'question-5' && question.questionType === 'true-false.v1'
          ? { ...question, statement }
          : question,
      )
      return sealContentModule({ ...envelope, payload: { ...module.payload, questions } })
    })
    const report = inspect(content)
    expect(ruleIds(report).filter((id) => id.endsWith('QUESTION'))).toEqual([ruleId])
    expect(report.grade).toBe(grade)
    expect(qualityGateErrors(lemma, content).map((error) => error.path)).toEqual([
      'exercise.questions[questionKey=question-5]',
    ])
  })

  it('flags single-choice answers that all share one position and caps the grade at B', () => {
    const report = inspect(modules({ answerPositions: [2, 2, 2, 2] }))
    expect(ruleIds(report)).toContain('EX-ANSWER-SAME-POSITION')
    expect(report.grade).toBe('B')
    expect(report.statistics?.answerPositionCounts).toEqual({ 2: 4 })
  })

  it('suggests a local edit when determinate problems sit in pronunciation', () => {
    const report = inspect(
      modules({
        pronunciation: { ipa: '名词 /juːˈbɪkwɪtəs/', us: 'yoo-BIK-wi-tuhs', uk: '/juːˈbɪkwɪtəs/' },
      }),
    )
    expect(ruleIds(report)).toEqual(expect.arrayContaining(['PRON-CJK', 'PRON-NOT-IPA']))
    expect(report).toMatchObject({ grade: 'C', action: 'local_edit' })
  })

  it('flags self-referential definitions and collocations without the target word', () => {
    const report = inspect(
      modules({
        definitionEn: 'Being ubiquitous in every place.',
        related: [
          { term: 'widespread', relation: 'synonym' },
          { term: 'omnipresence', relation: 'collocation' },
        ],
      }),
    )
    expect(ruleIds(report)).toEqual(
      expect.arrayContaining(['LEX-SELF-DEFINITION', 'REL-COLLOCATION-NO-TARGET']),
    )
  })

  it('checks frozen scheme requirements only when they exist', () => {
    const withoutScheme = inspect(modules())
    expect(withoutScheme.notApplicableRules.map((rule) => rule.ruleId)).toEqual(
      expect.arrayContaining(['READ-SCHEME-LENGTH', 'EX-SCHEME-DISTRIBUTION']),
    )
    const withScheme = inspect(modules(), {
      requirements: {
        questionDistribution: {
          readingSingleChoice: 2,
          vocabularySingleChoice: 2,
          readingTrueFalse: 2,
          vocabularyTrueFalse: 2,
        },
        readingLength: { minWords: 150, maxWords: 200 },
      },
    })
    expect(ruleIds(withScheme)).toEqual(
      expect.arrayContaining(['EX-SCHEME-DISTRIBUTION', 'READ-SCHEME-LENGTH']),
    )
    expect(withScheme.grade).toBe('C')
  })

  it('flags explanations whose answer letter no longer matches the answer', () => {
    // Answers sit at A, B, C, D, so "应选 A" is right only for the first question.
    const report = inspect(modules({ conclusionZh: '应选 A，评委重视可靠证据。' }))
    const letters = report.findings.filter((finding) => finding.ruleId === 'AN-ANSWER-LETTER')
    expect(letters.map((finding) => finding.locator.questionKey)).toEqual([
      'question-2',
      'question-3',
      'question-4',
    ])
    expect(letters[0]?.locator.field).toBe('distractorComparison.conclusionZh')
    expect(report.grade).not.toBe('A')
  })

  it('reads the claimed letter, not the one it is compared with', () => {
    // Only the second question's answer is B.
    const report = inspect(modules({ conclusionZh: '因此 B 比 A 更准确，不能选择 C。' }))
    expect(
      report.findings
        .filter((finding) => finding.ruleId === 'AN-ANSWER-LETTER')
        .map((finding) => finding.locator.questionKey),
    ).toEqual(['question-1', 'question-3', 'question-4'])
  })

  it('accepts letters that match the answer and letters that are not answer claims', () => {
    for (const conclusionZh of [
      '不选 B，它把时间说反了。',
      '这里的 Plan B 指备用计划。',
      '现有证据不能支持 B 的绝对表述。',
      '应综合全部线索，而不是只依据 hours 选择A。',
    ]) {
      const report = inspect(modules({ conclusionZh }))
      expect(ruleIds(report), conclusionZh).not.toContain('AN-ANSWER-LETTER')
    }
  })

  it.each([
    ['C 比 A 更准确', null],
    ['C 比仅关注线路的 A 更准确', null],
    ['相比仅关注线路的 A，C 更准确', null],
    ['B 比仅关注线路的 A 更准确', 'B'],
    ['不能选 A，应选 C', null],
    ['不能选 A，应选 B', 'B'],
    ['综合整个语境，C 比仅关注线路的 A 更准确。', null],
    ['相比仅关注线路的 A，B 更准确。', 'B'],
    ['相比于仅关注线路的 A，C 选项更准确。', null],
    ['Ｃ 比仅关注线路的 Ａ 更准确。', null],
    ['C 比不能解释成本的 A 更准确。', null],
    ['不能选 A 但应选 C。', null],
    ['不能选 A 但应选 B。', 'B'],
    ['不能支持 A，应选 C。', null],
    ['不能支持 A 但应选 B。', 'B'],
    ['不能支持 A 仍应选 B。', 'B'],
    ['不能选 A 应选 B。', 'B'],
    ['证据不完整，应选 B。', 'B'],
    ['证据不完整但支持 B。', 'B'],
    ['不能认为 B 更准确。', null],
    ['不能支持 B 正确的结论。', null],
    ['不能随意选择 B，应选 C。', null],
    ['不能支持 B 比仅关注线路的 A 更准确。', null],
    ['并不是说 B 比仅关注线路的 A 更准确。', null],
    ['并非 C 比仅关注线路的 A 更准确。', null],
    ['不能认为 B 比仅关注线路的 A 更准确，应选 C。', null],
    ['不能认为 B 比仅关注线路的 A 更准确应选 C。', null],
    ['不能认为 C 比仅关注线路的 A 更准确应选 B。', 'B'],
    ['不是 B 比仅关注线路的 A 更准确，而是应选 C。', null],
    ['应综合全部线索，而不是只依据 hours 选择 A。应选 B。', 'B'],
    ['C 或 B 更准确。', null],
    ['C 或 B 比 A 更准确。', null],
    ['相比支持 A 的 B，C 更准确。', null],
    ['相比支持 A 的 B，C 更准确，但应选 B。', 'B'],
    ['相比支持 A 的 B，应选 C 更准确。', null],
    ['相比支持 A 的 B，应选 B 更准确。', 'B'],
    ['B 是否比 A 更准确，尚不能确定。', null],
    ['无法判断 B 比 A 更准确。', null],
    ['不一定 B 比 A 更准确。', null],
    ['不一定 B 更准确。', null],
    ['与前述方案相比，无法判断 C 或 B 更准确。', null],
    ['比起仅关注线路的 A 更准确的方案尚未确定。', null],
    ['比起仅关注线路的 A 更准确的方案尚未确定，但应选 B。', 'B'],
    ['C 比仅关注线路的 A 更准确，但应选 B。', 'B'],
    ['B 比仅关注线路的 A 更准确，但应选 C。', 'B'],
  ])('checks local answer assertions against C: %s', (conclusionZh, wrongLetter) => {
    const report = inspect(modules({ answerPositions: [3, 3, 3, 3], conclusionZh }))
    const findings = report.findings.filter((finding) => finding.ruleId === 'AN-ANSWER-LETTER')
    expect(report.rulesetVersion).toBe('quality-ruleset.v8')
    if (wrongLetter) {
      expect(findings).toHaveLength(4)
      expect(findings.map((finding) => finding.messageZh)).toEqual(
        Array(4).fill(`当前答案是 C，解析明确认定的答案是 ${wrongLetter}`),
      )
      expect(findings.every((finding) => finding.severity === 'major')).toBe(true)
    } else {
      expect(findings).toEqual([])
    }
  })

  it('keeps the hydrogen comparison as an A-grade regression with the answer at C', () => {
    const content = modules().map((module) =>
      module.moduleType === 'deep-analysis'
        ? sealContentModule({
            moduleKey: module.moduleKey,
            moduleType: module.moduleType,
            schemaVersion: module.schemaVersion,
            position: module.position,
            payload: {
              ...module.payload,
              questionAnalyses: module.payload.questionAnalyses.map((analysis) =>
                analysis.questionKey === 'question-3' && analysis.distractorComparison
                  ? {
                      ...analysis,
                      distractorComparison: {
                        ...analysis.distractorComparison,
                        conclusionZh: '综合整个语境，C 比仅关注线路的 A 更准确。',
                      },
                    }
                  : analysis,
              ),
            },
          })
        : module,
    )
    const report = inspect(content)
    expect(report).toMatchObject({ rulesetVersion: 'quality-ruleset.v8', grade: 'A' })
    expect(ruleIds(report)).not.toContain('AN-ANSWER-LETTER')
  })

  it.each([
    ['hunt', 'A', '应选 A，不能仅凭雪和跳跃这两个共同细节选择 B。'],
    ['consider', 'B', '应根据研究目的选择 B，而不能仅凭出现了安静这一描述选择 A。'],
    ['always', 'D', '当前条件支持 D，不足以支持 C。'],
    ['accessory', 'B', '应选能解释现有需求的 B，不能仅凭折叠这一细节选择 C。'],
    ['initiative', 'A', '选择有明确证据支持的 A，不能根据想象选择 C。'],
    ['clutch', 'A', '应依据具体练习行为选择A，而不能仅凭出行目的选择B。'],
    ['direct', 'D', '应依据当前搭配选择 D，不能仅凭数据比较的背景选择 A。'],
    ['approval q2', 'C', '现有调查支持 C，尚不足以支持 A。'],
    ['approval q4', 'D', '文中只有态度数据，所以 D 正确，不能据此选择 B。'],
    ['generic', 'B', '应根据访谈结果选择 B，而不能仅因路面也属于评估内容就选择 A。'],
    ['hygiene', 'A', '应根据具体行为选择 A，不能仅凭健康这一宽泛联系选择 B。'],
  ])('does not promote a rejected distractor to an answer: %s', (_lemma, answer, conclusionZh) => {
    const position = 'ABCD'.indexOf(answer) + 1
    const report = inspect(modules({ answerPositions: Array(4).fill(position), conclusionZh }))
    expect(ruleIds(report)).not.toContain('AN-ANSWER-LETTER')
  })

  it.each([
    ['不能凭出现了雪和跳跃就选择 A，应选 C。', null],
    ['不能仅根据想象选择 B，应选 C。', null],
    ['不能据此选择 A，但应选 B。', 'B'],
    ['不能仅因背景也属于评估内容就选择 A 应选 B。', 'B'],
    ['不能根据想象选择 A 而应根据实际行为选择 B。', 'B'],
    ['不能仅凭未说明来源的数据支持 B，应选 C。', null],
    ['不能根据想象支持 A，所以支持 B。', 'B'],
    ['尚不足以支持 A，应选 B。', 'B'],
    ['不足以支持 A 但支持 B。', 'B'],
    ['不足以支持 A 支持 B。', 'B'],
    ['不能选 A，仅凭当前证据选择 B。', 'B'],
    ['不能根据想象选择 A；应依据实际行为选择 B。', 'B'],
  ])('keeps reason-based negation local against C: %s', (conclusionZh, wrongLetter) => {
    const report = inspect(modules({ answerPositions: [3, 3, 3, 3], conclusionZh }))
    const findings = report.findings.filter((finding) => finding.ruleId === 'AN-ANSWER-LETTER')
    expect(findings).toHaveLength(wrongLetter ? 4 : 0)
    if (wrongLetter) {
      expect(findings.every((finding) => finding.messageZh.endsWith(`是 ${wrongLetter}`))).toBe(
        true,
      )
    }
  })

  it('caps repeated findings of one rule so a pattern cannot zero a dimension', () => {
    const report = inspect(
      modules({
        related: Array.from({ length: 6 }, (_, index) => ({
          term: `topic${index}`,
          relation: 'collocation' as const,
        })),
      }),
    )
    expect(ruleIds(report).filter((id) => id === 'REL-COLLOCATION-NO-TARGET')).toHaveLength(6)
    expect(report.dimensionScores.related).toBe(92)
  })
})

describe('true/false statement question form', () => {
  it.each([
    ['en', 'What did the recordings reveal about the two user groups?', 'open'],
    ['en', 'The message uses “indicator” to refer to what?', 'open'],
    ['en', 'The email says the change is substantial. What does this mean?', 'open'],
    ['en', 'Does “budget” here mean to allocate money for a purpose?', 'yes_no'],
    ['en', 'According to the clause, can a member transfer responsibility?', 'yes_no'],
    ['en', 'When sales fell, did managers change the allocation?', 'yes_no'],
    ['en', 'The user will review the update. Is this statement correct?', null],
    ['en', 'The user will review the update. True or false?', null],
    ['en', 'What does the user review? True or false?', 'open'],
    ['en', 'The guide explains what staff should do when adding results.', null],
    ['zh', '根据采访，委员会为什么要求收集更多数据？', 'open'],
    ['zh', '这条消息是否表示备用面包车可用？', 'yes_no'],
    ['zh', '团队会在讨论之前汇总结果。这一说法正确吗？', null],
    ['zh', '团队会在讨论之前汇总结果。对还是错？', null],
    ['zh', '指南说明了员工应当如何添加结果。', null],
  ] as const)('reads %s “%s” as %s', (language, text, form) => {
    expect(statementQuestionForm(text, language)).toBe(form)
  })
})

describe('true/false explanation verdict', () => {
  const withExplanation = (value: boolean, explanation: string) =>
    modules().map((module) => {
      const { contentHash: _hash, ...envelope } = module
      if (module.moduleType === 'practice-set') {
        const questions = module.payload.questions.map((question) =>
          question.questionKey === 'question-5' && question.questionType === 'true-false.v1'
            ? { ...question, answer: { value } }
            : question,
        )
        return sealContentModule({ ...envelope, payload: { ...module.payload, questions } })
      }
      if (module.moduleType === 'deep-analysis') {
        const questionAnalyses = module.payload.questionAnalyses.map((analysis) =>
          analysis.questionKey === 'question-5'
            ? { ...analysis, answerExplanationZh: explanation }
            : analysis,
        )
        return sealContentModule({ ...envelope, payload: { questionAnalyses } })
      }
      return module
    }) as ContentModule[]

  // The first four are real drafts whose key was wrong.
  it.each([
    [false, '判断正确而非题干所要求的错误陈述。account for 在这里表示把较安静成员考虑进去。'],
    [false, '句子以天气保持干燥为条件，要求使用相同顺序；因此该说法与语境一致。'],
    [false, '说只要先讨论这些内容，成员就能理解它们；因此该判断正确，不是说只有部分成员会理解。'],
    [false, '该陈述正确地把 evolution 的主体理解为能源计划，表示计划逐步发生变化。'],
    [false, '陈述正确。留言要求在送达前搬走箱子，但没有说明由谁搬。'],
    [true, '陈述错误。通知要求先登记再领取，与语境一致的是登记在前。'],
  ])('reports a key of %s against “%s”', (value, explanation) => {
    const content = withExplanation(value, explanation)
    const report = inspect(content)
    expect(ruleIds(report)).toContain('AN-TF-CONFLICT')
    expect(report.grade).toBe('C')
    expect(qualityGateErrors(lemma, content).map((error) => error.path)).toEqual([
      'exercise.questions[questionKey=question-5]',
    ])
  })

  it.each([
    [false, '陈述正确理解了 implication 所指的可能影响，但把两件事的顺序颠倒了。'],
    [false, '题干准确复述了词义，但把发言者换成了参加者。'],
    [false, '陈述错误。原文说教练评价步速，陈述换成了参加者。'],
    [true, '陈述正确。留言者只说可能，并没有断言陈述错误的那种结果。'],
    [true, '帖子明确建议未来比较同时纳入天气、经验和可用时间。'],
  ])('accepts a key of %s with “%s”', (value, explanation) => {
    const content = withExplanation(value, explanation)
    expect(ruleIds(inspect(content))).not.toContain('AN-TF-CONFLICT')
    expect(qualityGateErrors(lemma, content)).toEqual([])
  })
})

describe('option letter references', () => {
  it('finds letters used as option references inside Chinese prose', () => {
    for (const text of [
      '应选 A，评委重视可靠证据。',
      'B 项说反了。',
      '排除A、C两项',
      '选项Ｄ不合语境',
    ]) {
      expect(optionLetterReference(text), text).not.toBeNull()
    }
  })

  it('ignores letters that belong to English words or labels', () => {
    for (const text of [
      '原文“A judge reviewed the evidence”说明证据可靠。',
      '这里的 Plan A 指原定计划。',
      '正确项与原文一致，干扰项把时间说反了。',
      'B2 级别的词汇。',
    ]) {
      expect(optionLetterReference(text), text).toBeNull()
    }
  })
})

describe('answer position balancing', () => {
  async function mockOutput() {
    const input = validGenerationInput()
    const result = await new MockAgentContentGenerationProvider().generate(
      { input: { contentInput: input } } as never,
      {} as never,
    )
    return { input, output: result.value as GeneratedContentOutput }
  }

  it('spreads correct answers over all four positions and remaps every key reference', async () => {
    const { input, output } = await mockOutput()
    const correctText = new Map(
      output.exercise.questions.flatMap((question) =>
        question.format === 'single_choice'
          ? [[question.questionKey, question.options.find((o) => o.key === question.answer)?.text]]
          : [],
      ),
    )

    const balanced = balanceAnswerPositions(output, input)
    const choices = balanced.exercise.questions.filter(
      (question) => question.format === 'single_choice',
    )

    expect(new Set(choices.map((q) => q.options.findIndex((o) => o.key === q.answer))).size).toBe(
      Math.min(4, choices.length),
    )
    for (const question of choices) {
      expect(question.options.map((option) => option.key)).toEqual(['a', 'b', 'c', 'd'])
      expect(question.options.find((o) => o.key === question.answer)?.text).toBe(
        correctText.get(question.questionKey),
      )
      expect(question.explanationAnswerKey).toBe(question.answer)
      expect(question.optionAnalyses.find((a) => a.role === 'correct')?.optionKey).toBe(
        question.answer,
      )
      expect(question.distractorComparison.correctOptionKey).toBe(question.answer)
    }
    expect(balanceAnswerPositions(balanced, input)).toEqual(balanced)
  })

  it('keeps the model order of a question whose prose still cites option letters', async () => {
    const { input, output } = await mockOutput()
    const lettered = structuredClone(output)
    for (const question of lettered.exercise.questions) {
      if (question.format === 'single_choice') {
        question.distractorComparison.conclusionZh = `应选 ${question.answer.toUpperCase()}。`
      }
    }
    expect(balanceAnswerPositions(lettered, input)).toEqual(lettered)
  })
})
