import type { QualityDimension, QualityLocator } from '../contracts'
import type { FindingDraft } from '../rule-catalog'
import { hanCount } from '../text'
import type { QualityRuleContext } from './context'

type EnglishField = { dimension: QualityDimension; locator: QualityLocator; text: string }

/** Every field the learner reads as English; the Chinese side lives in its own `zh` field. */
function englishFields(context: QualityRuleContext): EnglishField[] {
  const fields: EnglishField[] = []
  const reading = context.reading
  if (reading) {
    const moduleKey = reading.moduleKey
    fields.push({
      dimension: 'reading',
      locator: { moduleKey, field: 'title.en' },
      text: reading.payload.title.en,
    })
    for (const paragraph of reading.payload.paragraphs) {
      fields.push({
        dimension: 'reading',
        locator: { moduleKey, paragraphKey: paragraph.paragraphKey, field: 'textEn' },
        text: paragraph.textEn,
      })
    }
  }
  const lexical = context.lexical
  if (lexical) {
    const moduleKey = lexical.moduleKey
    for (const sense of lexical.payload.senses) {
      fields.push({
        dimension: 'lexical',
        locator: { moduleKey, senseKey: sense.senseKey, field: 'definitionEn' },
        text: sense.definitionEn,
      })
      for (const example of sense.examples) {
        fields.push({
          dimension: 'lexical',
          locator: {
            moduleKey,
            senseKey: sense.senseKey,
            exampleKey: example.exampleKey,
            field: 'sentence',
          },
          text: example.sentence,
        })
      }
    }
  }
  const practice = context.practice
  if (practice) {
    const moduleKey = practice.moduleKey
    for (const question of practice.payload.questions) {
      const questionLocator = { moduleKey, questionKey: question.questionKey }
      fields.push(
        {
          dimension: 'exercise',
          locator: { ...questionLocator, field: 'context.text.en' },
          text: question.context.text.en,
        },
        {
          dimension: 'exercise',
          locator: { ...questionLocator, field: 'prompt.en' },
          text: question.prompt.en,
        },
      )
      if (question.questionType === 'true-false.v1') {
        // Generated true/false statements copy the prompt; report the text once.
        if (question.statement.en === question.prompt.en) continue
        fields.push({
          dimension: 'exercise',
          locator: { ...questionLocator, field: 'statement.en' },
          text: question.statement.en,
        })
      } else {
        for (const option of question.options) {
          fields.push({
            dimension: 'exercise',
            locator: { ...questionLocator, optionKey: option.optionKey, field: 'text.en' },
            text: option.text.en,
          })
        }
      }
    }
  }
  const related = context.related
  if (related) {
    for (const item of related.payload.items) {
      fields.push({
        dimension: 'related',
        locator: {
          moduleKey: related.moduleKey,
          relatedWordKey: item.relatedWordKey,
          field: 'term',
        },
        text: item.term,
      })
    }
  }
  return fields
}

/** English fields must not carry Chinese characters: the learner would read Chinese as the original. */
export function languageRules(context: QualityRuleContext): FindingDraft[] {
  return englishFields(context)
    .filter((field) => hanCount(field.text) > 0)
    .map((field) => ({
      ruleId: 'LANG-EN-CJK',
      dimension: field.dimension,
      locator: field.locator,
      evidence: field.text,
      messageZh: '英文字段写成了中文或夹带中文，学习者会把中文当作英文原文',
    }))
}
