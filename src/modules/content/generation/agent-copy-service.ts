import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, max, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { adminUsers, agentCopyScopes, agentCopyVersions } from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  type AgentResolvedConfiguration,
  resolveAgentConfiguration,
} from './agent-configuration-resolver'
import { changedCopyPaths } from './agent-copy-diff'
import { CONTENT_DOMAIN_POLICY, PLATFORM_CORE_POLICY } from './agent-policy'
import {
  type AgentIdentityCopy,
  CONTENT_OPERATIONS_DEFINITION_VERSION,
  type CopyScopeKey,
  contentOperationsIntentDefinitions,
  generationRecipeDefinitions,
  promptOperationCopyScope,
  promptVariablePreviewSamples,
  recipeCopyScopeKey,
} from './content-operations-definition'
import {
  type ContentOperationsPromptOperationKey,
  contentOperationsPromptOperationLabels,
} from './content-operations-keys'
import { resolveCurrentAgentConfiguration } from './conversation-configuration'
import { assignCreationCard, renderCreationCard } from './creation-card'
import { renderDifficultyGuide } from './difficulty-guide'
import { operatorNoteBlock } from './execution-prompt-renderer'
import { stableGenerationHash } from './stable-hash'

const HISTORY_PAGE_SIZE = 20
const MAX_COPY_CONTENT_LENGTH = 200_000

export type AgentCopyVersionSummary = {
  id: string
  version: number
  createdAt: string
  createdBy: string
  changedPaths: string[]
}

/** Copy document in the same shape that is stored and resolved for a scope. */
export type AgentCopyDocument = Record<string, unknown>

export type AgentCopyPromptOperationDto = {
  key: string
  label: string
  kind: 'interaction' | 'execution'
  variables: string[]
  repairVariables: string[]
}

export type AgentCopyFactDto = {
  factId: string
  scope: 'scheme' | 'purpose'
  valueType: string
  source: 'none' | 'static_enum' | 'llm_suggest'
  askAfter: string[]
  consumers: string[]
  rangeLimits: { min: number; max: number; integer: boolean } | null
  candidateValues: string[] | null
}

/** Code-owned requirement group structure, in the order the assistant asks. */
export type AgentCopyRequirementGroupDto = {
  groupId: string
  label: string
  scope: 'scheme' | 'purpose'
  /** Member Facts in order; for one-of groups, every alternative's Facts. */
  factIds: string[]
  /** Present for one-of groups only. */
  alternatives: Array<{ alternativeId: string; factIds: string[] }> | null
  defaultAlternativeId: string | null
}

export type AgentCopyScopeDto = {
  scope: CopyScopeKey
  label: string
  currentVersion: AgentCopyVersionSummary | null
  content: Record<string, unknown>
  issues: Array<{ path: string; message: string }>
  effective: AgentCopyDocument
  defaults: AgentCopyDocument
  promptOperations: AgentCopyPromptOperationDto[]
  clarification: {
    facts: AgentCopyFactDto[]
    groups: AgentCopyRequirementGroupDto[]
  } | null
}

const previewCreationCard = renderCreationCard(
  assignCreationCard({
    wordId: 'preview-word',
    contentLine: 'preview',
    selectionWordIds: ['preview-word'],
    scenes: ['校园生活'],
    questionDistribution: {
      readingSingleChoice: 2,
      vocabularySingleChoice: 2,
      readingTrueFalse: 1,
      vocabularyTrueFalse: 1,
    },
  }),
)

/** Mirrors the execution renderer: code-owned text blocks stay text, everything else is JSON. */
function promptPreviewSamples(): Record<string, string> {
  const samples: Record<string, string> = {}
  for (const [key, value] of Object.entries(promptVariablePreviewSamples)) {
    samples[key] = key === 'operatorNote' ? operatorNoteBlock(value) : JSON.stringify(value ?? null)
  }
  samples.creationCard = previewCreationCard
  samples.difficultyGuide = renderDifficultyGuide('B2')
  return samples
}

export type AgentCopyWorkbenchDto = {
  canWrite: boolean
  scopes: AgentCopyScopeDto[]
  promptPreview: {
    policy: string
    /** Variable values already rendered the way the real prompt renders them. */
    samples: Record<string, string>
  }
  technical: {
    definitionVersion: string
    platformPolicyVersion: string
    domainPolicyVersion: string
    intents: Array<{ intentKey: string; toolKeys: string[] }>
  }
}

const scopeSchema = z.string().trim().min(1).max(160)

const saveInputSchema = z.strictObject({
  scope: scopeSchema,
  expectedCurrentVersionId: z.uuid().nullable(),
  content: z.record(z.string(), z.unknown()),
})

const restoreInputSchema = z.strictObject({
  scope: scopeSchema,
  versionId: z.uuid(),
  expectedCurrentVersionId: z.uuid().nullable(),
})

const historyInputSchema = z.strictObject({
  scope: scopeSchema,
  page: z.number().int().min(1).max(10_000).default(1),
})

function knownScopes(): CopyScopeKey[] {
  return [
    'agent',
    ...generationRecipeDefinitions.map((recipe) => recipeCopyScopeKey(recipe.recipeKey)),
  ]
}

function scopeLabel(scope: CopyScopeKey): string {
  if (scope === 'agent') return '助手身份'
  const recipe = generationRecipeDefinitions.find(
    (candidate) => recipeCopyScopeKey(candidate.recipeKey) === scope,
  )
  return recipe?.label ?? scope
}

function recipeKeyForScope(scope: CopyScopeKey): string | undefined {
  return scope === 'agent' ? undefined : scope.slice('recipe:'.length)
}

/** Every copy scope uses the same permission today; the recipe key is the future refinement point. */
export function assertAgentCopyPermission(
  actor: ContentActor,
  action: 'read' | 'write',
  _recipeKey?: string,
): void {
  if (!hasAdminPermission(actor.role, { agentCopy: [action] })) {
    throw new ContentServiceError(
      action === 'write' ? '当前角色无权修改助手配置' : '当前角色无权查看助手配置',
      'INSUFFICIENT_PERMISSION',
    )
  }
}

function parseScope(rawScope: string): CopyScopeKey {
  const scope = knownScopes().find((candidate) => candidate === rawScope)
  if (!scope) throw new ContentServiceError('配置范围不存在', 'VALIDATION_FAILED')
  return scope
}

function contentRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** Validates copy exactly as a new Conversation would resolve it; any issue blocks the save. */
function validateScopeCopy(scope: CopyScopeKey, content: Record<string, unknown>) {
  if (JSON.stringify(content).length > MAX_COPY_CONTENT_LENGTH) {
    throw new ContentServiceError('配置内容过长', 'VALIDATION_FAILED')
  }
  const { issues } = resolveAgentConfiguration({
    copies: { [scope]: { versionId: randomUUID(), version: 1, content } },
  })
  const scopeIssues = issues.filter((issue) => issue.scope === scope)
  if (scopeIssues.length) {
    throw new ContentServiceError(
      '部分字段需要修正后才能保存',
      'VALIDATION_FAILED',
      scopeIssues.reduce<Record<string, string[]>>((result, issue) => {
        const path = issue.path || scope
        result[path] = [...(result[path] ?? []), issue.message]
        return result
      }, {}),
    )
  }
}

async function versionSummaries(
  rows: Array<typeof agentCopyVersions.$inferSelect>,
): Promise<AgentCopyVersionSummary[]> {
  const creatorIds = [...new Set(rows.map((row) => row.createdByAdminUserId))]
  const baseIds = [
    ...new Set(rows.flatMap((row) => (row.baseVersionId ? [row.baseVersionId] : []))),
  ]
  const [creators, bases] = await Promise.all([
    creatorIds.length
      ? db
          .select({ id: adminUsers.id, name: adminUsers.name })
          .from(adminUsers)
          .where(inArray(adminUsers.id, creatorIds))
      : Promise.resolve([]),
    baseIds.length
      ? db
          .select({ id: agentCopyVersions.id, content: agentCopyVersions.content })
          .from(agentCopyVersions)
          .where(inArray(agentCopyVersions.id, baseIds))
      : Promise.resolve([]),
  ])
  const creatorName = new Map(creators.map((creator) => [creator.id, creator.name]))
  const baseContent = new Map(bases.map((base) => [base.id, contentRecord(base.content)]))
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    createdBy: creatorName.get(row.createdByAdminUserId) ?? '未知用户',
    changedPaths: changedCopyPaths(
      row.baseVersionId ? (baseContent.get(row.baseVersionId) ?? {}) : {},
      contentRecord(row.content),
    ),
  }))
}

function identityCopy(configuration: AgentResolvedConfiguration): AgentIdentityCopy {
  const { roleName, businessGoal, interactionGuidelines, systemPromptFragment } =
    configuration.profile
  return { roleName, businessGoal, interactionGuidelines, systemPromptFragment }
}

function scopeOperationKeys(
  configuration: AgentResolvedConfiguration,
  scope: CopyScopeKey,
): ContentOperationsPromptOperationKey[] {
  return (
    Object.keys(configuration.promptOperations) as ContentOperationsPromptOperationKey[]
  ).filter((key) => promptOperationCopyScope(key) === scope)
}

function recipeDefinitionForScope(scope: CopyScopeKey) {
  return generationRecipeDefinitions.find(
    (recipe) => recipeCopyScopeKey(recipe.recipeKey) === scope,
  )
}

function candidateCopy(stored: Record<string, unknown>, factId: string, value: string) {
  const facts = contentRecord(stored.facts)
  return contentRecord(contentRecord(contentRecord(facts[factId]).candidates)[value])
}

/** Clarification copy projected from the resolved strategy over the code-defined structure. */
function clarificationCopy(
  configuration: AgentResolvedConfiguration,
  scope: CopyScopeKey,
  stored: Record<string, unknown>,
) {
  const definition = recipeDefinitionForScope(scope)
  const recipe = configuration.recipes.find(
    (candidate) => candidate.recipeKey === definition?.recipeKey,
  )
  if (!definition || !recipe) return {}
  const effectiveFacts = new Map(recipe.strategy.factDefinitions.map((fact) => [fact.factId, fact]))
  const facts = Object.fromEntries(
    definition.defaultStrategy.factDefinitions.map((structure) => {
      const fact = effectiveFacts.get(structure.factId) ?? structure
      const entry: Record<string, unknown> = {
        displayName: fact.displayName,
        description: fact.description,
      }
      if (fact.candidatePolicy.source === 'llm_suggest') {
        entry.suggestPrompt = fact.candidatePolicy.suggestPrompt
      }
      if (fact.validation.type === 'number' || fact.validation.type === 'number_range') {
        entry.range = { min: fact.validation.min, max: fact.validation.max }
      }
      if (structure.candidatePolicy.source === 'static_enum') {
        const enabled =
          fact.candidatePolicy.source === 'static_enum' ? fact.candidatePolicy.candidates : []
        entry.candidates = Object.fromEntries(
          structure.candidatePolicy.candidates.map((candidate) => {
            const value = String(candidate.value)
            const active = enabled.find((item) => String(item.value) === value)
            const saved = candidateCopy(stored, structure.factId, value)
            return [
              value,
              {
                label:
                  active?.label ??
                  (typeof saved.label === 'string' ? saved.label : candidate.label),
                description:
                  active?.description ??
                  (typeof saved.description === 'string'
                    ? saved.description
                    : candidate.description),
                enabled: Boolean(active),
              },
            ]
          }),
        )
      }
      return [structure.factId, entry]
    }),
  )
  return { facts }
}

function clarificationStructure(scope: CopyScopeKey): AgentCopyScopeDto['clarification'] {
  const definition = recipeDefinitionForScope(scope)
  if (!definition) return null
  return {
    facts: definition.defaultStrategy.factDefinitions.map((fact) => ({
      factId: fact.factId,
      scope: fact.scope,
      valueType: fact.valueType,
      source: fact.candidatePolicy.source,
      askAfter: [...fact.askAfter],
      consumers: [...fact.consumers],
      rangeLimits:
        fact.validation.type === 'number' || fact.validation.type === 'number_range'
          ? { min: fact.validation.min, max: fact.validation.max, integer: fact.validation.integer }
          : null,
      candidateValues:
        fact.candidatePolicy.source === 'static_enum'
          ? fact.candidatePolicy.candidates.map((candidate) => String(candidate.value))
          : null,
    })),
    groups: definition.defaultStrategy.requirementGroups.map((group) => ({
      groupId: group.groupId,
      label: definition.requirementGroupLabels[group.groupId] ?? group.groupId,
      scope: group.scope,
      factIds:
        group.operator === 'all_of'
          ? [...group.factIds]
          : group.alternatives.flatMap((alternative) => alternative.factIds),
      alternatives:
        group.operator === 'one_of'
          ? group.alternatives.map((alternative) => ({
              alternativeId: alternative.alternativeId,
              factIds: [...alternative.factIds],
            }))
          : null,
      defaultAlternativeId:
        group.operator === 'one_of' ? (group.defaultAlternativeId ?? null) : null,
    })),
  }
}

/** Projects a resolved configuration onto the editable copy document of one scope. */
function copyDocumentForScope(
  configuration: AgentResolvedConfiguration,
  scope: CopyScopeKey,
  stored: Record<string, unknown> = {},
): AgentCopyDocument {
  const prompts = Object.fromEntries(
    scopeOperationKeys(configuration, scope).map((key) => {
      const operation = configuration.promptOperations[key]
      return [
        key,
        {
          taskPromptTemplate: operation?.taskPromptTemplate ?? '',
          repairPromptTemplate: operation?.repairPromptTemplate ?? '',
        },
      ]
    }),
  )
  return scope === 'agent'
    ? { identity: identityCopy(configuration), prompts }
    : {
        ...clarificationCopy(configuration, scope, stored),
        prompts,
      }
}

function promptOperationsForScope(
  configuration: AgentResolvedConfiguration,
  scope: CopyScopeKey,
): AgentCopyPromptOperationDto[] {
  return scopeOperationKeys(configuration, scope).flatMap((key) => {
    const operation = configuration.promptOperations[key]
    return operation
      ? [
          {
            key,
            label: contentOperationsPromptOperationLabels[key],
            kind: operation.kind,
            variables: [...operation.variableAllowlist],
            repairVariables: [...operation.repairVariableAllowlist],
          },
        ]
      : []
  })
}

export async function getAgentCopyWorkbench(actor: ContentActor): Promise<AgentCopyWorkbenchDto> {
  assertAgentCopyPermission(actor, 'read')
  const [resolution, pointers] = await Promise.all([
    resolveCurrentAgentConfiguration(),
    db.select().from(agentCopyScopes),
  ])
  const currentIds = pointers.map((pointer) => pointer.currentVersionId)
  const currentRows = currentIds.length
    ? await db.select().from(agentCopyVersions).where(inArray(agentCopyVersions.id, currentIds))
    : []
  const summaries = new Map(
    (await versionSummaries(currentRows)).map((summary) => [summary.id, summary]),
  )
  const rowByScope = new Map(currentRows.map((row) => [row.scope, row]))
  const { configuration, issues } = resolution
  const defaults = resolveAgentConfiguration().configuration
  return {
    canWrite: hasAdminPermission(actor.role, { agentCopy: ['write'] }),
    scopes: knownScopes().map((scope) => {
      const row = rowByScope.get(scope)
      return {
        scope,
        label: scopeLabel(scope),
        currentVersion: row ? (summaries.get(row.id) ?? null) : null,
        content: row ? contentRecord(row.content) : {},
        issues: issues
          .filter((issue) => issue.scope === scope)
          .map(({ path, message }) => ({ path, message })),
        effective: copyDocumentForScope(
          configuration,
          scope,
          row ? contentRecord(row.content) : {},
        ),
        defaults: copyDocumentForScope(defaults, scope),
        promptOperations: promptOperationsForScope(configuration, scope),
        clarification: clarificationStructure(scope),
      }
    }),
    promptPreview: {
      policy: [
        `平台安全策略（${configuration.policy.platformPolicy.version}）`,
        PLATFORM_CORE_POLICY,
        `内容领域策略（${configuration.policy.domainPolicy.version}）`,
        CONTENT_DOMAIN_POLICY,
      ].join('\n'),
      samples: promptPreviewSamples(),
    },
    technical: {
      definitionVersion: CONTENT_OPERATIONS_DEFINITION_VERSION,
      platformPolicyVersion: configuration.policy.platformPolicy.version,
      domainPolicyVersion: configuration.policy.domainPolicy.version,
      intents: contentOperationsIntentDefinitions.map((intent) => ({
        intentKey: intent.intentKey,
        toolKeys: [...intent.toolKeys],
      })),
    },
  }
}

async function appendCopyVersion(
  input: {
    scope: CopyScopeKey
    expectedCurrentVersionId: string | null
    content: Record<string, unknown>
    restoredFromVersionId?: string
  },
  actor: ContentActor,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent-copy:${input.scope}`}, 0))`,
    )
    const [pointer] = await tx
      .select()
      .from(agentCopyScopes)
      .where(eq(agentCopyScopes.scope, input.scope))
      .limit(1)
    if ((pointer?.currentVersionId ?? null) !== input.expectedCurrentVersionId) {
      throw new ContentServiceError('该配置刚被其他人更新，请刷新后再保存', 'CONFLICT')
    }
    const [previous] = pointer
      ? await tx
          .select()
          .from(agentCopyVersions)
          .where(eq(agentCopyVersions.id, pointer.currentVersionId))
          .limit(1)
      : []
    const previousContent = contentRecord(previous?.content)
    const changedPaths = changedCopyPaths(previousContent, input.content)
    if (!changedPaths.length) {
      throw new ContentServiceError('没有需要保存的修改', 'VALIDATION_FAILED')
    }
    const [latest] = await tx
      .select({ value: max(agentCopyVersions.version) })
      .from(agentCopyVersions)
      .where(eq(agentCopyVersions.scope, input.scope))
    const contentHash = stableGenerationHash(input.content)
    const [created] = await tx
      .insert(agentCopyVersions)
      .values({
        scope: input.scope,
        version: (latest?.value ?? 0) + 1,
        content: input.content,
        contentHash,
        baseVersionId: previous?.id ?? null,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!created) throw new ContentServiceError('保存配置失败', 'INVALID_STATE')
    await tx
      .insert(agentCopyScopes)
      .values({
        scope: input.scope,
        currentVersionId: created.id,
        updatedByAdminUserId: actor.adminUserId,
      })
      .onConflictDoUpdate({
        target: agentCopyScopes.scope,
        set: {
          currentVersionId: created.id,
          updatedByAdminUserId: actor.adminUserId,
          updatedAt: new Date(),
        },
      })
    await appendAuditLog(
      actor,
      {
        action: input.restoredFromVersionId ? 'agent_copy.restored' : 'agent_copy.saved',
        targetType: 'agent_copy_scope',
        targetId: input.scope,
        metadata: {
          scope: input.scope,
          fromVersionId: previous?.id ?? null,
          fromContentHash: previous?.contentHash ?? null,
          toVersionId: created.id,
          toVersion: created.version,
          toContentHash: contentHash,
          changedPaths,
          ...(input.restoredFromVersionId
            ? { restoredFromVersionId: input.restoredFromVersionId }
            : {}),
        },
      },
      tx,
    )
    return { id: created.id, version: created.version }
  })
}

export async function saveAgentCopyVersion(rawInput: unknown, actor: ContentActor) {
  const parsed = saveInputSchema.safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('配置保存参数不正确', 'VALIDATION_FAILED')
  const scope = parseScope(parsed.data.scope)
  assertAgentCopyPermission(actor, 'write', recipeKeyForScope(scope))
  validateScopeCopy(scope, parsed.data.content)
  return appendCopyVersion(
    {
      scope,
      expectedCurrentVersionId: parsed.data.expectedCurrentVersionId,
      content: parsed.data.content,
    },
    actor,
  )
}

export async function restoreAgentCopyVersion(rawInput: unknown, actor: ContentActor) {
  const parsed = restoreInputSchema.safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('配置恢复参数不正确', 'VALIDATION_FAILED')
  const scope = parseScope(parsed.data.scope)
  assertAgentCopyPermission(actor, 'write', recipeKeyForScope(scope))
  const [source] = await db
    .select()
    .from(agentCopyVersions)
    .where(and(eq(agentCopyVersions.id, parsed.data.versionId), eq(agentCopyVersions.scope, scope)))
    .limit(1)
  if (!source) throw new ContentServiceError('要恢复的版本不存在', 'NOT_FOUND')
  const content = contentRecord(source.content)
  validateScopeCopy(scope, content)
  return appendCopyVersion(
    {
      scope,
      expectedCurrentVersionId: parsed.data.expectedCurrentVersionId,
      content,
      restoredFromVersionId: source.id,
    },
    actor,
  )
}

export async function listAgentCopyHistory(rawInput: unknown, actor: ContentActor) {
  const parsed = historyInputSchema.safeParse(rawInput)
  if (!parsed.success) throw new ContentServiceError('版本历史参数不正确', 'VALIDATION_FAILED')
  const scope = parseScope(parsed.data.scope)
  assertAgentCopyPermission(actor, 'read', recipeKeyForScope(scope))
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(agentCopyVersions)
      .where(eq(agentCopyVersions.scope, scope))
      .orderBy(desc(agentCopyVersions.version))
      .limit(HISTORY_PAGE_SIZE)
      .offset((parsed.data.page - 1) * HISTORY_PAGE_SIZE),
    db
      .select({ value: sql<number>`count(*)::int` })
      .from(agentCopyVersions)
      .where(eq(agentCopyVersions.scope, scope)),
  ])
  const summaries = await versionSummaries(rows)
  return {
    scope,
    page: parsed.data.page,
    pageSize: HISTORY_PAGE_SIZE,
    total: total?.value ?? 0,
    items: summaries.map((summary, index) => ({
      ...summary,
      content: contentRecord(rows[index]?.content),
    })),
  }
}
