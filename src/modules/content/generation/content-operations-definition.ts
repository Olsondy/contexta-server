import type { AgentIntentMode, AgentOutcomePolicy } from '@/modules/agent/platform-contracts'
import {
  type AgentProfileVersionBody,
  type AgentPromptPackOperations,
  agentPromptPackOperationsSchema,
  type ClarificationStrategyVersionBody,
} from './agent-configuration-contracts'
import type { AgentToolName } from './agent-contracts'
import {
  CONTENT_GENERATE_INTENT_KEY,
  CONTENT_OPERATIONS_AGENT_CODE,
  CONTENT_OPERATIONS_DEFINITION_VERSION,
  CONTENT_OPERATIONS_DOMAIN_KEY,
  CONTENT_STATS_INTENT_KEY,
  type ContentOperationsIntentKey,
  type ContentOperationsPromptOperationKey,
  contentOperationsPromptOperationKeys,
  TASK_INSPECT_INTENT_KEY,
  VOCABULARY_TRAINING_RECIPE_KEY,
  WORDBOOK_INSPECT_INTENT_KEY,
} from './content-operations-keys'
import promptPackSeed from './seeds/content-operations-prompt-pack.v2.json'
import { stableGenerationHash } from './stable-hash'
import type { VocabularyTrainingRecipeConfiguration } from './tts-capabilities'
import { vocabularyTrainingRecipeDefinition } from './vocabulary-training-recipe'

export { CONTENT_OPERATIONS_DEFINITION_VERSION } from './content-operations-keys'

export type GenerationRecipeDefinition = {
  recipeKey: typeof VOCABULARY_TRAINING_RECIPE_KEY
  intentKey: typeof CONTENT_GENERATE_INTENT_KEY
  label: string
  promptOperationKeys: readonly ContentOperationsPromptOperationKey[]
  /** Default copy plus code-owned structure; structural fields are never overridable. */
  defaultStrategy: ClarificationStrategyVersionBody
  /**
   * Admin labels of the requirement groups, keyed by group ID. Presentation only: not part of the
   * Clarification Strategy, the frozen snapshot or any model prompt, and not operator-editable.
   */
  requirementGroupLabels: Readonly<Record<string, string>>
  createDefaultConfiguration: () => VocabularyTrainingRecipeConfiguration
}

export type ContentOperationsIntentDefinition = {
  intentKey: ContentOperationsIntentKey
  mode: AgentIntentMode
  outcomePolicy: AgentOutcomePolicy
  toolKeys: readonly AgentToolName[]
  promptOperationKeys: readonly ContentOperationsPromptOperationKey[]
  recipeKeys: readonly GenerationRecipeDefinition['recipeKey'][]
}

export type AgentIdentityCopy = Omit<AgentProfileVersionBody, 'schemaVersion' | 'allowedTools'>

export type CopyScopeKey = 'agent' | `recipe:${GenerationRecipeDefinition['recipeKey']}`

export function recipeCopyScopeKey(
  recipeKey: GenerationRecipeDefinition['recipeKey'],
): CopyScopeKey {
  return `recipe:${recipeKey}`
}

export const contentOperationsIntentDefinitions: readonly ContentOperationsIntentDefinition[] = [
  {
    intentKey: CONTENT_GENERATE_INTENT_KEY,
    mode: 'generation',
    outcomePolicy: 'approved_scheme',
    toolKeys: [
      'understand_request',
      'get_content_standard',
      'list_content_capabilities',
      'get_scheme_context',
      'validate_scheme_draft',
      'create_scheme_proposal',
      'list_wordbooks',
      'get_wordbook_summary',
    ],
    promptOperationKeys: ['interaction.intent.route', 'interaction.intent.content.generate'],
    recipeKeys: [VOCABULARY_TRAINING_RECIPE_KEY],
  },
  {
    intentKey: WORDBOOK_INSPECT_INTENT_KEY,
    mode: 'query',
    outcomePolicy: 'direct_answer',
    toolKeys: ['understand_request', 'list_wordbooks', 'get_wordbook_summary'],
    promptOperationKeys: ['interaction.intent.route', 'interaction.intent.wordbook.inspect'],
    recipeKeys: [],
  },
  {
    intentKey: CONTENT_STATS_INTENT_KEY,
    mode: 'query',
    outcomePolicy: 'direct_answer',
    toolKeys: ['understand_request', 'get_content_statistics', 'list_wordbooks'],
    promptOperationKeys: ['interaction.intent.route', 'interaction.intent.content.stats'],
    recipeKeys: [],
  },
  {
    intentKey: TASK_INSPECT_INTENT_KEY,
    mode: 'query',
    outcomePolicy: 'direct_answer',
    toolKeys: ['understand_request', 'list_tasks', 'get_task_summary'],
    promptOperationKeys: ['interaction.intent.route', 'interaction.intent.task.inspect'],
    recipeKeys: [],
  },
]

export const generationRecipeDefinitions: readonly GenerationRecipeDefinition[] = [
  vocabularyTrainingRecipeDefinition,
]

export const defaultAgentIdentityCopy: AgentIdentityCopy = {
  roleName: 'Contexta 内容运营助手',
  businessGoal:
    '在已注册能力和权限范围内查询内容业务事实、协助形成可审核提案，并把内容生成要求整理为可执行方案。',
  interactionGuidelines: [
    '优先保留用户已经明确表达的事实，只澄清缺失、冲突或低置信度内容。',
    '解释每项缺失事实对生成结果的影响，并提供少量受限建议。',
    '建议不等于用户确认，不得自动选择候选或批准方案。',
    '一次只推进一个主要澄清问题。',
  ],
  systemPromptFragment:
    '你是 Contexta 的内容运营助手。你只能在冻结 Capability Set 中识别业务目标、读取授权事实、整理已确认要求、提出受限建议或形成等待人工批准的 Proposal。查询回答必须来自工具结果，不能猜测业务数据。',
}

/** Tools are declared once per intent; the profile boundary is their ordered union. */
export function contentOperationsAgentTools(): AgentToolName[] {
  return [...new Set(contentOperationsIntentDefinitions.flatMap((intent) => intent.toolKeys))]
}

export const defaultContentOperationsPromptOperations: AgentPromptPackOperations =
  agentPromptPackOperationsSchema.parse(promptPackSeed)

/** Interaction operations belong to the agent scope; execution operations to their recipe. */
export function promptOperationCopyScope(
  operationKey: ContentOperationsPromptOperationKey,
): CopyScopeKey {
  const recipe = generationRecipeDefinitions.find((candidate) =>
    candidate.promptOperationKeys.includes(operationKey),
  )
  return recipe ? recipeCopyScopeKey(recipe.recipeKey) : 'agent'
}

export const contentOperationsDefinitionHash = stableGenerationHash({
  version: CONTENT_OPERATIONS_DEFINITION_VERSION,
  domainKey: CONTENT_OPERATIONS_DOMAIN_KEY,
  agentCode: CONTENT_OPERATIONS_AGENT_CODE,
  intents: contentOperationsIntentDefinitions,
  recipes: generationRecipeDefinitions.map((recipe) => ({
    recipeKey: recipe.recipeKey,
    intentKey: recipe.intentKey,
    promptOperationKeys: recipe.promptOperationKeys,
    defaultStrategy: recipe.defaultStrategy,
    defaultConfiguration: recipe.createDefaultConfiguration(),
  })),
  defaultAgentIdentityCopy,
  promptOperationKeys: contentOperationsPromptOperationKeys,
  defaultPromptOperations: defaultContentOperationsPromptOperations,
})

/** Example values used only to preview rendered prompt templates on the configuration page. */
export const promptVariablePreviewSamples: Readonly<Record<string, unknown>> = {
  message: '帮我做雅思和日常英语两本词本，雅思的题目用校园生活场景',
  conversation: {
    confirmedFacts: {
      learningPurposes: ['雅思词汇训练', '日常英语'],
      purposes: { 雅思词汇训练: { learningScenes: ['校园生活'] } },
    },
    purposes: ['雅思词汇训练', '日常英语'],
    missingFacts: [
      { factId: 'learningGoal', scopeKey: '雅思词汇训练', purposeName: '雅思词汇训练' },
    ],
  },
  pendingClarification: {
    kind: 'facts',
    scopeKey: '雅思词汇训练',
    purposeName: '雅思词汇训练',
    factIds: ['purposeGuidance', 'learningGoal', 'difficulty'],
  },
  scheme: {
    purposes: [{ name: '雅思词汇训练' }],
    rules: { difficulty: 'B2', questionsPerItem: 6 },
  },
  word: { lemma: 'negotiate' },
  reviewedContexts: [],
  purpose: {
    name: '雅思词汇训练',
    guidance: '面向学术阅读常见话题，语言以 B2–C1 为主，原创内容，不引用真题或官方材料。',
  },
  operatorNote: '例句更口语化，阅读换成更短的句子',
  candidate: { schemaVersion: 'generated-content.v1' },
  errors: [{ code: 'ANSWER_EXPLANATION_MISMATCH', path: 'exercise.questions[0]' }],
}
