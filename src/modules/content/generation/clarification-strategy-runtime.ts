import { z } from 'zod'
import { wordbookDescriptionSchema } from '@/modules/content/wordbook-description'
import {
  type ClarificationStrategyVersionBody,
  clarificationStrategyVersionBodySchema,
  type FactDefinition,
  wordbookReferenceSchema,
  wordReferenceSchema,
} from './agent-configuration-contracts'
import { alternativeConflictText, alternativeFollowUpText } from './alternative-wording'
import { purposeScopeKey } from './learning-purpose'

export type ConfirmedFactValues = Readonly<Record<string, unknown>>

/** Key under which confirmed facts carry purpose-level Facts, grouped by purpose scope key. */
export const PURPOSE_FACTS_KEY = 'purposes'

export { purposeScopeKey }

export type PurposeScope = { scopeKey: string; name: string }

/** Nests confirmed Fact rows: scheme-level at the top, purpose-level under `purposes[scopeKey]`. */
export function nestConfirmedFacts(
  rows: ReadonlyArray<{ factId: string; scopeKey: string; value: unknown }>,
): Record<string, unknown> {
  const facts: Record<string, unknown> = {}
  const purposes: Record<string, Record<string, unknown>> = {}
  for (const row of rows) {
    if (!row.scopeKey) {
      facts[row.factId] = row.value
      continue
    }
    purposes[row.scopeKey] = { ...purposes[row.scopeKey], [row.factId]: row.value }
  }
  if (Object.keys(purposes).length > 0) facts[PURPOSE_FACTS_KEY] = purposes
  return facts
}

/** Facts of one scope: scheme-level Facts for '', otherwise that purpose's Facts. */
export function scopedFacts(facts: ConfirmedFactValues, scopeKey: string): Record<string, unknown> {
  if (!scopeKey) {
    return Object.fromEntries(Object.entries(facts).filter(([key]) => key !== PURPOSE_FACTS_KEY))
  }
  const purposes = facts[PURPOSE_FACTS_KEY]
  const scoped =
    purposes && typeof purposes === 'object'
      ? (purposes as Record<string, unknown>)[scopeKey]
      : undefined
  return scoped && typeof scoped === 'object' ? { ...(scoped as Record<string, unknown>) } : {}
}

/** Replaces one purpose's Facts, leaving every other scope untouched. */
export function withScopedFacts(
  facts: ConfirmedFactValues,
  scopeKey: string,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const purposes = facts[PURPOSE_FACTS_KEY]
  return {
    ...facts,
    [PURPOSE_FACTS_KEY]: {
      ...(purposes && typeof purposes === 'object' ? purposes : {}),
      [scopeKey]: values,
    },
  }
}

export type ScopedFactRef = { factId: string; scopeKey: string; purposeName?: string }

export type ClarificationNextStep =
  | { kind: 'facts'; scopeKey: string; purposeName?: string; factIds: string[] }
  | { kind: 'alternative'; groupId: string; scopeKey: string; purposeName?: string }

export type ClarificationStrategyIssue = {
  code:
    | 'UNKNOWN_FACT'
    | 'INVALID_FACT_VALUE'
    | 'ALTERNATIVE_CONFLICT'
    | 'UNRESOLVED_ALTERNATIVE'
    | 'DUPLICATE_PURPOSE'
    | 'STALE_PURPOSE_SCOPE'
  factId?: string
  groupId?: string
  scopeKey?: string
  message: string
}

export type ClarificationStrategyEvaluation = {
  complete: boolean
  /** Scheme-level Facts plus `purposes` keyed by scope key, each validated and normalized. */
  normalizedFacts: Record<string, unknown>
  purposes: PurposeScope[]
  missingFacts: ScopedFactRef[]
  /** Distinct Fact ids still missing in any scope, in asking order. */
  missingFactIds: string[]
  nextStep?: ClarificationNextStep
  nextFactId?: string
  unresolvedAlternatives: Array<{ groupId: string; scopeKey: string; purposeName?: string }>
  unresolvedAlternativeGroupIds: string[]
  /** Selected one_of alternatives keyed by group id, suffixed with `@scopeKey` for purposes. */
  selectedAlternatives: Record<string, string>
  issues: ClarificationStrategyIssue[]
}

function normalizeDistinctStrings(values: readonly string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const normalized = value.normalize('NFKC').trim()
    const key = normalized.toLocaleLowerCase('zh-CN')
    if (!normalized || seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

function valueSchemaFor(definition: FactDefinition, facts: ConfirmedFactValues): z.ZodType {
  const validation = definition.validation
  switch (validation.type) {
    case 'text':
      if (definition.consumers.includes('wordbook.description')) return wordbookDescriptionSchema
      return z.string().trim().min(validation.minLength).max(validation.maxLength)
    case 'number': {
      const base = z.number().min(validation.min).max(validation.max)
      return validation.integer ? base.int() : base
    }
    case 'boolean':
      return z.boolean()
    case 'enum':
      return z.string().refine((value) => validation.values.includes(value), {
        message: '值不在允许枚举中',
      })
    case 'multi_enum':
      return z
        .array(z.string())
        .min(validation.minItems)
        .max(validation.maxItems)
        .transform(normalizeDistinctStrings)
        .refine((values) => values.every((value) => validation.values.includes(value)), {
          message: '包含未注册的枚举值',
        })
    case 'number_range': {
      const numberSchema = validation.integer ? z.number().int() : z.number()
      return z
        .strictObject({ min: numberSchema, max: numberSchema })
        .refine((value) => value.min >= validation.min && value.max <= validation.max, {
          message: `范围必须位于 ${validation.min}–${validation.max} 之间`,
        })
        .refine((value) => value.min <= value.max, { message: '最小值不能大于最大值' })
    }
    case 'string_list':
      return z
        .array(z.string().trim().min(1).max(validation.maxItemLength))
        .min(validation.minItems)
        .max(validation.maxItems)
        .transform(normalizeDistinctStrings)
        .refine((values) => values.length >= validation.minItems, {
          message: '去重后的值数量不足',
        })
    case 'entity_ref_list':
      return z
        .array(wordReferenceSchema)
        .min(validation.minItems)
        .max(validation.maxItems)
        .refine((values) => values.every((value) => value.entityType === validation.entityType), {
          message: '实体类型不匹配',
        })
        .transform((values) => {
          const seen = new Set<string>()
          return values.filter((value) => {
            if (seen.has(value.normalizedValue)) return false
            seen.add(value.normalizedValue)
            return true
          })
        })
        .refine((values) => values.length >= validation.minItems, {
          message: '去重后的实体数量不足',
        })
    case 'entity_ref':
      return wordbookReferenceSchema
        .extend({ entityType: z.enum(['wordbook', 'content_theme']) })
        .refine((value) => value.entityType === validation.entityType, {
          message: '实体类型不匹配',
        })
    case 'allocation': {
      const allowedKeys = new Set(validation.keys)
      const total = facts[validation.totalFrom.factId]
      return z
        .record(z.string(), z.number().int().min(validation.minEach).max(validation.maxEach))
        .refine((value) => Object.keys(value).every((key) => allowedKeys.has(key)), {
          message: '包含未注册的分配项',
        })
        .refine((value) => validation.keys.every((key) => key in value), {
          message: '缺少必要分配项',
        })
        .refine(
          (value) =>
            typeof total === 'number' &&
            Object.values(value).reduce((sum, count) => sum + count, 0) === total,
          {
            message:
              typeof total === 'number'
                ? `分配总数必须等于 ${validation.totalFrom.factId}（${total}）`
                : `必须先确认 ${validation.totalFrom.factId}`,
          },
        )
    }
  }
}

export function validateConfirmedFactValue(
  definition: FactDefinition,
  value: unknown,
  allFacts: ConfirmedFactValues,
): { success: true; value: unknown } | { success: false; messages: string[] } {
  const parsed = valueSchemaFor(definition, allFacts).safeParse(value)
  if (!parsed.success) {
    return {
      success: false,
      messages: parsed.error.issues.map((issue) => issue.message),
    }
  }
  return { success: true, value: parsed.data }
}

export function parseConfiguredFactAnswer(definition: FactDefinition, rawValue: string): unknown {
  const value = rawValue.normalize('NFKC').trim()
  switch (definition.valueType) {
    case 'text':
    case 'enum':
    case 'entity_ref':
      return value
    case 'number':
      return Number(value)
    case 'boolean':
      if (['true', 'yes', '是', '启用'].includes(value.toLocaleLowerCase('zh-CN'))) return true
      if (['false', 'no', '否', '不启用'].includes(value.toLocaleLowerCase('zh-CN'))) return false
      return value
    case 'multi_enum':
    case 'string_list':
      // One entry per line keeps inner punctuation; a single line keeps the separator split.
      return value
        .split(value.includes('\n') ? /\r?\n/u : /[,，、]/u)
        .map((item) => item.trim())
        .filter(Boolean)
    case 'number_range': {
      const values = value.match(/-?\d+(?:\.\d+)?/gu)?.map(Number) ?? []
      return values.length === 2 ? { min: values[0], max: values[1] } : value
    }
    case 'allocation': {
      if (definition.validation.type !== 'allocation') return value
      if (value.startsWith('{')) {
        try {
          return JSON.parse(value)
        } catch {
          return value
        }
      }
      const values = value.match(/\d+/gu)?.map(Number) ?? []
      return values.length === definition.validation.keys.length
        ? Object.fromEntries(definition.validation.keys.map((key, index) => [key, values[index]]))
        : value
    }
    case 'entity_ref_list':
      return value
        .split(/[,，、\s]+/u)
        .map((item) => item.trim())
        .filter(Boolean)
  }
}

function orderedFactIds(
  strategy: ClarificationStrategyVersionBody,
  factIds: Set<string>,
): string[] {
  const definitions = strategy.factDefinitions
    .filter((definition) => factIds.has(definition.factId))
    .sort(
      (left, right) => left.sortOrder - right.sortOrder || left.factId.localeCompare(right.factId),
    )
  const result: string[] = []
  const remaining = new Map(definitions.map((definition) => [definition.factId, definition]))
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((definition) =>
      definition.askAfter.every((factId) => !remaining.has(factId)),
    )
    const selected = ready[0] ?? [...remaining.values()][0]
    if (!selected) break
    result.push(selected.factId)
    remaining.delete(selected.factId)
  }
  return result
}

function readPurposeFacts(
  confirmedFacts: ConfirmedFactValues,
): Record<string, Record<string, unknown>> {
  const value = confirmedFacts[PURPOSE_FACTS_KEY]
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([scopeKey, facts]) =>
      facts && typeof facts === 'object' && !Array.isArray(facts)
        ? [[scopeKey, facts as Record<string, unknown>]]
        : [],
    ),
  )
}

/** Display name of a Fact in this strategy, falling back to its ID. */
export function factDisplayName(strategy: ClarificationStrategyVersionBody) {
  const names = new Map(strategy.factDefinitions.map((fact) => [fact.factId, fact.displayName]))
  return (factId: string) => names.get(factId) ?? factId
}

type ScopeEvaluation = {
  missing: string[]
  unresolved: string[]
  selected: Record<string, string>
}

function evaluateRequirementGroups(
  strategy: ClarificationStrategyVersionBody,
  scope: 'scheme' | 'purpose',
  isPresent: (factId: string) => boolean,
  issues: ClarificationStrategyIssue[],
  scopeKey: string,
): ScopeEvaluation {
  const missing = new Set<string>()
  const unresolved: string[] = []
  const selected: Record<string, string> = {}
  const factName = factDisplayName(strategy)
  for (const group of strategy.requirementGroups) {
    if (group.scope !== scope) continue
    if (group.operator === 'all_of') {
      for (const factId of group.factIds) if (!isPresent(factId)) missing.add(factId)
      continue
    }
    const complete = group.alternatives.filter((alternative) =>
      alternative.factIds.every(isPresent),
    )
    const signalled = group.alternatives.filter((alternative) =>
      alternative.factIds.some(isPresent),
    )
    if (complete.length > 1 || signalled.length > 1) {
      issues.push({
        code: 'ALTERNATIVE_CONFLICT',
        groupId: group.groupId,
        ...(scopeKey ? { scopeKey } : {}),
        message: alternativeConflictText(group, factName),
      })
      continue
    }
    const chosen =
      complete[0] ??
      signalled[0] ??
      group.alternatives.find(
        (alternative) => alternative.alternativeId === group.defaultAlternativeId,
      )
    if (!chosen) {
      unresolved.push(group.groupId)
      issues.push({
        code: 'UNRESOLVED_ALTERNATIVE',
        groupId: group.groupId,
        ...(scopeKey ? { scopeKey } : {}),
        message: alternativeFollowUpText(group, factName),
      })
      continue
    }
    selected[group.groupId] = chosen.alternativeId
    for (const factId of chosen.factIds) if (!isPresent(factId)) missing.add(factId)
  }
  return { missing: orderedFactIds(strategy, missing), unresolved, selected }
}

/** Missing Facts of one scope asked together: a question group's ready members, else one Fact. */
function questionBundle(
  strategy: ClarificationStrategyVersionBody,
  missing: readonly string[],
): string[] {
  const [first] = missing
  if (!first) return []
  const group = strategy.interaction.questionGroups.find((candidate) =>
    candidate.factIds.includes(first),
  )
  if (!group) return [first]
  const definitions = new Map(strategy.factDefinitions.map((fact) => [fact.factId, fact]))
  const bundle: string[] = []
  for (const factId of missing) {
    if (!group.factIds.includes(factId)) continue
    const askAfter = definitions.get(factId)?.askAfter ?? []
    if (
      askAfter.every((dependency) => !missing.includes(dependency) || bundle.includes(dependency))
    ) {
      bundle.push(factId)
    }
  }
  return bundle
}

export function evaluateClarificationStrategy(
  rawStrategy: unknown,
  confirmedFacts: ConfirmedFactValues,
): ClarificationStrategyEvaluation {
  const strategy = clarificationStrategyVersionBodySchema.parse(rawStrategy)
  const definitionsById = new Map(
    strategy.factDefinitions.map((definition) => [definition.factId, definition]),
  )
  const issues: ClarificationStrategyIssue[] = []
  const normalizeScope = (
    facts: Readonly<Record<string, unknown>>,
    scope: 'scheme' | 'purpose',
    context: Readonly<Record<string, unknown>>,
    scopeKey: string,
  ) => {
    const normalized: Record<string, unknown> = {}
    for (const [factId, rawValue] of Object.entries(facts)) {
      if (scope === 'scheme' && factId === PURPOSE_FACTS_KEY) continue
      const definition = definitionsById.get(factId)
      if (!definition || definition.scope !== scope) {
        issues.push({
          code: 'UNKNOWN_FACT',
          factId,
          ...(scopeKey ? { scopeKey } : {}),
          message: `Strategy 未注册${scope === 'purpose' ? '用途级' : '方案级'} Fact：${factId}`,
        })
        continue
      }
      const checked = validateConfirmedFactValue(definition, rawValue, { ...context, ...facts })
      if (!checked.success) {
        issues.push({
          code: 'INVALID_FACT_VALUE',
          factId,
          ...(scopeKey ? { scopeKey } : {}),
          message: checked.messages.join('；'),
        })
        continue
      }
      normalized[factId] = checked.value
    }
    return normalized
  }

  const schemeFacts = normalizeScope(confirmedFacts, 'scheme', {}, '')
  const purposes: PurposeScope[] = []
  const listFactId = strategy.purposeListFactId
  const listedNames = listFactId ? schemeFacts[listFactId] : undefined
  if (Array.isArray(listedNames)) {
    for (const name of listedNames) {
      if (typeof name !== 'string') continue
      const scopeKey = purposeScopeKey(name)
      if (purposes.some((purpose) => purpose.scopeKey === scopeKey)) {
        issues.push({ code: 'DUPLICATE_PURPOSE', scopeKey, message: `学习用途重复：${name}` })
        continue
      }
      purposes.push({ scopeKey, name })
    }
  }
  const rawPurposeFacts = readPurposeFacts(confirmedFacts)
  const purposeFacts: Record<string, Record<string, unknown>> = {}
  for (const scopeKey of Object.keys(rawPurposeFacts)) {
    if (!purposes.some((purpose) => purpose.scopeKey === scopeKey)) {
      issues.push({
        code: 'STALE_PURPOSE_SCOPE',
        scopeKey,
        message: `用途“${scopeKey}”已不在用途清单中`,
      })
    }
  }
  for (const purpose of purposes) {
    purposeFacts[purpose.scopeKey] = normalizeScope(
      rawPurposeFacts[purpose.scopeKey] ?? {},
      'purpose',
      schemeFacts,
      purpose.scopeKey,
    )
  }

  const scheme = evaluateRequirementGroups(
    strategy,
    'scheme',
    (factId) => Object.hasOwn(schemeFacts, factId),
    issues,
    '',
  )
  const steps: ClarificationNextStep[] = []
  const missingFacts: ScopedFactRef[] = []
  const unresolvedAlternatives: ClarificationStrategyEvaluation['unresolvedAlternatives'] = []
  const selectedAlternatives: Record<string, string> = { ...scheme.selected }
  const addFacts = (scopeKey: string, missing: string[], purposeName?: string) => {
    for (const factId of missing) {
      missingFacts.push({ factId, scopeKey, ...(purposeName ? { purposeName } : {}) })
    }
    const bundle = questionBundle(strategy, missing)
    if (bundle.length) {
      steps.push({
        kind: 'facts',
        scopeKey,
        ...(purposeName ? { purposeName } : {}),
        factIds: bundle,
      })
    }
  }

  // The purpose list comes first, then each purpose in order, then the remaining scheme Facts.
  const leading = scheme.missing.filter((factId) => factId === listFactId)
  addFacts('', leading)
  if (purposes.length > 0) {
    for (const purpose of purposes) {
      const facts = purposeFacts[purpose.scopeKey] ?? {}
      const evaluated = evaluateRequirementGroups(
        strategy,
        'purpose',
        (factId) => Object.hasOwn(facts, factId),
        issues,
        purpose.scopeKey,
      )
      addFacts(purpose.scopeKey, evaluated.missing, purpose.name)
      for (const groupId of evaluated.unresolved) {
        unresolvedAlternatives.push({
          groupId,
          scopeKey: purpose.scopeKey,
          purposeName: purpose.name,
        })
        steps.push({
          kind: 'alternative',
          groupId,
          scopeKey: purpose.scopeKey,
          purposeName: purpose.name,
        })
      }
      for (const [groupId, alternativeId] of Object.entries(evaluated.selected)) {
        selectedAlternatives[`${groupId}@${purpose.scopeKey}`] = alternativeId
      }
    }
  }
  for (const groupId of scheme.unresolved) {
    unresolvedAlternatives.push({ groupId, scopeKey: '' })
    steps.push({ kind: 'alternative', groupId, scopeKey: '' })
  }
  addFacts(
    '',
    scheme.missing.filter((factId) => factId !== listFactId),
  )

  const normalizedFacts: Record<string, unknown> = { ...schemeFacts }
  if (purposes.length > 0) normalizedFacts[PURPOSE_FACTS_KEY] = purposeFacts
  const blockingIssues = issues.filter(
    (issue) => issue.code !== 'UNRESOLVED_ALTERNATIVE' && issue.code !== 'STALE_PURPOSE_SCOPE',
  )
  const needsPurposes = strategy.factDefinitions.some((fact) => fact.scope === 'purpose')
  const complete =
    blockingIssues.length === 0 &&
    unresolvedAlternatives.length === 0 &&
    missingFacts.length === 0 &&
    (!needsPurposes || purposes.length > 0)
  const [nextStep] = steps
  const nextFactId = nextStep?.kind === 'facts' ? nextStep.factIds[0] : undefined

  return {
    complete,
    normalizedFacts,
    purposes,
    missingFacts,
    missingFactIds: [...new Set(missingFacts.map((fact) => fact.factId))],
    ...(nextStep ? { nextStep } : {}),
    ...(nextFactId ? { nextFactId } : {}),
    unresolvedAlternatives,
    unresolvedAlternativeGroupIds: [...new Set(unresolvedAlternatives.map((item) => item.groupId))],
    selectedAlternatives,
    issues,
  }
}

/**
 * The questions asked right after the purpose list is confirmed, while that list is still the
 * pending step. The model answers the purpose list in the same Turn it must suggest for the next
 * step, so it is told which step that is instead of guessing from declaration order.
 */
export function stepAfterPurposeList(
  rawStrategy: unknown,
  confirmedFacts: ConfirmedFactValues,
): string[] | null {
  const strategy = clarificationStrategyVersionBodySchema.parse(rawStrategy)
  const listFactId = strategy.purposeListFactId
  if (!listFactId) return null
  const current = evaluateClarificationStrategy(strategy, confirmedFacts).nextStep
  if (current?.kind !== 'facts' || !current.factIds.includes(listFactId)) return null
  const next = evaluateClarificationStrategy(strategy, {
    ...confirmedFacts,
    [listFactId]: ['用途'],
  }).nextStep
  return next?.kind === 'facts' && next.scopeKey ? next.factIds : null
}
