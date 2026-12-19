import { beforeAll, describe, expect, it } from 'vitest'
import { sealContentModule } from '@/modules/content/generation/content-modules/registry'
import {
  type ContentPackageV2,
  contentPackageV2Schema,
} from '@/modules/content/generation/content-package-v2'
import { projectContentPackageV2ToAdminReadModel } from '@/modules/content/generation/content-package-v2-adapter'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import {
  applyRevisionSectionEdit,
  getRevisionSectionForm,
  type RevisionSection,
} from '@/modules/content/revision-section-edit'
import { validGenerationInput } from './fixtures/generation-input'

let content: ContentPackageV2
beforeAll(async () => {
  const result = await runGenerationStages(
    validGenerationInput(),
    new MockAgentContentGenerationProvider(),
  )
  if (result.status !== 'succeeded') throw new Error('Expected mock content')
  content = result.package
})

function valuesFor(section: RevisionSection) {
  const form = getRevisionSectionForm(content.modules, section)
  if (!form) throw new Error('Expected an editable section')
  return Object.fromEntries(form.fields.map((field) => [field.name, field.value]))
}
function editedPackage(section: RevisionSection, values: Record<string, string>) {
  const modules = applyRevisionSectionEdit(content.modules, section, values).map(
    ({ moduleKey, moduleType, schemaVersion, position, payload }) =>
      sealContentModule({ moduleKey, moduleType, schemaVersion, position, payload }),
  )
  return contentPackageV2Schema.parse({ ...content, modules })
}
function questions() {
  const module = content.modules.find((item) => item.moduleType === 'practice-set')
  if (!module) throw new Error('Expected practice set')
  return module.payload.questions
}

describe('section edits on Revision content', () => {
  it('round trips every section without changing identity, order, content or generation facts', () => {
    const lexical = content.modules.find((module) => module.moduleType === 'lexical')
    const sections: RevisionSection[] = [
      { kind: 'pronunciation' },
      { kind: 'related' },
      { kind: 'reading' },
      ...(lexical?.payload.senses.map((sense) => ({
        kind: 'sense' as const,
        senseKey: sense.senseKey,
      })) ?? []),
      ...questions().map((question) => ({
        kind: 'question' as const,
        questionKey: question.questionKey,
      })),
    ]
    for (const section of sections)
      expect(editedPackage(section, valuesFor(section))).toEqual(content)
  })

  it('edits one sense and updates derived learning support without changing other senses or questions', () => {
    const before = projectContentPackageV2ToAdminReadModel(content)
    const sense = before.lexical.senses[0]
    if (!sense) throw new Error('Expected a sense')
    const section: RevisionSection = { kind: 'sense', senseKey: sense.senseKey }
    const edited = editedPackage(section, { ...valuesFor(section), definitionZh: '人工修订的释义' })
    const after = projectContentPackageV2ToAdminReadModel(edited)
    expect(after.lexical.senses[0]?.definitionZh).toBe('人工修订的释义')
    expect(after.lexical.senses.slice(1)).toEqual(before.lexical.senses.slice(1))
    const supported = after.exercise.questions.find(
      (question) => question.senseKey === sense.senseKey && question.learningSupport,
    )
    expect(supported?.learningSupport?.definitionZh).toBe('人工修订的释义')
    expect(edited.modules.filter((module) => module.moduleType !== 'lexical')).toEqual(
      content.modules.filter((module) => module.moduleType !== 'lexical'),
    )
  })

  it('recounts reading words and keeps stable paragraphs and all other modules', () => {
    const section: RevisionSection = { kind: 'reading' }
    const values = valuesFor(section)
    const key = Object.keys(values).find((name) => name.endsWith('.textEn'))
    if (!key) throw new Error('Expected a paragraph')
    const edited = editedPackage(section, { ...values, [key]: `${values[key]} Revised.` })
    const before = content.modules.find((module) => module.moduleType === 'anchor-reading')
    const after = edited.modules.find((module) => module.moduleType === 'anchor-reading')
    expect(after?.payload.wordCount).toBe((before?.payload.wordCount ?? 0) + 1)
    expect(after?.payload.targetOccurrences).toEqual(before?.payload.targetOccurrences)
    expect(edited.modules.filter((module) => module.moduleType !== 'anchor-reading')).toEqual(
      content.modules.filter((module) => module.moduleType !== 'anchor-reading'),
    )
  })

  it('changes a single-choice answer and synchronizes its analysis roles without touching other questions', () => {
    const question = questions().find((item) => item.questionType === 'single-choice.v1')
    if (question?.questionType !== 'single-choice.v1')
      throw new Error('Expected a single-choice question')
    const section: RevisionSection = { kind: 'question', questionKey: question.questionKey }
    const newAnswer = question.options.find(
      (option) => option.optionKey !== question.answer.optionKey,
    )?.optionKey
    if (!newAnswer) throw new Error('Expected an alternative answer')
    const edited = editedPackage(section, {
      ...valuesFor(section),
      answer: newAnswer,
      distractor: question.answer.optionKey,
    })
    const practice = edited.modules.find((module) => module.moduleType === 'practice-set')
    const deep = edited.modules.find((module) => module.moduleType === 'deep-analysis')
    const analysis = deep?.payload.questionAnalyses.find(
      (item) => item.questionKey === question.questionKey,
    )
    expect(analysis?.distractorComparison?.correctOptionKey).toBe(newAnswer)
    expect(analysis?.optionAnalyses.find((item) => item.optionKey === newAnswer)?.role).toBe(
      'correct',
    )
    expect(
      analysis?.optionAnalyses.find((item) => item.optionKey === question.answer.optionKey)?.role,
    ).toBe('strongest-distractor')
    expect(
      practice?.payload.questions.filter((item) => item.questionKey !== question.questionKey),
    ).toEqual(questions().filter((item) => item.questionKey !== question.questionKey))
    expect(
      content.modules.find((module) => module.moduleType === 'practice-set')?.payload.questions,
    ).toEqual(questions())
  })

  it('saves false as a boolean and rejects invalid boolean or option inputs', () => {
    const question = questions().find((item) => item.questionType === 'true-false.v1')
    if (!question) throw new Error('Expected a true-false question')
    const section: RevisionSection = { kind: 'question', questionKey: question.questionKey }
    const values = { ...valuesFor(section), answer: 'false' }
    const edited = editedPackage(section, values)
    expect(
      edited.modules
        .find((module) => module.moduleType === 'practice-set')
        ?.payload.questions.find((item) => item.questionKey === question.questionKey)?.answer,
    ).toEqual({ value: false })
    expect(() =>
      applyRevisionSectionEdit(content.modules, section, { ...values, answer: 'invalid' }),
    ).toThrow('请检查标出的字段')
  })

  it('rejects identity tampering, missing fields, absent sections and contradictory answer roles', () => {
    const values = valuesFor({ kind: 'pronunciation' })
    expect(() =>
      applyRevisionSectionEdit(
        content.modules,
        { kind: 'pronunciation' },
        { ...values, questionKey: 'other' },
      ),
    ).toThrow('不属于当前区域')
    expect(() =>
      applyRevisionSectionEdit(content.modules, { kind: 'pronunciation' }, { ...values, us: '' }),
    ).toThrow('请检查标出的字段')
    expect(() =>
      applyRevisionSectionEdit(content.modules, { kind: 'sense', senseKey: 'missing' }, {}),
    ).toThrow('编辑区域不存在')
    const question = questions().find((item) => item.questionType === 'single-choice.v1')
    if (question?.questionType !== 'single-choice.v1') throw new Error('Expected single choice')
    const section: RevisionSection = { kind: 'question', questionKey: question.questionKey }
    expect(() =>
      applyRevisionSectionEdit(content.modules, section, {
        ...valuesFor(section),
        distractor: question.answer.optionKey,
      }),
    ).toThrow('不能相同')
  })

  it('keeps text and generation facts unchanged when only a translation is edited', () => {
    const question = questions()[0]
    if (!question) throw new Error('Expected question')
    const section: RevisionSection = { kind: 'question', questionKey: question.questionKey }
    const edited = editedPackage(section, { ...valuesFor(section), 'context.zh': '仅修订中文翻译' })
    const after = projectContentPackageV2ToAdminReadModel(edited)
    const before = projectContentPackageV2ToAdminReadModel(content)
    expect(after.exercise.questions[0]?.context.text).toBe(
      before.exercise.questions[0]?.context.text,
    )
    expect(after.exercise.questions[0]?.context.translationZh).toBe('仅修订中文翻译')
    expect(edited.generationMetadata).toEqual(content.generationMetadata)
  })
})
