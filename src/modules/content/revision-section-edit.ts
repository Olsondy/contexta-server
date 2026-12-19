import { z } from 'zod'
import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import { ContentServiceError } from '@/modules/content/service-contracts'

export const revisionSectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pronunciation') }),
  z.strictObject({ kind: z.literal('sense'), senseKey: z.string().min(1).max(120) }),
  z.strictObject({ kind: z.literal('related') }),
  z.strictObject({ kind: z.literal('reading') }),
  z.strictObject({ kind: z.literal('question'), questionKey: z.string().min(1).max(120) }),
])
export type RevisionSection = z.infer<typeof revisionSectionSchema>
export type RevisionSectionField = {
  name: string
  label: string
  value: string
  group: string
  multiline: boolean
  options?: Array<{ value: string; label: string }>
}
export type RevisionSectionForm = {
  section: RevisionSection
  title: string
  fields: RevisionSectionField[]
  note?: string
}

const parts = [
  ['noun', '名词'],
  ['verb', '动词'],
  ['adjective', '形容词'],
  ['adverb', '副词'],
  ['preposition', '介词'],
  ['conjunction', '连词'],
  ['pronoun', '代词'],
  ['interjection', '感叹词'],
  ['other', '其他'],
] as const
const relations = [
  ['synonym', '近义词'],
  ['antonym', '反义词'],
  ['derivative', '派生词'],
  ['collocation', '搭配'],
  ['confusable', '易混词'],
] as const
function choices(values: readonly (readonly [string, string])[]) {
  return values.map(([value, label]) => ({ value, label }))
}

/** Bind only editable values; business keys, positions and module identity never come from the form. */
function sectionBindings(modules: ContentModule[], section: RevisionSection) {
  const fields: RevisionSectionField[] = []
  const setters = new Map<string, (value: string) => void>()
  let title = ''
  let note: string | undefined
  let finish = () => {}
  function field(
    name: string,
    label: string,
    value: string,
    set: (value: string) => void,
    group: string,
    multiline = false,
    options?: RevisionSectionField['options'],
  ) {
    fields.push({ name, label, value, group, multiline, ...(options ? { options } : {}) })
    setters.set(name, set)
  }
  if (section.kind === 'pronunciation') {
    const module = modules.find((item) => item.moduleType === 'pronunciation')
    if (!module) return null
    title = '编辑发音文本'
    for (const [key, label] of [
      ['ipa', '通用音标'],
      ['us', '美式发音文本'],
      ['uk', '英式发音文本'],
    ] as const) {
      field(
        key,
        label,
        module.payload[key],
        (value) => {
          module.payload[key] = value
        },
        '发音',
      )
    }
  } else if (section.kind === 'sense') {
    const module = modules.find((item) => item.moduleType === 'lexical')
    const sense = module?.payload.senses.find((item) => item.senseKey === section.senseKey)
    if (!sense) return null
    title = '编辑词义与例句'
    field(
      'partOfSpeech',
      '词性',
      sense.partOfSpeech,
      (value) => {
        sense.partOfSpeech = value as typeof sense.partOfSpeech
      },
      '词义',
      false,
      choices(parts),
    )
    for (const [key, label] of [
      ['definitionZh', '中文释义'],
      ['definitionEn', '英文释义'],
      ['usageNoteZh', '用法说明'],
    ] as const) {
      field(
        key,
        label,
        sense[key],
        (value) => {
          sense[key] = value
        },
        '词义',
        true,
      )
    }
    for (const example of sense.examples) {
      for (const [key, label] of [
        ['sentence', '英文例句'],
        ['translationZh', '例句翻译'],
        ['targetText', '目标词'],
      ] as const) {
        field(
          `example.${example.exampleKey}.${key}`,
          label,
          example[key],
          (value) => {
            example[key] = value
          },
          `例句 ${example.position}`,
          key !== 'targetText',
        )
      }
    }
  } else if (section.kind === 'related') {
    const module = modules.find((item) => item.moduleType === 'related-vocabulary')
    if (!module) return null
    title = '编辑相关词汇'
    for (const item of module.payload.items) {
      const group = `相关词 ${item.position}`
      field(
        `${item.relatedWordKey}.relation`,
        '关系',
        item.relation,
        (value) => {
          item.relation = value as typeof item.relation
        },
        group,
        false,
        choices(relations),
      )
      for (const [key, label] of [
        ['term', '相关词'],
        ['meaningZh', '中文释义'],
        ['noteZh', '关系说明'],
      ] as const) {
        field(
          `${item.relatedWordKey}.${key}`,
          label,
          item[key],
          (value) => {
            item[key] = value
          },
          group,
          key !== 'term',
        )
      }
    }
  } else if (section.kind === 'reading') {
    const module = modules.find((item) => item.moduleType === 'anchor-reading')
    if (!module) return null
    title = '编辑词卡阅读'
    field(
      'title.en',
      '英文标题',
      module.payload.title.en,
      (value) => {
        module.payload.title.en = value
      },
      '标题',
    )
    field(
      'title.zh',
      '中文标题',
      module.payload.title.zh,
      (value) => {
        module.payload.title.zh = value
      },
      '标题',
    )
    for (const paragraph of module.payload.paragraphs) {
      field(
        `${paragraph.paragraphKey}.textEn`,
        '英文正文',
        paragraph.textEn,
        (value) => {
          paragraph.textEn = value
        },
        `段落 ${paragraph.position}`,
        true,
      )
      field(
        `${paragraph.paragraphKey}.translationZh`,
        '中文翻译',
        paragraph.translationZh,
        (value) => {
          paragraph.translationZh = value
        },
        `段落 ${paragraph.position}`,
        true,
      )
    }
    field(
      'originalityStatement',
      '原创说明',
      module.payload.originalityStatement,
      (value) => {
        module.payload.originalityStatement = value
      },
      '原创说明',
      true,
    )
    finish = () => {
      module.payload.wordCount = module.payload.paragraphs
        .flatMap((paragraph) => paragraph.textEn.trim().split(/\s+/u))
        .filter(Boolean).length
    }
    note = '更改英文标题或正文后，需要重新生成阅读音频。仅修改中文翻译不会影响音频。'
  } else {
    const module = modules.find((item) => item.moduleType === 'practice-set')
    const question = module?.payload.questions.find(
      (item) => item.questionKey === section.questionKey,
    )
    const deep = modules.find((item) => item.moduleType === 'deep-analysis')
    const analysis = deep?.payload.questionAnalyses.find(
      (item) => item.questionKey === section.questionKey,
    )
    if (!question || !analysis) return null
    title = `编辑第 ${question.position} 题`
    field(
      'context.en',
      '英文语境',
      question.context.text.en,
      (value) => {
        question.context.text.en = value
      },
      '题目语境',
      true,
    )
    field(
      'context.zh',
      '语境翻译',
      question.context.text.zh,
      (value) => {
        question.context.text.zh = value
      },
      '题目语境',
      true,
    )
    field(
      'targetText',
      '目标词',
      question.context.targetText,
      (value) => {
        question.context.targetText = value
      },
      '题目语境',
    )
    for (const key of ['en', 'zh'] as const) {
      field(
        `prompt.${key}`,
        key === 'en' ? '英文题干' : '题干翻译',
        question.prompt[key],
        (value) => {
          question.prompt[key] = value
        },
        '题干',
        true,
      )
    }
    if (question.questionType === 'single-choice.v1') {
      const options = question.options.map((option) => ({
        value: option.optionKey,
        label: option.optionKey.toUpperCase(),
      }))
      for (const option of question.options) {
        for (const key of ['en', 'zh'] as const) {
          field(
            `option.${option.optionKey}.${key}`,
            key === 'en' ? '英文选项' : '选项翻译',
            option.text[key],
            (value) => {
              option.text[key] = value
            },
            `选项 ${option.optionKey.toUpperCase()}`,
            true,
          )
        }
      }
      field(
        'answer',
        '正确答案',
        question.answer.optionKey,
        (value) => {
          question.answer.optionKey = value
        },
        '答案',
        false,
        options,
      )
      const comparison = analysis.distractorComparison
      if (!comparison) return null
      field(
        'distractor',
        '最强干扰项',
        comparison.distractorOptionKey,
        (value) => {
          comparison.distractorOptionKey = value
        },
        '答案',
        false,
        options,
      )
      for (const item of analysis.optionAnalyses) {
        field(
          `analysis.${item.optionKey}`,
          `选项 ${item.optionKey.toUpperCase()} 解析`,
          item.analysisZh,
          (value) => {
            item.analysisZh = value
          },
          '选项解析',
          true,
        )
      }
      for (const [key, label] of [
        ['overviewZh', '总体对比'],
        ['correctPointZh', '正确选项依据'],
        ['distractorPointZh', '干扰项问题'],
        ['conclusionZh', '对比结论'],
      ] as const) {
        field(
          `comparison.${key}`,
          label,
          comparison[key],
          (value) => {
            comparison[key] = value
          },
          '干扰项对比',
          true,
        )
      }
      finish = () => {
        if (comparison.distractorOptionKey === question.answer.optionKey) {
          throw new ContentServiceError('正确答案与最强干扰项不能相同', 'VALIDATION_FAILED', {
            distractor: ['请选择不同于正确答案的选项'],
          })
        }
        comparison.correctOptionKey = question.answer.optionKey
        for (const item of analysis.optionAnalyses) {
          item.role =
            item.optionKey === question.answer.optionKey
              ? 'correct'
              : item.optionKey === comparison.distractorOptionKey
                ? 'strongest-distractor'
                : 'excluded'
        }
      }
    } else {
      for (const key of ['en', 'zh'] as const) {
        field(
          `statement.${key}`,
          key === 'en' ? '英文判断陈述' : '判断陈述翻译',
          question.statement[key],
          (value) => {
            question.statement[key] = value
          },
          '判断陈述',
          true,
        )
      }
      field(
        'answer',
        '正确答案',
        String(question.answer.value),
        (value) => {
          question.answer.value = value === 'true'
        },
        '答案',
        false,
        choices([
          ['true', '正确'],
          ['false', '错误'],
        ]),
      )
    }
    for (const [key, label] of [
      ['coreAnalysisZh', '核心分析'],
      ['answerExplanationZh', '答案解析'],
    ] as const) {
      field(
        key,
        label,
        analysis[key],
        (value) => {
          analysis[key] = value
        },
        '解析',
        true,
      )
    }
    for (const [index, evidence] of analysis.evidence.entries()) {
      field(
        `evidence.${index}.quote`,
        '语境原文证据',
        evidence.quote,
        (value) => {
          evidence.quote = value
        },
        `证据 ${index + 1}`,
        true,
      )
      field(
        `evidence.${index}.explanationZh`,
        '证据说明',
        evidence.explanationZh,
        (value) => {
          evidence.explanationZh = value
        },
        `证据 ${index + 1}`,
        true,
      )
    }
    note =
      '更改英文语境后，需要重新生成本题音频。词义学习支持随所引用的词义与例句更新，请在“词条与阅读”中编辑。'
  }
  return { form: { section, title, fields, ...(note ? { note } : {}) }, setters, finish }
}

export function getRevisionSectionForm(
  modules: ContentModule[],
  section: RevisionSection,
): RevisionSectionForm | null {
  return sectionBindings(modules, section)?.form ?? null
}

export function applyRevisionSectionEdit(
  modules: ContentModule[],
  section: RevisionSection,
  values: Record<string, string>,
): ContentModule[] {
  const edited = structuredClone(modules)
  const bindings = sectionBindings(edited, section)
  if (!bindings) throw new ContentServiceError('编辑区域不存在，请刷新后重试', 'INVALID_STATE')
  const fieldErrors: Record<string, string[]> = {}
  for (const field of bindings.form.fields) {
    const value = values[field.name]?.trim()
    if (!value || value.length > 20_000)
      fieldErrors[field.name] = [`请填写${field.label}，最多 20000 字符`]
    else if (field.options && !field.options.some((option) => option.value === value))
      fieldErrors[field.name] = [`请选择有效的${field.label}`]
    else bindings.setters.get(field.name)?.(value)
  }
  if (Object.keys(values).some((key) => !bindings.setters.has(key))) {
    throw new ContentServiceError('表单包含不属于当前区域的字段', 'VALIDATION_FAILED')
  }
  if (Object.keys(fieldErrors).length)
    throw new ContentServiceError('请检查标出的字段', 'VALIDATION_FAILED', fieldErrors)
  bindings.finish()
  return edited
}
