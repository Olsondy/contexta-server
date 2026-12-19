import type { FindingDraft } from '../rule-catalog'
import { englishWordCount, hanCount, isTargetForm, sentences, tokens } from '../text'
import type { NotApplicable, QualityRuleContext, RuleOutput } from './context'
import { looksUntranslated, translationRatioBand } from './lexical'

/** Upper bound of the average sentence length expected for each frozen difficulty. */
const sentenceLengthBand = {
  B1: { min: 8, max: 20 },
  B2: { min: 10, max: 25 },
  C1: { min: 12, max: 32 },
} as const

export function readingRules(context: QualityRuleContext): RuleOutput {
  const module = context.reading
  const notApplicable: NotApplicable[] = []
  if (!module) return { findings: [], notApplicable }
  const findings: FindingDraft[] = []
  const moduleKey = module.moduleKey
  const paragraphs = module.payload.paragraphs
  const actualWords = paragraphs.reduce((total, item) => total + englishWordCount(item.textEn), 0)

  const length = context.requirements?.readingLength
  if (!length) {
    notApplicable.push({ ruleId: 'READ-SCHEME-LENGTH', reasonZh: '没有方案冻结的阅读长度' })
  } else if (actualWords < length.minWords || actualWords > length.maxWords) {
    findings.push({
      ruleId: 'READ-SCHEME-LENGTH',
      locator: { moduleKey, field: 'paragraphs' },
      evidence: `${actualWords} 词`,
      messageZh: `主阅读 ${actualWords} 词，方案要求 ${length.minWords}–${length.maxWords} 词`,
    })
  }

  const declared = module.payload.wordCount
  if (actualWords > 0 && Math.abs(declared - actualWords) / actualWords > 0.1) {
    findings.push({
      ruleId: 'READ-WORDCOUNT-DRIFT',
      locator: { moduleKey, field: 'wordCount' },
      evidence: `声明 ${declared} 词，实际 ${actualWords} 词`,
      messageZh: '声明的词数与正文实际词数相差超过 10%',
    })
  }

  const lemmaTokens = tokens(context.lemma)
  if (lemmaTokens.length === 1 && actualWords > 0) {
    const target = lemmaTokens[0] ?? ''
    const occurrences = paragraphs.reduce(
      (total, item) =>
        total + tokens(item.textEn).filter((token) => isTargetForm(token, target)).length,
      0,
    )
    if (occurrences >= 5 && occurrences / actualWords > 1 / 25) {
      findings.push({
        ruleId: 'READ-TARGET-DENSITY',
        locator: { moduleKey, field: 'paragraphs' },
        evidence: `${occurrences} 次 / ${actualWords} 词`,
        messageZh: '目标词出现过密，读起来像刻意堆砌',
      })
    }
  }

  for (const paragraph of paragraphs) {
    const words = englishWordCount(paragraph.textEn)
    if (words < 10 || looksUntranslated(paragraph.translationZh)) continue
    const ratio = hanCount(paragraph.translationZh) / words
    if (ratio < translationRatioBand.min || ratio > translationRatioBand.max) {
      findings.push({
        ruleId: 'READ-TRANSLATION-ALIGN',
        locator: { moduleKey, paragraphKey: paragraph.paragraphKey, field: 'translationZh' },
        evidence: paragraph.translationZh,
        messageZh: `段落译文长度与原文不相称（每个英文词约 ${ratio.toFixed(1)} 个汉字），可能漏译或错位`,
      })
    }
  }

  const difficulty = context.requirements?.difficulty
  if (!difficulty) {
    notApplicable.push({ ruleId: 'READ-DIFFICULTY-BAND', reasonZh: '没有方案冻结的难度' })
  } else {
    const all = paragraphs.flatMap((item) => sentences(item.textEn))
    const average = all.length === 0 ? 0 : actualWords / all.length
    const band = sentenceLengthBand[difficulty]
    if (all.length >= 3 && (average < band.min || average > band.max)) {
      findings.push({
        ruleId: 'READ-DIFFICULTY-BAND',
        locator: { moduleKey, field: 'paragraphs' },
        evidence: `平均句长 ${average.toFixed(1)} 词`,
        messageZh: `平均句长偏离 ${difficulty} 的参考范围 ${band.min}–${band.max} 词`,
      })
    }
  }
  return { findings, notApplicable }
}
