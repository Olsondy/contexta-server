import type { AnchorReadingModuleV1 } from '@/modules/content/generation/content-modules/anchor-reading-v1'
import type { DeepAnalysisModuleV1 } from '@/modules/content/generation/content-modules/deep-analysis-v1'
import type { LexicalModuleV1 } from '@/modules/content/generation/content-modules/lexical-v1'
import type { PracticeSetModuleV1 } from '@/modules/content/generation/content-modules/practice-set-v1'
import type { PronunciationModuleV1 } from '@/modules/content/generation/content-modules/pronunciation-v1'
import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import type { RelatedVocabularyModuleV1 } from '@/modules/content/generation/content-modules/related-vocabulary-v1'
import type { QualityRequirements } from '../contracts'
import type { FindingDraft } from '../rule-catalog'

export type QualityRuleContext = {
  lemma: string
  modules: readonly ContentModule[]
  requirements: QualityRequirements | null
  pronunciation?: PronunciationModuleV1
  lexical?: LexicalModuleV1
  reading?: AnchorReadingModuleV1
  practice?: PracticeSetModuleV1
  analysis?: DeepAnalysisModuleV1
  related?: RelatedVocabularyModuleV1
}

export type NotApplicable = { ruleId: string; reasonZh: string }

export type RuleOutput = { findings: FindingDraft[]; notApplicable: NotApplicable[] }

export function buildRuleContext(
  lemma: string,
  modules: readonly ContentModule[],
  requirements: QualityRequirements | null,
): QualityRuleContext {
  const find = <T extends ContentModule['moduleType']>(type: T) =>
    modules.find((module) => module.moduleType === type) as
      | Extract<ContentModule, { moduleType: T }>
      | undefined
  return {
    lemma,
    modules,
    requirements,
    pronunciation: find('pronunciation'),
    lexical: find('lexical'),
    reading: find('anchor-reading'),
    practice: find('practice-set'),
    analysis: find('deep-analysis'),
    related: find('related-vocabulary'),
  }
}
