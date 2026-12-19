import type { FindingDraft } from '../rule-catalog'
import { commonPrefixLength, containsTargetForm, normalizedContent, tokens } from '../text'
import type { QualityRuleContext } from './context'

export function relatedRules(context: QualityRuleContext): FindingDraft[] {
  const module = context.related
  if (!module) return []
  const findings: FindingDraft[] = []
  const lemma = normalizedContent(context.lemma)
  const lemmaTokens = tokens(context.lemma)
  const seen = new Map<string, { relation: string; key: string }[]>()

  for (const item of module.payload.items) {
    const locator = {
      moduleKey: module.moduleKey,
      relatedWordKey: item.relatedWordKey,
      field: 'term',
    }
    const term = normalizedContent(item.term)
    const earlier = seen.get(term) ?? []
    seen.set(term, [...earlier, { relation: item.relation, key: item.relatedWordKey }])

    if (term === lemma) {
      findings.push({
        ruleId: 'REL-SELF',
        locator,
        evidence: item.term,
        messageZh: '关联词就是目标词本身',
      })
      continue
    }
    const sameRelation = earlier.find((entry) => entry.relation === item.relation)
    if (sameRelation) {
      findings.push({
        ruleId: 'REL-DUP',
        locator,
        evidence: item.term,
        messageZh: `与 ${sameRelation.key} 重复`,
      })
    }
    const opposite =
      item.relation === 'synonym' ? 'antonym' : item.relation === 'antonym' ? 'synonym' : null
    const conflict = opposite ? earlier.find((entry) => entry.relation === opposite) : undefined
    if (conflict) {
      findings.push({
        ruleId: 'REL-SYN-ANT-CONFLICT',
        locator,
        evidence: item.term,
        messageZh: `同一个词同时被标为同义词和反义词（另见 ${conflict.key}）`,
      })
    }

    const termTokens = tokens(item.term)
    if (item.relation === 'derivative' && lemmaTokens.length === 1 && termTokens.length === 1) {
      const base = lemmaTokens[0] ?? ''
      const word = termTokens[0] ?? ''
      const shared = commonPrefixLength(base, word)
      if (base.length >= 5 && shared < 2 && !word.includes(base.slice(0, 4))) {
        findings.push({
          ruleId: 'REL-DERIVATIVE-STEM',
          locator,
          evidence: item.term,
          messageZh: '标为派生词，但与目标词看不出共同词干，可能分类错误',
        })
      }
    }
    if (item.relation === 'collocation' && !containsTargetForm(item.term, context.lemma)) {
      findings.push({
        ruleId: 'REL-COLLOCATION-NO-TARGET',
        locator,
        evidence: item.term,
        messageZh: '标为搭配，但不包含目标词，可能是同主题词而非搭配',
      })
    }
    if ((item.relation === 'synonym' || item.relation === 'antonym') && termTokens.length > 3) {
      findings.push({
        ruleId: 'REL-PHRASE-AS-SYNONYM',
        locator,
        evidence: item.term,
        messageZh: '同义／反义词是较长短语，更像释义',
      })
    }
  }
  return findings
}
