import { z } from 'zod'
import type { ClarificationStrategyVersionBody } from './agent-configuration-contracts'
import {
  type AgentConfigurationRef,
  type AgentResolvedConfiguration,
  agentConfigurationPromptVersionId,
  agentConfigurationRef,
  agentResolvedConfigurationSchema,
} from './agent-configuration-resolver'
import { compileAgentSystemPolicy, resolveAllowedAgentTools } from './agent-policy'
import type { ConfirmedFactValues } from './clarification-strategy-runtime'
import {
  evaluateClarificationStrategy,
  stepAfterPurposeList,
} from './clarification-strategy-runtime'
import { ALL_PURPOSES } from './learning-purpose'
import { stableGenerationHash } from './stable-hash'

const nonEmptyTextSchema = z.string().trim().min(1)

export { ALL_PURPOSES }

/** What the operator wants from this Turn, declared by the model; absent means content.generate. */
export const agentTurnIntents = [
  'content.generate',
  'wordbook.inspect',
  'content.stats',
  'task.inspect',
  'other',
] as const

const SUGGESTION_REASON_MAX_LENGTH = 1_000

export const agentTurnModelOutputSchema = z.strictObject({
  schemaVersion: z.literal('agent-turn-output.v1'),
  intent: z.enum(agentTurnIntents).optional(),
  responseText: nonEmptyTextSchema.max(4_000),
  factObservations: z
    .array(
      z
        .strictObject({
          factId: nonEmptyTextSchema.max(120),
          /** Learning purpose name a purpose-level Fact belongs to; absent for scheme-level Facts. */
          purpose: nonEmptyTextSchema.max(80).optional(),
          kind: z.enum(['explicit', 'suggestion']),
          value: z.unknown(),
          confidence: z.number().min(0).max(1),
          sourceText: nonEmptyTextSchema,
        })
        // A quote of the operator's message is as long as the message makes it. Only a suggestion's
        // reason is shown and reused, within the limit of `suggestionSchema`.
        .refine(
          (observation) =>
            observation.kind === 'explicit' ||
            observation.sourceText.length <= SUGGESTION_REASON_MAX_LENGTH,
          {
            path: ['sourceText'],
            message: `suggestion 的推荐依据不能超过 ${SUGGESTION_REASON_MAX_LENGTH} 个字符`,
          },
        ),
    )
    .max(100),
  unsupportedRequests: z.array(nonEmptyTextSchema.max(500)).max(10),
})

export type AgentTurnModelOutput = z.infer<typeof agentTurnModelOutputSchema>

const suggestionSchema = z.strictObject({
  factId: nonEmptyTextSchema.max(120),
  purpose: nonEmptyTextSchema.max(80).optional(),
  value: z.unknown(),
  reason: nonEmptyTextSchema.max(SUGGESTION_REASON_MAX_LENGTH),
  sourceMessageId: z.uuid().optional(),
})

export type CompileAgentTurnInput = {
  configuration: AgentResolvedConfiguration
  configurationHash: string
  recipeKey?: string | null
  confirmedFacts: ConfirmedFactValues
  suggestions: z.infer<typeof suggestionSchema>[]
  recentMessages: Array<{ role: 'user' | 'assistant'; content: string }>
  userMessage: string
}

export type CompiledAgentTurnRequest = {
  schemaVersion: 'compiled-agent-turn.v1'
  provenance: {
    configuration: AgentConfigurationRef
    promptVersionId: string
    platformPolicy: AgentConfigurationRef['platformPolicy']
    domainPolicy: AgentConfigurationRef['domainPolicy']
  }
  system: string
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  allowedTools: string[]
  repairPrompt: {
    template: string
    variableAllowlist: string[]
  }
  responseSchemaVersion: 'agent-turn-output.v1'
  inputHash: string
  renderedPromptHash: string
}

function renderRegisteredTemplate(
  template: string,
  allowlist: readonly string[],
  values: Record<string, unknown>,
): string {
  const allowed = new Set(allowlist)
  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu, (_match, variable: string) => {
    if (!allowed.has(variable)) throw new Error(`Prompt 使用了未授权变量：${variable}`)
    return JSON.stringify(values[variable] ?? null)
  })
}

function strategyPromptSummary(
  strategy: ClarificationStrategyVersionBody,
): Record<string, unknown> {
  return {
    schemaVersion: strategy.schemaVersion,
    intentKey: strategy.intentKey,
    interaction: strategy.interaction,
    purposeListFactId: strategy.purposeListFactId ?? null,
    requirementGroups: strategy.requirementGroups,
    factDefinitions: strategy.factDefinitions.map((fact) => ({
      factId: fact.factId,
      scope: fact.scope,
      displayName: fact.displayName,
      description: fact.description,
      valueType: fact.valueType,
      candidatePolicy: fact.candidatePolicy,
      validation: fact.validation,
      contextFactIds: fact.contextFactIds,
    })),
  }
}

function agentTurnOutputContract(declaresIntent: boolean): Record<string, unknown> {
  return {
    schemaVersion: 'agent-turn-output.v1',
    ...(declaresIntent ? { intent: agentTurnIntents.join(' | ') } : {}),
    responseText: '面向运营人员的简洁自然语言回复；不能为空',
    factObservations: [
      {
        factId: '只能使用冻结 Clarification Strategy 中注册的 factId',
        purpose:
          'scope=purpose 的 Fact 必须填写所属学习用途名称，且该用途已在用途清单中；同一要求适用于全部用途时填写 *；scope=scheme 的 Fact 省略此字段',
        kind: 'explicit 或 suggestion；用户明确表达时才可使用 explicit',
        value: '符合对应 FactDefinition valueType 与 validation 的 JSON 值',
        confidence: '0 到 1 之间的数字',
        sourceText:
          'explicit 必须引用用户原文；suggestion 说明推荐依据，不得冒充用户确认；不能为空',
      },
    ],
    unsupportedRequests: ['超出当前能力或安全边界的请求；没有时返回空数组'],
  }
}

export function compileAgentTurnPrompt(rawInput: CompileAgentTurnInput): CompiledAgentTurnRequest {
  const configuration = agentResolvedConfigurationSchema.parse(rawInput.configuration)
  if (stableGenerationHash(configuration) !== rawInput.configurationHash) {
    throw new Error('Conversation 冻结的助手配置与 hash 不一致')
  }
  const recipe = rawInput.recipeKey
    ? configuration.recipes.find((candidate) => candidate.recipeKey === rawInput.recipeKey)
    : configuration.recipes[0]
  if (!recipe) throw new Error('Conversation 冻结的配置没有开放该内容类型')
  const profile = configuration.profile
  const strategy = recipe.strategy
  const routePrompt = configuration.promptOperations['interaction.intent.route']
  if (!routePrompt) throw new Error('助手配置缺少 Intent route operation')
  const suggestions = z.array(suggestionSchema).parse(rawInput.suggestions)
  const evaluation = evaluateClarificationStrategy(strategy, rawInput.confirmedFacts)
  const upcomingFactIds = stepAfterPurposeList(strategy, rawInput.confirmedFacts)
  const taskPrompt = renderRegisteredTemplate(
    routePrompt.taskPromptTemplate,
    routePrompt.variableAllowlist,
    {
      message: rawInput.userMessage,
      conversation: {
        confirmedFacts: evaluation.normalizedFacts,
        purposes: evaluation.purposes.map((purpose) => purpose.name),
        suggestions,
        missingFacts: evaluation.missingFacts,
        unresolvedAlternativeGroupIds: evaluation.unresolvedAlternativeGroupIds,
        issues: evaluation.issues,
      },
      pendingClarification: evaluation.nextStep
        ? {
            ...evaluation.nextStep,
            facts:
              evaluation.nextStep.kind === 'facts'
                ? evaluation.nextStep.factIds.flatMap((factId) =>
                    strategy.factDefinitions.filter((fact) => fact.factId === factId),
                  )
                : [],
            ...(upcomingFactIds
              ? {
                  upcoming: {
                    afterConfirming: strategy.purposeListFactId,
                    scope: 'purpose',
                    facts: upcomingFactIds.flatMap((factId) =>
                      strategy.factDefinitions.filter((fact) => fact.factId === factId),
                    ),
                  },
                }
              : {}),
          }
        : null,
    },
  )
  const policy = compileAgentSystemPolicy(profile)
  const allowedTools = resolveAllowedAgentTools(profile)
  // Objectives frozen before these tools existed keep the generation-only contract.
  const declaresIntent = allowedTools.includes('list_wordbooks')
  const understands = allowedTools.includes('understand_request')
  const system = [
    policy,
    `冻结 Clarification Strategy：\n${JSON.stringify(strategyPromptSummary(strategy))}`,
    `Agent Interaction Task Prompt：\n${taskPrompt}`,
    `严格输出契约（${routePrompt.outputSchemaVersion}）：只返回以下形状的 JSON 对象，不得使用 extractedFacts、suggestions、pendingClarifications、resolvedAlternativeGroups、issues、nextAction 或任何其他字段：\n${JSON.stringify(agentTurnOutputContract(declaresIntent))}\nfactId 必须来自冻结 Strategy；kind=explicit 只用于用户明确表达，kind=suggestion 绝不能自动确认；即使没有观察或不支持项，也必须返回空数组；不得输出隐藏推理。`,
    '公开回复要求：responseText 面向内容运营人员，只说明理解结果、需要补充的信息和下一步操作。不得出现 Scheme、Facts、Recipe、Strategy、Schema、Tool、Prompt、Provider、Snapshot、Run、Stage、Job、Hash、确定性编译、受控模式等内部实现术语，也不得输出 JSON。',
    '一个方案可以包含多个学习用途。用户一句话提到多个用途时，先把全部用途名称作为用途清单输出；每个用途的选词、目标、难度、内容场景和词本名称彼此独立，需按用途分别输出观察并填写 purpose。用户对全部用途给出同一要求时（例如“两本都要 20 个词”），输出一条 purpose 为 * 的观察；只对部分用途给出时，为这些用途各输出一条观察。用途是词本的学习目的，内容场景只是例句与题目发生的场景，不得把场景当作用途。',
    '对于已注册但不属于必填问题组的可选词本元数据，也按对应 candidatePolicy 与 contextFactIds 提供用途级 suggestion，等待方案卡片确认；不追加澄清问题，不把建议当作 explicit。',
    '候选值必须同时保存在 factObservations 的 kind=suggestion 中，不能只写在 responseText。entity_ref_list 在模型输出中使用完整的名称字符串数组，真实实体由服务端解析，不得编造实体 ID。大型候选列表必须完整输出在 value 中，不得只提供前几项；responseText 只概括依据和数量，不逐项复述大型列表。用户明确采用已展示的完整候选列表后，才可将同一列表输出为 explicit。',
    '提问顺序由服务端决定，不按 Strategy 的声明顺序推断。pendingClarification.upcoming 存在时，它列出用途确认后紧接着要问的问题：本轮输出用途清单时，同时为每个用途就其中候选来源为模型建议的问题各给出 suggestion，并在 responseText 中引导运营人员确认这些问题；不要提前为选词、题目数量等后续问题给出建议或追问。',
    '内容按学习用途与内容主题隔离。targetTheme 仅在用户明确沿用已有主题时填写主题名称，先用 get_scheme_context 核对；不能只因场景相同自行认定同一主题。加入已有词本时沿用该词本主题，不另建主题。未指定主题时根据已确认的内容场景在最终方案卡提出新主题，不增加重复必填问题。',
    'entity_ref 在模型输出中使用用户所说的实体名称字符串，真实实体由服务端解析。只有用户明确要求把词加入某本已有词本时，才为对应用途输出 explicit 的 targetWordbook（值为词本名称）；同一用途此时不得再输出 wordbookName 或 wordbookTitleEn。不得根据查询结果或上下文自行推测要加入的词本。',
    ...(understands
      ? [
          '每轮先调用 understand_request：用一两句话复述你对这条消息的理解，并列出要点。它不读写数据，只让运营人员先看到你的理解，理解错了可以及时纠正。',
        ]
      : []),
    ...(declaresIntent
      ? [
          '本轮意图：先判断这条消息要做什么，写入 intent。content.generate：整理内容生产要求、回答确认卡或推荐选词；wordbook.inspect：查询词本数量、列表、状态或某本词本；content.stats：统计词条与内容状态；task.inspect：查询生成任务进度；other：询问助手能力等其他问题。',
          '查询类意图（wordbook.inspect、content.stats、task.inspect）必须先调用对应查询工具，responseText 只依据工具结果回答，可以分点列出；工具没有返回的数据不能猜测。查询时 factObservations 返回空数组，不追问内容生产要求；查询不会改变正在整理的内容方案，下次消息可以继续整理。调用工具之后的最后一条回复同样只能是严格输出契约中的 JSON 对象：查询回答（包括分点列表）写进 responseText 字符串，不能直接输出 Markdown 或纯文本。',
        ]
      : []),
  ].join('\n\n')
  const messages = [
    ...rawInput.recentMessages.slice(-20),
    { role: 'user' as const, content: rawInput.userMessage },
  ]
  const inputHash = stableGenerationHash({
    configurationHash: rawInput.configurationHash,
    recipeKey: recipe.recipeKey,
    confirmedFacts: evaluation.normalizedFacts,
    suggestions,
    recentMessages: messages,
  })
  return {
    schemaVersion: 'compiled-agent-turn.v1',
    provenance: {
      configuration: agentConfigurationRef(configuration, rawInput.configurationHash),
      promptVersionId: agentConfigurationPromptVersionId(rawInput.configurationHash),
      platformPolicy: configuration.policy.platformPolicy,
      domainPolicy: configuration.policy.domainPolicy,
    },
    system,
    messages,
    allowedTools,
    repairPrompt: {
      template: routePrompt.repairPromptTemplate,
      variableAllowlist: routePrompt.repairVariableAllowlist,
    },
    responseSchemaVersion: 'agent-turn-output.v1',
    inputHash,
    renderedPromptHash: stableGenerationHash({ system, messages, inputHash }),
  }
}
