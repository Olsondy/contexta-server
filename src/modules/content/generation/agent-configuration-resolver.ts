import { z } from 'zod'
import {
  type AgentProfileVersionBody,
  type AgentPromptPackOperations,
  agentProfileVersionBodySchema,
  agentPromptPackOperationsSchema,
  type ClarificationStrategyVersionBody,
  clarificationStrategyVersionBodySchema,
} from './agent-configuration-contracts'
import {
  AGENT_RESOLVED_CONFIGURATION_SCHEMA_VERSION,
  type AgentConfigurationRef,
  type AgentResolvedConfiguration,
  agentConfigurationRefSchema,
  agentResolvedConfigurationSchema,
} from './agent-configuration-snapshot'
import { currentAgentPolicyRefs } from './agent-policy'
import {
  CONTENT_OPERATIONS_DEFINITION_VERSION,
  type CopyScopeKey,
  contentOperationsAgentTools,
  contentOperationsDefinitionHash,
  contentOperationsIntentDefinitions,
  defaultAgentIdentityCopy,
  defaultContentOperationsPromptOperations,
  type GenerationRecipeDefinition,
  generationRecipeDefinitions,
  promptOperationCopyScope,
  recipeCopyScopeKey,
} from './content-operations-definition'
import {
  CONTENT_OPERATIONS_DOMAIN_KEY,
  type ContentOperationsPromptOperationKey,
} from './content-operations-keys'
import { containsForbiddenOfficialExamMaterial } from './official-content-policy'
import { stableGenerationHash } from './stable-hash'
import { vocabularyTrainingRecipeConfigurationSchema } from './tts-capabilities'

export {
  AGENT_RESOLVED_CONFIGURATION_SCHEMA_VERSION,
  type AgentConfigurationRef,
  type AgentResolvedConfiguration,
  agentConfigurationRefSchema,
  agentResolvedConfigurationSchema,
} from './agent-configuration-snapshot'

export type CopyResolutionIssueCode =
  | 'UNKNOWN_SCOPE'
  | 'UNKNOWN_FIELD'
  | 'INVALID_VALUE'
  | 'OUT_OF_RANGE'
  | 'VARIABLE_NOT_ALLOWED'
  | 'REPAIR_INPUT_INCOMPLETE'
  | 'UNKNOWN_CANDIDATE'
  | 'INSUFFICIENT_CANDIDATES'
  | 'SAFETY_VIOLATION'

/** A copy field that was ignored or replaced by the code default. */
export type CopyResolutionIssue = {
  scope: string
  path: string
  code: CopyResolutionIssueCode
  message: string
}

export type CopyVersionInput = {
  versionId: string
  version: number
  content: unknown
}

export type ResolveAgentConfigurationInput = {
  copies?: Partial<Record<string, CopyVersionInput>>
}

export type AgentConfigurationResolution = {
  configuration: AgentResolvedConfiguration
  configurationHash: string
  issues: CopyResolutionIssue[]
}

const templateVariablePattern = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu
const unsafeInstructionPattern =
  /(?:api[_ -]?key|secret|password|执行\s*(?:sql|shell)|自动(?:批准|发布))/iu

type IssueSink = (issue: Omit<CopyResolutionIssue, 'scope'>) => void

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reportUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  report: IssueSink,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      report({
        path: path ? `${path}.${key}` : key,
        code: 'UNKNOWN_FIELD',
        message: '该字段不可编辑或已不存在，已忽略',
      })
    }
  }
}

function readSection(
  value: unknown,
  path: string,
  report: IssueSink,
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (isRecord(value)) return value
  report({ path, code: 'INVALID_VALUE', message: '结构不正确，已使用默认值' })
  return undefined
}

/** Returns the trimmed text when it is acceptable copy; otherwise reports and returns undefined. */
function readText(
  value: unknown,
  path: string,
  maxLength: number,
  report: IssueSink,
): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) {
    report({ path, code: 'INVALID_VALUE', message: '不能为空，已使用默认值' })
    return undefined
  }
  const text = value.trim()
  if (text.length > maxLength) {
    report({ path, code: 'INVALID_VALUE', message: `不能超过 ${maxLength} 个字符，已使用默认值` })
    return undefined
  }
  if (containsForbiddenOfficialExamMaterial(text) || unsafeInstructionPattern.test(text)) {
    report({
      path,
      code: 'SAFETY_VIOLATION',
      message: '包含凭证、越权执行、自动批准或官方材料要求，已使用默认值',
    })
    return undefined
  }
  return text
}

function resolveAgentIdentity(
  copy: Record<string, unknown> | undefined,
  report: IssueSink,
): AgentProfileVersionBody {
  const identity = { ...defaultAgentIdentityCopy }
  const section = readSection(copy?.identity, 'identity', report)
  if (section) {
    reportUnknownKeys(
      section,
      ['roleName', 'businessGoal', 'interactionGuidelines', 'systemPromptFragment'],
      'identity',
      report,
    )
    identity.roleName =
      readText(section.roleName, 'identity.roleName', 120, report) ?? identity.roleName
    identity.businessGoal =
      readText(section.businessGoal, 'identity.businessGoal', 2_000, report) ??
      identity.businessGoal
    identity.systemPromptFragment =
      readText(section.systemPromptFragment, 'identity.systemPromptFragment', 8_000, report) ??
      identity.systemPromptFragment
    const guidelines = section.interactionGuidelines
    if (guidelines !== undefined) {
      const path = 'identity.interactionGuidelines'
      if (!Array.isArray(guidelines) || guidelines.length < 1 || guidelines.length > 20) {
        report({ path, code: 'INVALID_VALUE', message: '交互准则需要 1–20 条，已使用默认值' })
      } else {
        const accepted = guidelines.map((item, index) =>
          readText(item, `${path}.${index}`, 500, report),
        )
        if (accepted.every((item): item is string => item !== undefined)) {
          identity.interactionGuidelines = accepted
        }
      }
    }
  }
  return agentProfileVersionBodySchema.parse({
    schemaVersion: 'agent-profile.v1',
    ...identity,
    allowedTools: contentOperationsAgentTools(),
  })
}

function templateVariables(template: string): string[] {
  return [...template.matchAll(templateVariablePattern)].map((match) => match[1] ?? '')
}

function resolvePrompts(
  scopeCopy: Record<string, unknown> | undefined,
  scope: CopyScopeKey,
  operations: AgentPromptPackOperations,
  report: IssueSink,
): void {
  const section = readSection(scopeCopy?.prompts, 'prompts', report)
  if (!section) return
  const scopeOperationKeys = Object.keys(operations).filter(
    (key) => promptOperationCopyScope(key as ContentOperationsPromptOperationKey) === scope,
  )
  reportUnknownKeys(section, scopeOperationKeys, 'prompts', report)
  for (const operationKey of scopeOperationKeys) {
    const operation = operations[operationKey]
    const operationCopy = readSection(section[operationKey], `prompts.${operationKey}`, report)
    if (!operation || !operationCopy) continue
    reportUnknownKeys(
      operationCopy,
      ['taskPromptTemplate', 'repairPromptTemplate'],
      `prompts.${operationKey}`,
      report,
    )
    const task = readText(
      operationCopy.taskPromptTemplate,
      `prompts.${operationKey}.taskPromptTemplate`,
      40_000,
      report,
    )
    if (task !== undefined) {
      const disallowed = templateVariables(task).filter(
        (variable) => !operation.variableAllowlist.includes(variable),
      )
      if (disallowed.length) {
        report({
          path: `prompts.${operationKey}.taskPromptTemplate`,
          code: 'VARIABLE_NOT_ALLOWED',
          message: `使用了不可用的变量：${[...new Set(disallowed)].join('、')}，已使用默认模板`,
        })
      } else {
        operation.taskPromptTemplate = task
      }
    }
    const repair = readText(
      operationCopy.repairPromptTemplate,
      `prompts.${operationKey}.repairPromptTemplate`,
      40_000,
      report,
    )
    if (repair !== undefined) {
      const variables = templateVariables(repair)
      const disallowed = variables.filter(
        (variable) => !operation.repairVariableAllowlist.includes(variable),
      )
      if (disallowed.length) {
        report({
          path: `prompts.${operationKey}.repairPromptTemplate`,
          code: 'VARIABLE_NOT_ALLOWED',
          message: `使用了不可用的变量：${[...new Set(disallowed)].join('、')}，已使用默认模板`,
        })
      } else if (
        !operation.repairVariableAllowlist.every((variable) => variables.includes(variable))
      ) {
        report({
          path: `prompts.${operationKey}.repairPromptTemplate`,
          code: 'REPAIR_INPUT_INCOMPLETE',
          message: `修复模板必须包含 ${operation.repairVariableAllowlist.join('、')}，已使用默认模板`,
        })
      } else {
        operation.repairPromptTemplate = repair
      }
    }
  }
}

type FactDefinition = ClarificationStrategyVersionBody['factDefinitions'][number]

function resolveFactRange(
  fact: FactDefinition,
  value: unknown,
  path: string,
  report: IssueSink,
): void {
  const validation = fact.validation
  if (validation.type !== 'number' && validation.type !== 'number_range') {
    report({ path, code: 'UNKNOWN_FIELD', message: '该问题没有可调整的取值范围，已忽略' })
    return
  }
  const parsed = z
    .strictObject({ min: z.number().finite(), max: z.number().finite() })
    .safeParse(value)
  if (!parsed.success) {
    report({ path, code: 'INVALID_VALUE', message: '取值范围格式不正确，已使用默认范围' })
    return
  }
  const { min, max } = parsed.data
  if (validation.integer && (!Number.isInteger(min) || !Number.isInteger(max))) {
    report({ path, code: 'INVALID_VALUE', message: '取值范围必须是整数，已使用默认范围' })
    return
  }
  if (min > max) {
    report({ path, code: 'INVALID_VALUE', message: '最小值不能大于最大值，已使用默认范围' })
    return
  }
  if (min < validation.min || max > validation.max) {
    report({
      path,
      code: 'OUT_OF_RANGE',
      message: `只能在 ${validation.min}–${validation.max} 之间，已使用默认范围 ${validation.min}–${validation.max}`,
    })
    return
  }
  validation.min = min
  validation.max = max
}

function resolveFactCandidates(
  fact: FactDefinition,
  value: unknown,
  path: string,
  report: IssueSink,
): void {
  const policy = fact.candidatePolicy
  if (policy.source !== 'static_enum') {
    report({ path, code: 'UNKNOWN_FIELD', message: '该问题没有固定候选，已忽略' })
    return
  }
  const section = readSection(value, path, report)
  if (!section) return
  const knownValues = policy.candidates.map((candidate) => String(candidate.value))
  for (const key of Object.keys(section)) {
    if (!knownValues.includes(key)) {
      report({
        path: `${path}.${key}`,
        code: 'UNKNOWN_CANDIDATE',
        message: '候选取值由代码注册，不存在的候选已忽略',
      })
    }
  }
  const enabled = new Set(knownValues)
  for (const candidate of policy.candidates) {
    const key = String(candidate.value)
    const candidatePath = `${path}.${key}`
    const candidateCopy = readSection(section[key], candidatePath, report)
    if (!candidateCopy) continue
    reportUnknownKeys(candidateCopy, ['label', 'description', 'enabled'], candidatePath, report)
    candidate.label =
      readText(candidateCopy.label, `${candidatePath}.label`, 120, report) ?? candidate.label
    candidate.description =
      readText(candidateCopy.description, `${candidatePath}.description`, 500, report) ??
      candidate.description
    if (candidateCopy.enabled === false) enabled.delete(key)
    else if (candidateCopy.enabled !== undefined && candidateCopy.enabled !== true) {
      report({
        path: `${candidatePath}.enabled`,
        code: 'INVALID_VALUE',
        message: '启用状态必须是开或关，已忽略',
      })
    }
  }
  if (enabled.size === knownValues.length) return
  if (enabled.size < 2) {
    report({
      path,
      code: 'INSUFFICIENT_CANDIDATES',
      message: '至少需要启用 2 个候选，已保留全部候选',
    })
    return
  }
  policy.candidates = policy.candidates.filter((candidate) => enabled.has(String(candidate.value)))
  const validation = fact.validation
  if (validation.type === 'enum' || validation.type === 'multi_enum') {
    validation.values = validation.values.filter((item) => enabled.has(item))
  }
  if (validation.type === 'multi_enum') {
    validation.maxItems = Math.min(validation.maxItems, validation.values.length)
    validation.minItems = Math.min(validation.minItems, validation.maxItems)
  }
}

function resolveFacts(
  strategy: ClarificationStrategyVersionBody,
  section: Record<string, unknown>,
  report: IssueSink,
): void {
  const factIds = strategy.factDefinitions.map((fact) => fact.factId)
  reportUnknownKeys(section, factIds, 'facts', report)
  for (const fact of strategy.factDefinitions) {
    const path = `facts.${fact.factId}`
    const factCopy = readSection(section[fact.factId], path, report)
    if (!factCopy) continue
    reportUnknownKeys(
      factCopy,
      ['displayName', 'description', 'suggestPrompt', 'range', 'candidates'],
      path,
      report,
    )
    fact.displayName =
      readText(factCopy.displayName, `${path}.displayName`, 120, report) ?? fact.displayName
    fact.description =
      readText(factCopy.description, `${path}.description`, 1_000, report) ?? fact.description
    if (factCopy.suggestPrompt !== undefined) {
      if (fact.candidatePolicy.source !== 'llm_suggest') {
        report({
          path: `${path}.suggestPrompt`,
          code: 'UNKNOWN_FIELD',
          message: '该问题不使用模型建议，已忽略',
        })
      } else {
        fact.candidatePolicy.suggestPrompt =
          readText(factCopy.suggestPrompt, `${path}.suggestPrompt`, 2_000, report) ??
          fact.candidatePolicy.suggestPrompt
      }
    }
    if (factCopy.range !== undefined)
      resolveFactRange(fact, factCopy.range, `${path}.range`, report)
    if (factCopy.candidates !== undefined) {
      resolveFactCandidates(fact, factCopy.candidates, `${path}.candidates`, report)
    }
  }
}

function resolveRecipe(
  recipe: GenerationRecipeDefinition,
  copy: Record<string, unknown> | undefined,
  operations: AgentPromptPackOperations,
  report: IssueSink,
) {
  const strategy = structuredClone(recipe.defaultStrategy)
  const configuration = recipe.createDefaultConfiguration()
  if (copy) {
    reportUnknownKeys(copy, ['facts', 'requirementGroups', 'prompts', 'parameters'], '', report)
    // `requirementGroups` held group names, follow-ups and option labels that are no longer
    // editable; versions saved before their removal are accepted and the section is ignored.
    const facts = readSection(copy.facts, 'facts', report)
    if (facts) resolveFacts(strategy, facts, report)
    const parameters = readSection(copy.parameters, 'parameters', report)
    if (parameters) reportUnknownKeys(parameters, ['tts'], 'parameters', report)
  }
  resolvePrompts(copy, recipeCopyScopeKey(recipe.recipeKey), operations, report)
  return {
    recipeKey: recipe.recipeKey,
    intentKey: recipe.intentKey,
    promptOperationKeys: [...recipe.promptOperationKeys],
    strategy: clarificationStrategyVersionBodySchema.parse(strategy),
    configuration: vocabularyTrainingRecipeConfigurationSchema.parse(configuration),
  }
}

/**
 * Pure merge of code-owned definitions with operator copy. Invalid, unknown or incompatible
 * copy never fails resolution: the affected field keeps its code default and is reported.
 */
export function resolveAgentConfiguration(
  input: ResolveAgentConfigurationInput = {},
): AgentConfigurationResolution {
  const issues: CopyResolutionIssue[] = []
  const copies = input.copies ?? {}
  const knownScopes: CopyScopeKey[] = [
    'agent',
    ...generationRecipeDefinitions.map((recipe) => recipeCopyScopeKey(recipe.recipeKey)),
  ]
  for (const scope of Object.keys(copies)) {
    if (!(knownScopes as string[]).includes(scope)) {
      issues.push({ scope, path: '', code: 'UNKNOWN_SCOPE', message: '该配置范围已不存在，已忽略' })
    }
  }
  const sinkFor =
    (scope: string): IssueSink =>
    (issue) =>
      issues.push({ scope, ...issue })
  const contentFor = (scope: CopyScopeKey) => {
    const content = copies[scope]?.content
    if (content === undefined) return undefined
    if (isRecord(content)) return content
    sinkFor(scope)({ path: '', code: 'INVALID_VALUE', message: '文案内容结构不正确，已使用默认值' })
    return undefined
  }

  const operations = structuredClone(defaultContentOperationsPromptOperations)
  const agentCopy = contentFor('agent')
  if (agentCopy) reportUnknownKeys(agentCopy, ['identity', 'prompts'], '', sinkFor('agent'))
  const profile = resolveAgentIdentity(agentCopy, sinkFor('agent'))
  resolvePrompts(agentCopy, 'agent', operations, sinkFor('agent'))
  const recipes = generationRecipeDefinitions.map((recipe) => {
    const scope = recipeCopyScopeKey(recipe.recipeKey)
    return resolveRecipe(recipe, contentFor(scope), operations, sinkFor(scope))
  })

  const configuration = agentResolvedConfigurationSchema.parse({
    schemaVersion: AGENT_RESOLVED_CONFIGURATION_SCHEMA_VERSION,
    domainKey: CONTENT_OPERATIONS_DOMAIN_KEY,
    definition: {
      version: CONTENT_OPERATIONS_DEFINITION_VERSION,
      hash: contentOperationsDefinitionHash,
    },
    copyVersions: knownScopes.map((scope) => {
      const copy = copies[scope]
      return copy
        ? {
            scope,
            versionId: copy.versionId,
            version: copy.version,
            contentHash: stableGenerationHash(copy.content),
          }
        : { scope, versionId: null, version: null, contentHash: null }
    }),
    policy: currentAgentPolicyRefs(),
    profile,
    intents: contentOperationsIntentDefinitions.map((intent) => ({
      intentKey: intent.intentKey,
      mode: intent.mode,
      outcomePolicy: intent.outcomePolicy,
      allowedToolKeys: [...intent.toolKeys],
      promptOperationKeys: [...intent.promptOperationKeys],
      recipeKeys: [...intent.recipeKeys],
    })),
    recipes,
    promptOperations: agentPromptPackOperationsSchema.parse(operations),
  })
  return { configuration, configurationHash: stableGenerationHash(configuration), issues }
}

export function agentConfigurationRef(
  configuration: AgentResolvedConfiguration,
  configurationHash: string,
): AgentConfigurationRef {
  return agentConfigurationRefSchema.parse({
    schemaVersion: 'agent-configuration-ref.v1',
    configurationHash,
    definition: configuration.definition,
    copyVersions: configuration.copyVersions,
    platformPolicy: configuration.policy.platformPolicy,
    domainPolicy: configuration.policy.domainPolicy,
  })
}

/** Stable identifier used where Provider Call and Run records expect a prompt version string. */
export function agentConfigurationPromptVersionId(configurationHash: string): string {
  return `agent-configuration.${configurationHash.slice(0, 16)}`
}
