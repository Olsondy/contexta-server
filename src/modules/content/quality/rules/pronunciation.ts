import { ipaLetters, ipaSymbol, pronunciationTextIssues } from '../pronunciation-text'
import type { FindingDraft } from '../rule-catalog'
import type { QualityRuleContext } from './context'

/** Labels like “n. /…/” or “verb /…/”; a bare “v.” inside a syllable-dotted IPA is not a label. */
const posLabel = /(?:^|[\s;,(（])(?:n|v|adj|adv)\.(?=\s|\/)|\b(?:noun|verb|adjective|adverb)\b/iu

const fields = ['ipa', 'us', 'uk'] as const
const fieldLabel = { ipa: '通用音标', us: '美式音标', uk: '英式音标' } as const

function delimitersBalanced(value: string): boolean {
  const slashes = value.match(/\//gu)?.length ?? 0
  const open = value.match(/\[/gu)?.length ?? 0
  const close = value.match(/\]/gu)?.length ?? 0
  return slashes % 2 === 0 && open === close
}

export function pronunciationRules(context: QualityRuleContext): FindingDraft[] {
  const module = context.pronunciation
  if (!module) return []
  const findings: FindingDraft[] = []
  for (const field of fields) {
    const value = module.payload[field]
    const locator = { moduleKey: module.moduleKey, field }
    const issues = pronunciationTextIssues(value)
    if (issues.includes('contains-han')) {
      findings.push({
        ruleId: 'PRON-CJK',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}包含中文，应只填写 IPA`,
      })
      continue
    }
    const letters = ipaLetters(value)
    if (issues.includes('multiple-readings')) {
      findings.push({
        ruleId: 'PRON-MULTIPLE',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}写了多个读音，只保留一个最常用读音`,
      })
    }
    if (issues.includes('not-ipa')) {
      findings.push({
        ruleId: 'PRON-NOT-IPA',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}像是英文拼读或字母拼写，不是 IPA`,
      })
    } else if (!ipaSymbol.test(value) && letters.length >= 6) {
      findings.push({
        ruleId: 'PRON-PLAIN-LETTERS',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}没有任何 IPA 专用符号，请核对是否只是照抄拼写`,
      })
    }
    if (!delimitersBalanced(value)) {
      findings.push({
        ruleId: 'PRON-DELIMITER',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}的斜杠或方括号不成对`,
      })
    }
    if (posLabel.test(value)) {
      findings.push({
        ruleId: 'PRON-POS-LABEL',
        locator,
        evidence: value,
        messageZh: `${fieldLabel[field]}夹带了词性说明，音标字段只保留读音`,
      })
    }
  }
  const { us, uk } = module.payload
  if (/ɒ/u.test(us) || /[ɝɚ]/u.test(uk)) {
    findings.push({
      ruleId: 'PRON-ACCENT-SWAP',
      locator: { moduleKey: module.moduleKey, field: /ɒ/u.test(us) ? 'us' : 'uk' },
      evidence: `US ${us} · UK ${uk}`,
      messageZh: '美式音标含 ɒ 或英式音标含 r 音化元音，可能填反了口音',
    })
  }
  return findings
}
