import type { z } from 'zod'
import type { partOfSpeechSchema } from '@/modules/content/generation/content-modules/primitives'
import type {
  QualityDimension,
  QualityFinding,
  QualityLocator,
  QualityRuleKind,
  QualitySeverity,
} from './contracts'

export type PartOfSpeech = z.infer<typeof partOfSpeechSchema>

type RuleDefinition = {
  /** `null` means the finding takes the dimension of the module it was found in. */
  dimension: QualityDimension | 'gate' | null
  kind: QualityRuleKind
  severity: QualitySeverity
  titleZh: string
}

export const qualityRuleCatalog = {
  'GATE-SCHEMA': {
    dimension: 'gate',
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '内容结构无法解析',
  },
  'GATE-HASH': {
    dimension: 'gate',
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '内容 hash 不一致',
  },
  'GATE-REF': {
    dimension: 'gate',
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '内容引用或结构不完整',
  },
  'GATE-TARGET': {
    dimension: 'gate',
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '目标词缺失',
  },
  'GATE-SAFETY': {
    dimension: 'gate',
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '包含不允许的文本',
  },
  'SAFE-EXAM-FACT': {
    dimension: null,
    kind: 'determinate',
    severity: 'major',
    titleZh: '写出考试名称或考试事实',
  },
  'SAFE-WORDING': {
    dimension: null,
    kind: 'heuristic',
    severity: 'major',
    titleZh: '疑似审批、发布或指令式措辞',
  },
  'LANG-EN-CJK': {
    dimension: null,
    kind: 'determinate',
    severity: 'blocker',
    titleZh: '英文字段含中文',
  },

  'PRON-NOT-IPA': {
    dimension: 'pronunciation',
    kind: 'determinate',
    severity: 'major',
    titleZh: '音标不是 IPA',
  },
  'PRON-CJK': {
    dimension: 'pronunciation',
    kind: 'determinate',
    severity: 'major',
    titleZh: '音标含中文',
  },
  'PRON-MULTIPLE': {
    dimension: 'pronunciation',
    kind: 'determinate',
    severity: 'major',
    titleZh: '音标含多个读音',
  },
  'PRON-PLAIN-LETTERS': {
    dimension: 'pronunciation',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '音标疑似纯字母占位',
  },
  'PRON-DELIMITER': {
    dimension: 'pronunciation',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '音标分隔符不成对',
  },
  'PRON-POS-LABEL': {
    dimension: 'pronunciation',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '音标夹带词性说明',
  },
  'PRON-ACCENT-SWAP': {
    dimension: 'pronunciation',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '美式／英式音标疑似互换',
  },

  'LEX-SELF-DEFINITION': {
    dimension: 'lexical',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '英文释义包含目标词',
  },
  'LEX-EXAMPLE-DUP': {
    dimension: 'lexical',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '例句重复',
  },
  'LEX-ZH-UNTRANSLATED': {
    dimension: 'lexical',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '中文字段未翻译',
  },
  'LEX-TRANSLATION-RATIO': {
    dimension: 'lexical',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '例句译文长度异常',
  },
  'LEX-EXAMPLE-LENGTH': {
    dimension: 'lexical',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '例句过短或过长',
  },
  'LEX-POS-HINT': {
    dimension: 'lexical',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '缺少指定词性的词义',
  },
  'LEX-SENSE-UNUSED': {
    dimension: 'lexical',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '词义未被阅读或题目使用',
  },

  'READ-SCHEME-LENGTH': {
    dimension: 'reading',
    kind: 'determinate',
    severity: 'major',
    titleZh: '主阅读长度不符合方案',
  },
  'READ-WORDCOUNT-DRIFT': {
    dimension: 'reading',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '声明词数与实际偏差大',
  },
  'READ-TARGET-DENSITY': {
    dimension: 'reading',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '目标词堆砌',
  },
  'READ-TRANSLATION-ALIGN': {
    dimension: 'reading',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '段落译文长度异常',
  },
  'READ-DIFFICULTY-BAND': {
    dimension: 'reading',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '句长偏离方案难度',
  },

  'EX-SCHEME-DISTRIBUTION': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'major',
    titleZh: '题型分布不符合方案',
  },
  'EX-ANSWER-SAME-POSITION': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'major',
    titleZh: '单选答案全在同一位置',
  },
  'EX-ANSWER-POSITION-SKEW': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '单选答案位置偏斜',
  },
  'EX-ANSWER-LONGEST': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '正确项明显最长',
  },
  'EX-ANSWER-LONGEST-PATTERN': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'major',
    titleZh: '正确项普遍最长',
  },
  'EX-OPTION-DUP': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'major',
    titleZh: '选项重复',
  },
  'EX-OPTION-TARGET': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '词汇题选项含目标词',
  },
  'EX-OPTION-META': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '使用“以上都”类元选项',
  },
  'EX-OPTION-LENGTH-SPREAD': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '选项长度差异过大',
  },
  'EX-ANSWER-COPY': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '正确项可从语境原文抄出',
  },
  'EX-TF-OPEN-QUESTION': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'major',
    titleZh: '判断题是无法判断对错的提问',
  },
  'EX-TF-QUESTION': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '判断题写成疑问句',
  },
  'EX-TF-VERBATIM': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'major',
    titleZh: '判断题照抄语境原句',
  },
  'EX-TF-ALL-SAME': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '判断题答案全真或全假',
  },
  'EX-TF-ABSOLUTE': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '判断题含绝对词',
  },
  'EX-NEGATIVE-STEM': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '否定题干未强调',
  },
  'EX-CONTEXT-DUP': {
    dimension: 'exercise',
    kind: 'determinate',
    severity: 'major',
    titleZh: '题目语境重复',
  },
  'EX-PROMPT-REPEAT': {
    dimension: 'exercise',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '题干模板重复',
  },

  'AN-EVIDENCE-NOT-FOUND': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'major',
    titleZh: '解析证据无法定位',
  },
  'AN-ANSWER-MISMATCH': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'major',
    titleZh: '解析标注的正确项与答案不一致',
  },
  'AN-DISTRACTOR-REF': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'major',
    titleZh: '最强干扰项引用错误',
  },
  'AN-OPTION-COVERAGE': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '选项解析不完整',
  },
  'AN-ANSWER-LETTER': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'major',
    titleZh: '解析写的答案字母与答案不一致',
  },
  'AN-TF-CONFLICT': {
    dimension: 'analysis',
    kind: 'determinate',
    severity: 'major',
    titleZh: '判断题解析与答案矛盾',
  },
  'AN-THIN': {
    dimension: 'analysis',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '答案解析过短',
  },

  'REL-SELF': {
    dimension: 'related',
    kind: 'determinate',
    severity: 'major',
    titleZh: '关联词是目标词本身',
  },
  'REL-DUP': {
    dimension: 'related',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '关联词重复',
  },
  'REL-SYN-ANT-CONFLICT': {
    dimension: 'related',
    kind: 'determinate',
    severity: 'major',
    titleZh: '同一词既是同义又是反义',
  },
  'REL-DERIVATIVE-STEM': {
    dimension: 'related',
    kind: 'heuristic',
    severity: 'minor',
    titleZh: '派生词与目标词无共同词干',
  },
  'REL-COLLOCATION-NO-TARGET': {
    dimension: 'related',
    kind: 'determinate',
    severity: 'minor',
    titleZh: '搭配不含目标词',
  },
  'REL-PHRASE-AS-SYNONYM': {
    dimension: 'related',
    kind: 'heuristic',
    severity: 'hint',
    titleZh: '同义／反义词是长短语',
  },
} as const satisfies Record<string, RuleDefinition>

export type QualityRuleId = keyof typeof qualityRuleCatalog

const severityPenalty: Record<QualitySeverity, number> = {
  blocker: 0,
  major: 12,
  minor: 4,
  hint: 0,
}
const kindFactor: Record<QualityRuleKind, number> = { determinate: 1, heuristic: 0.5 }

export function rulePenalty(ruleId: QualityRuleId): number {
  const rule: RuleDefinition = qualityRuleCatalog[ruleId]
  return severityPenalty[rule.severity] * kindFactor[rule.kind]
}

export type FindingDraft = {
  ruleId: QualityRuleId
  locator: QualityLocator
  evidence: string
  messageZh: string
  /** Required only for rules whose catalog dimension is `null`. */
  dimension?: QualityDimension
}

const maxEvidenceLength = 240

export function toFinding(draft: FindingDraft): QualityFinding {
  const rule: RuleDefinition = qualityRuleCatalog[draft.ruleId]
  const dimension = rule.dimension ?? draft.dimension
  if (!dimension) throw new TypeError(`质量规则 ${draft.ruleId} 缺少所属维度`)
  const evidence =
    draft.evidence.length > maxEvidenceLength
      ? `${draft.evidence.slice(0, maxEvidenceLength)}…`
      : draft.evidence
  return {
    ruleId: draft.ruleId,
    dimension,
    kind: rule.kind,
    severity: rule.severity,
    locator: draft.locator,
    evidence,
    messageZh: draft.messageZh,
    penalty: rulePenalty(draft.ruleId),
  }
}
