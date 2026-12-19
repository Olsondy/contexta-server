import type { FindingDraft } from '../rule-catalog'
import {
  containsTargetForm,
  englishWordCount,
  hanCount,
  latinLetterCount,
  nearDuplicate,
} from '../text'
import type { NotApplicable, QualityRuleContext, RuleOutput } from './context'

/** Chinese characters per English word; outside this band a translation is likely partial or padded. */
export const translationRatioBand = { min: 0.6, max: 5 } as const
const exampleWordBand = { min: 5, max: 30 } as const

/** A Chinese field is untranslated when Han characters make up under 30% of its letters. */
export function looksUntranslated(value: string): boolean {
  const han = hanCount(value)
  const latin = latinLetterCount(value)
  return han === 0 || han / (han + latin) < 0.3
}

export function lexicalRules(context: QualityRuleContext): RuleOutput {
  const module = context.lexical
  const notApplicable: NotApplicable[] = []
  if (!module) return { findings: [], notApplicable }
  const findings: FindingDraft[] = []
  const moduleKey = module.moduleKey

  const usedSenseKeys = new Set<string>([
    ...(context.reading?.payload.targetOccurrences.flatMap((item) =>
      item.senseKey ? [item.senseKey] : [],
    ) ?? []),
    ...(context.practice?.payload.questions.flatMap((question) =>
      question.senseKey ? [question.senseKey] : [],
    ) ?? []),
  ])

  const allExamples = module.payload.senses.flatMap((sense) =>
    sense.examples.map((example) => ({ sense, example })),
  )
  for (const [index, left] of allExamples.entries()) {
    for (const right of allExamples.slice(index + 1)) {
      if (!nearDuplicate(left.example.sentence, right.example.sentence)) continue
      findings.push({
        ruleId: 'LEX-EXAMPLE-DUP',
        locator: {
          moduleKey,
          senseKey: right.sense.senseKey,
          exampleKey: right.example.exampleKey,
          field: 'sentence',
        },
        evidence: right.example.sentence,
        messageZh: `例句与 ${left.example.exampleKey} 重复或几乎相同`,
      })
    }
  }

  for (const sense of module.payload.senses) {
    const senseLocator = { moduleKey, senseKey: sense.senseKey }
    if (containsTargetForm(sense.definitionEn, context.lemma)) {
      findings.push({
        ruleId: 'LEX-SELF-DEFINITION',
        locator: { ...senseLocator, field: 'definitionEn' },
        evidence: sense.definitionEn,
        messageZh: '英文释义用目标词解释目标词，学习者无法据此理解词义',
      })
    }
    // Usage notes legitimately quote English structures, so only a note without Chinese counts.
    for (const field of ['definitionZh', 'usageNoteZh'] as const) {
      const untranslated =
        field === 'usageNoteZh' ? hanCount(sense[field]) === 0 : looksUntranslated(sense[field])
      if (untranslated) {
        findings.push({
          ruleId: 'LEX-ZH-UNTRANSLATED',
          locator: { ...senseLocator, field },
          evidence: sense[field],
          messageZh: '中文字段以英文为主，疑似未翻译',
        })
      }
    }
    if (!usedSenseKeys.has(sense.senseKey)) {
      findings.push({
        ruleId: 'LEX-SENSE-UNUSED',
        locator: senseLocator,
        evidence: sense.definitionZh,
        messageZh: '该词义没有出现在主阅读或任何题目中',
      })
    }
    for (const example of sense.examples) {
      const locator = { ...senseLocator, exampleKey: example.exampleKey }
      const words = englishWordCount(example.sentence)
      if (looksUntranslated(example.translationZh)) {
        findings.push({
          ruleId: 'LEX-ZH-UNTRANSLATED',
          locator: { ...locator, field: 'translationZh' },
          evidence: example.translationZh,
          messageZh: '例句译文以英文为主，疑似未翻译',
        })
      } else {
        const ratio = hanCount(example.translationZh) / Math.max(words, 1)
        if (ratio < translationRatioBand.min || ratio > translationRatioBand.max) {
          findings.push({
            ruleId: 'LEX-TRANSLATION-RATIO',
            locator: { ...locator, field: 'translationZh' },
            evidence: `${example.sentence} → ${example.translationZh}`,
            messageZh: `译文长度与原句不相称（每个英文词约 ${ratio.toFixed(1)} 个汉字），可能漏译或多译`,
          })
        }
      }
      if (words < exampleWordBand.min || words > exampleWordBand.max) {
        findings.push({
          ruleId: 'LEX-EXAMPLE-LENGTH',
          locator: { ...locator, field: 'sentence' },
          evidence: example.sentence,
          messageZh: `例句 ${words} 个词，建议在 ${exampleWordBand.min}–${exampleWordBand.max} 之间`,
        })
      }
    }
  }

  const hints = context.requirements?.senseHintPartsOfSpeech
  if (hints === undefined) {
    notApplicable.push({ ruleId: 'LEX-POS-HINT', reasonZh: '没有方案指定的词性' })
  } else {
    const present = new Set(module.payload.senses.map((sense) => sense.partOfSpeech))
    for (const partOfSpeech of new Set(hints)) {
      if (present.has(partOfSpeech)) continue
      findings.push({
        ruleId: 'LEX-POS-HINT',
        locator: { moduleKey, field: 'senses' },
        evidence: partOfSpeech,
        messageZh: `方案要求覆盖 ${partOfSpeech} 词义，但内容中没有`,
      })
    }
  }
  return { findings, notApplicable }
}
