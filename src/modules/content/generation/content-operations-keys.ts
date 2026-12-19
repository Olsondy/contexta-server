export const CONTENT_OPERATIONS_DEFINITION_VERSION = 'content-operations-definition.v1' as const
export const CONTENT_OPERATIONS_DOMAIN_KEY = 'content.operations' as const
export const CONTENT_OPERATIONS_AGENT_CODE = 'content-operations-agent' as const

export const CONTENT_GENERATE_INTENT_KEY = 'content.generate' as const
export const WORDBOOK_INSPECT_INTENT_KEY = 'wordbook.inspect' as const
export const CONTENT_STATS_INTENT_KEY = 'content.stats' as const
export const TASK_INSPECT_INTENT_KEY = 'task.inspect' as const
export const VOCABULARY_TRAINING_RECIPE_KEY = 'vocabulary-training.v1' as const

export const contentOperationsIntentKeys = [
  CONTENT_GENERATE_INTENT_KEY,
  WORDBOOK_INSPECT_INTENT_KEY,
  CONTENT_STATS_INTENT_KEY,
  TASK_INSPECT_INTENT_KEY,
] as const
export type ContentOperationsIntentKey = (typeof contentOperationsIntentKeys)[number]

export const contentOperationsPromptOperationKeys = [
  'interaction.intent.route',
  'interaction.intent.content.generate',
  'interaction.intent.wordbook.inspect',
  'interaction.intent.content.stats',
  'interaction.intent.task.inspect',
  'execution.recipe.vocabulary-training.generate',
] as const
export type ContentOperationsPromptOperationKey =
  (typeof contentOperationsPromptOperationKeys)[number]

export const contentOperationsPromptOperationLabels: Readonly<
  Record<ContentOperationsPromptOperationKey, string>
> = {
  'interaction.intent.route': '识别目标',
  'interaction.intent.content.generate': '内容生成澄清',
  'interaction.intent.wordbook.inspect': '词本查询',
  'interaction.intent.content.stats': '内容统计',
  'interaction.intent.task.inspect': '任务查询',
  'execution.recipe.vocabulary-training.generate': '生成单词内容',
}
