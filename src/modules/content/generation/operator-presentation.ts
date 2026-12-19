import type { ContentErrorCode } from '@/modules/content/service'

export const contentOperationsFactLabels: Readonly<Record<string, string>> = {
  schemeName: '方案名称',
  schemeCode: '方案代码',
  goal: '学习目标',
  examplesPerSense: '每词义例句数',
  readingMinWords: '阅读最少词数',
  readingMaxWords: '阅读最多词数',
  questionBlueprint: '题型分配',
  scenes: '原创语境',
  targetWords: '指定单词',
  requestedWordCount: '单词数量',
  selectionCriteria: '选词方向',
  learningPurpose: '学习用途',
  learningPurposes: '学习用途',
  purposeGuidance: '用途说明',
  wordListSource: '词表来源',
  wordbookName: '词本名称',
  wordbookTitleEn: '词本英文标题',
  wordbookDescription: '词本描述',
  targetWordbook: '目标词本',
  targetTheme: '内容主题',
  learningGoal: '学习目标',
  difficulty: '语言难度',
  questionsPerWord: '每词题目数',
  questionDistribution: '题型分配',
  readingLength: '阅读长度',
  readingRange: '阅读篇幅',
  analysisDepth: '解析程度',
  learningScenes: '内容场景',
  optionalModules: '附加内容',
}

const questionTypeLabels: Readonly<Record<string, string>> = {
  readingSingleChoice: '阅读单选',
  vocabularySingleChoice: '词汇单选',
  readingTrueFalse: '阅读判断',
  vocabularyTrueFalse: '词汇判断',
}

const valueLabels: Readonly<Record<string, string>> = {
  summary: '简要',
  standard: '标准',
  detailed: '深入',
  'morphology.v1': '构词分析',
  'memory-strategy.v1': '记忆提示',
}

const taskStatusLabels: Readonly<Record<string, string>> = {
  pending: '等待处理',
  running: '生成中',
  succeeded: '已完成',
  partially_succeeded: '部分完成',
  failed: '未完成',
  cancelled: '已取消',
  unknown: '状态待确认',
}

const internalTermReplacements: ReadonlyArray<readonly [RegExp, string]> = [
  [/Scheme Proposal/giu, '内容方案'],
  [/confirmed Facts/giu, '已确认的信息'],
  [/\bFacts?\b/gu, '信息'],
  [/\bScheme\b/gu, '方案'],
  [/\bRecipe\b/gu, '内容类型'],
  [/\bStrategy\b/gu, '处理规则'],
  [/\bSchema\b/gu, '内容格式'],
  [/\bTools?\b/gu, '查询步骤'],
  [/Prompt Pack/giu, '助手配置'],
  [/\bPrompt\b/gu, '助手配置'],
  [/\bProvider\b/gu, '模型服务'],
  [/\bSnapshot\b/gu, '已保存信息'],
  [/\bRuns?\b/gu, '执行记录'],
  [/\bStages?\b/gu, '处理阶段'],
  [/\bJobs?\b/gu, '任务'],
  [/\bHash\b/gu, '校验信息'],
  [/确定性编译/gu, '整理'],
  [/受控模式/gu, '当前工作方式'],
]

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseStructuredText(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return value
  }
}

function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return valueLabels[value] ?? value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return null
}

function readingRangeText(value: unknown): string | null {
  const item = recordValue(value)
  if (!item) return null
  const min = item.min ?? item.minWords
  const max = item.max ?? item.maxWords
  if (typeof min !== 'number' || typeof max !== 'number') return null
  return `${min}–${max} 词`
}

function questionDistributionText(value: unknown): string | null {
  const item = recordValue(value)
  if (!item) return null
  const parts = Object.entries(questionTypeLabels).flatMap(([key, label]) => {
    const count = item[key]
    return typeof count === 'number' ? [`${label} ${count} 题`] : []
  })
  return parts.length ? parts.join(' · ') : null
}

/** Long lists read as a preview with the total; the proposal card lists every word. */
const TARGET_WORDS_PREVIEW = 12

function targetWordsText(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  const words = value.flatMap((entry) => {
    const scalar = scalarText(entry)
    if (scalar) return [scalar]
    const item = recordValue(entry)
    if (!item) return []
    const label = item.displayValue ?? item.lemma ?? item.label
    return typeof label === 'string' ? [label] : []
  })
  if (words.length > TARGET_WORDS_PREVIEW) {
    return `${words.slice(0, TARGET_WORDS_PREVIEW).join('、')} 等 ${words.length} 个词`
  }
  return words.length ? words.join('、') : null
}

export function contentOperationsFactLabel(factId: string): string | null {
  return contentOperationsFactLabels[factId] ?? null
}

export function presentContentOperationsFact(factId: string, rawValue: unknown): string | null {
  const value = typeof rawValue === 'string' ? parseStructuredText(rawValue) : rawValue
  if (factId === 'targetWords') return targetWordsText(value)
  if (factId === 'readingLength' || factId === 'readingRange') {
    return readingRangeText(value) ?? scalarText(value)
  }
  if (factId === 'questionDistribution' || factId === 'questionBlueprint') {
    return questionDistributionText(value) ?? scalarText(value)
  }
  if (Array.isArray(value)) {
    const values = value.flatMap((item) => {
      const presented = scalarText(item)
      return presented ? [presented] : []
    })
    return values.length ? values.join('、') : '不启用'
  }
  const scalar = scalarText(value)
  if (scalar !== null) return scalar
  const item = recordValue(value)
  if (!item) return null
  const displayValue = item.displayValue ?? item.label ?? item.name
  return scalarText(displayValue)
}

export function presentGenerationTaskStatus(status: unknown): string {
  return typeof status === 'string' ? (taskStatusLabels[status] ?? '状态待确认') : '状态待确认'
}

export function presentContentOperationsResponse(text: string): string {
  if (text === '全部 confirmed Facts 已通过确定性编译，Scheme Proposal 已形成，等待人工批准。') {
    return '内容要求已补齐。我已整理成一份方案，请核对生成范围和模型后确认。'
  }
  return internalTermReplacements.reduce(
    (presented, [pattern, replacement]) => presented.replace(pattern, replacement),
    text,
  )
}

export function contentOperationsErrorMessage(code: ContentErrorCode): string {
  const messages: Record<ContentErrorCode, string> = {
    INSUFFICIENT_PERMISSION: '当前账号没有执行此操作的权限。',
    NOT_FOUND: '相关内容不存在或已经失效，请刷新页面后重试。',
    CONFLICT: '内容状态已经发生变化，请刷新页面后重新确认。',
    INVALID_STATE: '当前操作无法继续，请刷新页面查看最新状态。',
    VALIDATION_FAILED: '提交的信息不完整或格式不正确，请检查后重试。',
  }
  return messages[code]
}
