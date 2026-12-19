import { z } from 'zod'

import { agentPromptOperationKeySchema } from '@/modules/agent/platform-contracts'
import { agentToolNames } from './agent-contracts'
import {
  CONTENT_GENERATE_INTENT_KEY,
  CONTENT_OPERATIONS_DOMAIN_KEY,
  VOCABULARY_TRAINING_RECIPE_KEY,
} from './content-operations-keys'

const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*$/)
const nonEmptyTextSchema = z.string().trim().min(1)
export const CONTENT_GENERATION_INTENT_KEY = CONTENT_GENERATE_INTENT_KEY
export const CONTENT_DOMAIN_POLICY_KEY = CONTENT_OPERATIONS_DOMAIN_KEY

export const agentProfileVersionBodySchema = z.strictObject({
  schemaVersion: z.literal('agent-profile.v1'),
  roleName: nonEmptyTextSchema.max(120),
  businessGoal: nonEmptyTextSchema.max(2_000),
  interactionGuidelines: z.array(nonEmptyTextSchema.max(500)).min(1).max(20),
  allowedTools: z.array(z.enum(agentToolNames)).max(agentToolNames.length),
  systemPromptFragment: nonEmptyTextSchema.max(8_000),
})

export type AgentProfileVersionBody = z.infer<typeof agentProfileVersionBodySchema>

const candidateValueSchema = z.union([
  z.string().trim().min(1).max(2_000),
  z.number().finite(),
  z.boolean(),
])

export const factCandidateOptionSchema = z.strictObject({
  value: candidateValueSchema,
  label: nonEmptyTextSchema.max(120),
  description: nonEmptyTextSchema.max(500),
})

const factCandidatePolicySchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('none') }),
  z.strictObject({
    source: z.literal('static_enum'),
    candidates: z.array(factCandidateOptionSchema).min(2).max(50),
  }),
  z.strictObject({
    source: z.literal('llm_suggest'),
    suggestPrompt: nonEmptyTextSchema.max(2_000),
    constraints: z.strictObject({
      minOptions: z.number().int().min(1).max(4).default(2),
      maxOptions: z.number().int().min(2).max(4),
      mustIncludeCustom: z.boolean().default(true),
    }),
  }),
])

const textValidationSchema = z.strictObject({
  type: z.literal('text'),
  minLength: z.number().int().min(1).default(1),
  maxLength: z.number().int().min(1).max(40_000),
})

const numberValidationSchema = z.strictObject({
  type: z.literal('number'),
  min: z.number().finite(),
  max: z.number().finite(),
  integer: z.boolean().default(true),
})

const booleanValidationSchema = z.strictObject({ type: z.literal('boolean') })

const enumValidationSchema = z.strictObject({
  type: z.literal('enum'),
  values: z.array(nonEmptyTextSchema.max(120)).min(1).max(100),
})

const multiEnumValidationSchema = z.strictObject({
  type: z.literal('multi_enum'),
  values: z.array(nonEmptyTextSchema.max(120)).min(1).max(100),
  minItems: z.number().int().min(0),
  maxItems: z.number().int().positive().max(100),
})

const numberRangeValidationSchema = z.strictObject({
  type: z.literal('number_range'),
  min: z.number().finite(),
  max: z.number().finite(),
  integer: z.boolean().default(true),
})

const stringListValidationSchema = z.strictObject({
  type: z.literal('string_list'),
  minItems: z.number().int().min(0),
  maxItems: z.number().int().positive().max(500),
  maxItemLength: z.number().int().positive().max(2_000),
})

const entityRefListValidationSchema = z.strictObject({
  type: z.literal('entity_ref_list'),
  entityType: z.literal('content_word'),
  minItems: z.number().int().positive(),
  maxItems: z.number().int().positive().max(500),
})

/** One existing entity named by the operator; the server resolves the name to a real row. */
const entityRefValidationSchema = z.strictObject({
  type: z.literal('entity_ref'),
  entityType: z.enum(['wordbook', 'content_theme']),
})

const allocationValidationSchema = z.strictObject({
  type: z.literal('allocation'),
  keys: z.array(identifierSchema).min(1).max(50),
  minEach: z.number().int().min(0),
  maxEach: z.number().int().positive().max(500),
  totalFrom: z.strictObject({ factId: identifierSchema }),
})

export const factValidationSchema = z.discriminatedUnion('type', [
  textValidationSchema,
  numberValidationSchema,
  booleanValidationSchema,
  enumValidationSchema,
  multiEnumValidationSchema,
  numberRangeValidationSchema,
  stringListValidationSchema,
  entityRefListValidationSchema,
  entityRefValidationSchema,
  allocationValidationSchema,
])

export const factValueTypes = [
  'text',
  'number',
  'boolean',
  'enum',
  'multi_enum',
  'number_range',
  'string_list',
  'entity_ref_list',
  'entity_ref',
  'allocation',
] as const

export const factConsumerKeys = [
  'target.explicitWords',
  'target.requestedItemCount',
  'target.selectionCriteria',
  'target.wordListSource',
  'content.goal',
  'content.learningPurposes',
  'content.purposeGuidance',
  'wordbook.suggestedName',
  'wordbook.suggestedTitleEn',
  'wordbook.description',
  'wordbook.existing',
  'content.questionsPerItem',
  'content.questionDistribution',
  'content.readingLength',
  'content.difficulty',
  'content.analysisDepth',
  'content.scenes',
  'content.theme',
  'content.optionalModules',
  'prompt.genericConstraint',
] as const

export type FactConsumerKey = (typeof factConsumerKeys)[number]

/** Scheme-level Facts are confirmed once; purpose-level Facts once per confirmed purpose. */
export const factScopes = ['scheme', 'purpose'] as const
export type FactScope = (typeof factScopes)[number]

const factDefinitionSchema = z.strictObject({
  factId: identifierSchema,
  scope: z.enum(factScopes).default('scheme'),
  displayName: nonEmptyTextSchema.max(120),
  description: nonEmptyTextSchema.max(1_000),
  valueType: z.enum(factValueTypes),
  sortOrder: z.number().int().min(0).max(100_000),
  askAfter: z.array(identifierSchema).max(20).default([]),
  candidatePolicy: factCandidatePolicySchema,
  validation: factValidationSchema,
  contextFactIds: z.array(identifierSchema).max(30).default([]),
  consumers: z.array(z.enum(factConsumerKeys)).min(1).max(factConsumerKeys.length),
})

const allOfRequirementGroupSchema = z.strictObject({
  groupId: identifierSchema,
  scope: z.enum(factScopes).default('scheme'),
  operator: z.literal('all_of'),
  factIds: z.array(identifierSchema).min(1).max(100),
})

/**
 * `displayName`, `prompt` and alternative `label` are no longer declared or read: follow-ups and
 * conflicts are worded from the member Facts' names. They stay accepted (and kept) only so that
 * snapshots frozen before their removal still parse with an unchanged hash.
 */
const oneOfRequirementGroupSchema = z.strictObject({
  groupId: identifierSchema,
  scope: z.enum(factScopes).default('scheme'),
  displayName: nonEmptyTextSchema.max(120).optional(),
  prompt: nonEmptyTextSchema.max(500).optional(),
  operator: z.literal('one_of'),
  alternatives: z
    .array(
      z.strictObject({
        alternativeId: identifierSchema,
        label: nonEmptyTextSchema.max(120).optional(),
        factIds: z.array(identifierSchema).min(1).max(100),
      }),
    )
    .min(2)
    .max(10),
  /** Followed when no alternative has been answered yet, instead of asking which one applies. */
  defaultAlternativeId: identifierSchema.optional(),
})

export const clarificationRequirementGroupSchema = z.discriminatedUnion('operator', [
  allOfRequirementGroupSchema,
  oneOfRequirementGroupSchema,
])

export const clarificationStrategyVersionBodySchema = z
  .strictObject({
    schemaVersion: z.literal('agent-clarification-strategy.v1'),
    intentKey: z.literal(CONTENT_GENERATION_INTENT_KEY),
    recipeKey: z.literal(VOCABULARY_TRAINING_RECIPE_KEY),
    factDefinitions: z.array(factDefinitionSchema).min(1).max(100),
    requirementGroups: z.array(clarificationRequirementGroupSchema).min(1).max(30),
    /** Scheme-level string_list Fact whose values define the purpose scopes. */
    purposeListFactId: identifierSchema.optional(),
    interaction: z.strictObject({
      minSuggestions: z.number().int().min(1).max(4).default(2),
      maxSuggestions: z.number().int().min(2).max(4),
      /** Facts of one scope asked together in a single paged card; others are asked alone. */
      questionGroups: z
        .array(
          z.strictObject({
            groupId: identifierSchema,
            factIds: z.array(identifierSchema).min(2).max(10),
          }),
        )
        .max(10)
        .default([]),
    }),
  })
  .superRefine((strategy, context) => {
    const factsById = new Map<string, (typeof strategy.factDefinitions)[number]>()
    for (const [index, fact] of strategy.factDefinitions.entries()) {
      if (factsById.has(fact.factId)) {
        context.addIssue({
          code: 'custom',
          path: ['factDefinitions', index, 'factId'],
          message: 'Fact ID 不能重复',
        })
      }
      factsById.set(fact.factId, fact)
      if (fact.valueType !== fact.validation.type) {
        context.addIssue({
          code: 'custom',
          path: ['factDefinitions', index, 'validation', 'type'],
          message: 'Fact valueType 必须与 validation.type 一致',
        })
      }
      if (
        fact.candidatePolicy.source === 'static_enum' &&
        !['text', 'enum', 'multi_enum'].includes(fact.valueType)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['factDefinitions', index, 'candidatePolicy'],
          message: '静态候选只适用于文本或枚举 Fact',
        })
      }
      if (new Set(fact.consumers).size !== fact.consumers.length) {
        context.addIssue({
          code: 'custom',
          path: ['factDefinitions', index, 'consumers'],
          message: 'Fact consumer 不能重复',
        })
      }
    }

    const assertFactRefs = (refs: readonly string[], path: Array<string | number>) => {
      for (const [index, factId] of refs.entries()) {
        if (!factsById.has(factId)) {
          context.addIssue({
            code: 'custom',
            path: [...path, index],
            message: `引用了不存在的 Fact：${factId}`,
          })
        }
      }
    }

    const assertScopedRefs = (
      scope: FactScope,
      refs: readonly string[],
      path: Array<string | number>,
    ) => {
      for (const [index, factId] of refs.entries()) {
        // Purpose Facts may depend on scheme Facts; scheme Facts never depend on one purpose.
        if (scope === 'scheme' && factsById.get(factId)?.scope === 'purpose') {
          context.addIssue({
            code: 'custom',
            path: [...path, index],
            message: `方案级 Fact 不能依赖用途级 Fact：${factId}`,
          })
        }
      }
    }

    for (const [index, fact] of strategy.factDefinitions.entries()) {
      assertFactRefs(fact.askAfter, ['factDefinitions', index, 'askAfter'])
      assertFactRefs(fact.contextFactIds, ['factDefinitions', index, 'contextFactIds'])
      assertScopedRefs(fact.scope, fact.askAfter, ['factDefinitions', index, 'askAfter'])
      if (fact.validation.type === 'allocation') {
        const totalFact = factsById.get(fact.validation.totalFrom.factId)
        if (totalFact?.valueType !== 'number') {
          context.addIssue({
            code: 'custom',
            path: ['factDefinitions', index, 'validation', 'totalFrom', 'factId'],
            message: 'allocation.totalFrom 必须引用 number Fact',
          })
        }
      }
    }

    const groupIds = new Set<string>()
    for (const [groupIndex, group] of strategy.requirementGroups.entries()) {
      if (groupIds.has(group.groupId)) {
        context.addIssue({
          code: 'custom',
          path: ['requirementGroups', groupIndex, 'groupId'],
          message: 'Requirement group ID 不能重复',
        })
      }
      groupIds.add(group.groupId)
      const groupFactIds =
        group.operator === 'all_of'
          ? group.factIds
          : group.alternatives.flatMap((alternative) => alternative.factIds)
      for (const factId of groupFactIds) {
        const fact = factsById.get(factId)
        if (fact && fact.scope !== group.scope) {
          context.addIssue({
            code: 'custom',
            path: ['requirementGroups', groupIndex, 'scope'],
            message: `Requirement group 的作用域必须与其 Fact 一致：${factId}`,
          })
        }
      }
      if (group.operator === 'all_of') {
        assertFactRefs(group.factIds, ['requirementGroups', groupIndex, 'factIds'])
        continue
      }
      const alternativeIds = new Set<string>()
      for (const [alternativeIndex, alternative] of group.alternatives.entries()) {
        if (alternativeIds.has(alternative.alternativeId)) {
          context.addIssue({
            code: 'custom',
            path: [
              'requirementGroups',
              groupIndex,
              'alternatives',
              alternativeIndex,
              'alternativeId',
            ],
            message: 'Alternative ID 不能重复',
          })
        }
        alternativeIds.add(alternative.alternativeId)
        assertFactRefs(alternative.factIds, [
          'requirementGroups',
          groupIndex,
          'alternatives',
          alternativeIndex,
          'factIds',
        ])
      }
      if (group.defaultAlternativeId && !alternativeIds.has(group.defaultAlternativeId)) {
        context.addIssue({
          code: 'custom',
          path: ['requirementGroups', groupIndex, 'defaultAlternativeId'],
          message: `默认路径不存在：${group.defaultAlternativeId}`,
        })
      }
    }

    const hasPurposeFacts = strategy.factDefinitions.some((fact) => fact.scope === 'purpose')
    const purposeList = strategy.purposeListFactId
      ? factsById.get(strategy.purposeListFactId)
      : undefined
    if (
      hasPurposeFacts &&
      (purposeList?.scope !== 'scheme' || purposeList.valueType !== 'string_list')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['purposeListFactId'],
        message: '用途级 Fact 需要一个方案级 string_list 用途清单 Fact',
      })
    }

    const groupedFactIds = new Set<string>()
    for (const [groupIndex, group] of strategy.interaction.questionGroups.entries()) {
      assertFactRefs(group.factIds, ['interaction', 'questionGroups', groupIndex, 'factIds'])
      const scopes = new Set(group.factIds.map((factId) => factsById.get(factId)?.scope))
      if (scopes.size > 1) {
        context.addIssue({
          code: 'custom',
          path: ['interaction', 'questionGroups', groupIndex, 'factIds'],
          message: '同一问题组内的 Fact 必须属于同一作用域',
        })
      }
      for (const factId of group.factIds) {
        if (groupedFactIds.has(factId)) {
          context.addIssue({
            code: 'custom',
            path: ['interaction', 'questionGroups', groupIndex, 'factIds'],
            message: `Fact 只能属于一个问题组：${factId}`,
          })
        }
        groupedFactIds.add(factId)
      }
    }

    if (strategy.interaction.minSuggestions > strategy.interaction.maxSuggestions) {
      context.addIssue({
        code: 'custom',
        path: ['interaction', 'minSuggestions'],
        message: '最少候选数不能大于最多候选数',
      })
    }
  })

export type ClarificationStrategyVersionBody = z.infer<
  typeof clarificationStrategyVersionBodySchema
>
export type FactDefinition = ClarificationStrategyVersionBody['factDefinitions'][number]

export const resolvedEntityReferenceSchema = z.strictObject({
  entityType: z.literal('content_word'),
  entityId: z.uuid(),
  displayValue: nonEmptyTextSchema.max(240),
  normalizedValue: nonEmptyTextSchema.max(240),
})

export type ResolvedEntityReference = z.infer<typeof resolvedEntityReferenceSchema>

/**
 * A confirmed word in a conversation Fact. Registered words carry their id; a lemma without one is
 * registered as a base word when the scheme is approved.
 */
export const wordReferenceSchema = z.strictObject({
  entityType: z.literal('content_word'),
  entityId: z.uuid().optional(),
  displayValue: nonEmptyTextSchema.max(120),
  normalizedValue: nonEmptyTextSchema.max(120),
})

export type WordReference = z.infer<typeof wordReferenceSchema>

/** An existing wordbook the operator named in the conversation, resolved by the server. */
export const wordbookReferenceSchema = z.strictObject({
  entityType: z.literal('wordbook'),
  entityId: z.uuid(),
  displayValue: nonEmptyTextSchema.max(120),
})

export type WordbookReference = z.infer<typeof wordbookReferenceSchema>

const promptTemplateAssetSchema = z.strictObject({
  taskPromptTemplate: nonEmptyTextSchema.max(40_000),
  repairPromptTemplate: nonEmptyTextSchema.max(40_000),
  variableAllowlist: z.array(identifierSchema).max(30),
  repairVariableAllowlist: z.array(identifierSchema).max(30),
  inputSchemaVersion: identifierSchema,
  outputSchemaVersion: identifierSchema,
})

export const agentPromptOperationAssetSchema = promptTemplateAssetSchema.extend({
  kind: z.enum(['interaction', 'execution']),
  stage: identifierSchema.optional(),
})

export const agentPromptPackOperationsSchema = z.record(
  agentPromptOperationKeySchema,
  agentPromptOperationAssetSchema,
)

export type AgentPromptPackOperations = z.infer<typeof agentPromptPackOperationsSchema>
