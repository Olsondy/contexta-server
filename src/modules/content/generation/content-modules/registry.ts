import { z } from 'zod'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { anchorReadingModuleV1Schema } from './anchor-reading-v1'
import { deepAnalysisModuleV1Schema } from './deep-analysis-v1'
import { learningPriorityModuleV1Schema } from './learning-priority-v1'
import { lexicalModuleV1Schema } from './lexical-v1'
import { memoryStrategyModuleV1Schema } from './memory-strategy-v1'
import { morphologyModuleV1Schema } from './morphology-v1'
import { practiceSetModuleV1Schema } from './practice-set-v1'
import { pronunciationModuleV1Schema } from './pronunciation-v1'
import { relatedVocabularyModuleV1Schema } from './related-vocabulary-v1'

export const contentModuleSchema = z.discriminatedUnion('schemaVersion', [
  lexicalModuleV1Schema,
  learningPriorityModuleV1Schema,
  pronunciationModuleV1Schema,
  relatedVocabularyModuleV1Schema,
  anchorReadingModuleV1Schema,
  practiceSetModuleV1Schema,
  deepAnalysisModuleV1Schema,
  morphologyModuleV1Schema,
  memoryStrategyModuleV1Schema,
])

export type ContentModule = z.infer<typeof contentModuleSchema>
export type ContentModuleType = ContentModule['moduleType']
export type ContentModuleSchemaVersion = ContentModule['schemaVersion']

type ContentModuleDefinition = {
  moduleType: ContentModuleType
  schemaVersion: ContentModuleSchemaVersion
  titleZh: string
  descriptionZh: string
  projection: 'required' | 'optional'
}

export const contentModuleRegistry = {
  'lexical.v1': {
    moduleType: 'lexical',
    schemaVersion: 'lexical.v1',
    titleZh: '词义与例句',
    descriptionZh: '生成词性、中英文释义、用法说明和每个词义的原创例句。',
    projection: 'required',
  },
  'learning-priority.v1': {
    moduleType: 'learning-priority',
    schemaVersion: 'learning-priority.v1',
    titleZh: '学习优先级',
    descriptionZh: '保存运营人员填写的可选学习顺序判断，与学习用途无关。',
    projection: 'optional',
  },
  'pronunciation.v1': {
    moduleType: 'pronunciation',
    schemaVersion: 'pronunciation.v1',
    titleZh: '发音文本',
    descriptionZh: '生成通用、英式和美式音标文本；不包含 TTS 资产。',
    projection: 'optional',
  },
  'related-vocabulary.v1': {
    moduleType: 'related-vocabulary',
    schemaVersion: 'related-vocabulary.v1',
    titleZh: '相关词汇',
    descriptionZh: '生成同义、反义、派生、搭配和易混词内容。',
    projection: 'optional',
  },
  'anchor-reading.v1': {
    moduleType: 'anchor-reading',
    schemaVersion: 'anchor-reading.v1',
    titleZh: '主阅读',
    descriptionZh: '生成中英对照的原创主阅读，并标记目标词和词义引用。',
    projection: 'required',
  },
  'practice-set.v1': {
    moduleType: 'practice-set',
    schemaVersion: 'practice-set.v1',
    titleZh: '题组',
    descriptionZh: '生成有稳定题目、选项、语境和词义引用的中英双语题组。',
    projection: 'required',
  },
  'deep-analysis.v1': {
    moduleType: 'deep-analysis',
    schemaVersion: 'deep-analysis.v1',
    titleZh: '深入解析',
    descriptionZh: '生成核心分析、答案理由、证据、逐项解析和最强迷惑项对比。',
    projection: 'optional',
  },
  'morphology.v1': {
    moduleType: 'morphology',
    schemaVersion: 'morphology.v1',
    titleZh: '构词分析',
    descriptionZh: '生成词根、词缀、词形变化和构词说明。',
    projection: 'optional',
  },
  'memory-strategy.v1': {
    moduleType: 'memory-strategy',
    schemaVersion: 'memory-strategy.v1',
    titleZh: '记忆提示',
    descriptionZh: '生成固定的语义联想、语境回忆、易混对比或复习提示。',
    projection: 'optional',
  },
} as const satisfies Record<ContentModuleSchemaVersion, ContentModuleDefinition>

export function contentModuleHash(
  module: Pick<
    ContentModule,
    'moduleKey' | 'moduleType' | 'schemaVersion' | 'position' | 'payload'
  >,
): string {
  return stableGenerationHash({
    moduleKey: module.moduleKey,
    moduleType: module.moduleType,
    schemaVersion: module.schemaVersion,
    position: module.position,
    payload: module.payload,
  })
}

export function sealContentModule(value: {
  moduleKey: string
  moduleType: ContentModuleType
  schemaVersion: ContentModuleSchemaVersion
  position: number
  payload: unknown
}): ContentModule {
  return parseContentModule({ ...value, contentHash: stableGenerationHash(value) })
}

export function parseContentModule(value: unknown): ContentModule {
  const parsed = contentModuleSchema.parse(value)
  if (parsed.contentHash !== contentModuleHash(parsed)) {
    throw new TypeError(`内容模块 ${parsed.moduleKey} 的 hash 与模块内容不一致`)
  }
  return parsed
}

export function safeParseContentModule(value: unknown) {
  const parsed = contentModuleSchema.safeParse(value)
  if (!parsed.success) return parsed
  if (parsed.data.contentHash !== contentModuleHash(parsed.data)) {
    return {
      success: false as const,
      error: new TypeError(`内容模块 ${parsed.data.moduleKey} 的 hash 与模块内容不一致`),
    }
  }
  return parsed
}
