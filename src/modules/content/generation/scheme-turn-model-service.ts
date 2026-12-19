import { and, desc, eq, lte } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  generationModelVersions,
  generationPriceCatalogVersions,
  generationProviderVersions,
} from '@/db/schema'
import { resolveTurnConfiguration } from '@/modules/agent/conversation-objective-service'
import type { DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { agentConfigurationPromptVersionId } from '@/modules/content/generation/agent-configuration-resolver'
import { currentAgentPolicyRefs } from '@/modules/content/generation/agent-policy'
import type { GovernanceEnvironment } from '@/modules/content/generation/governance-contracts'
import { decryptProviderApiKey } from '@/modules/content/generation/provider-secret'
import {
  type ExplicitSchemeTurnModelSelection,
  explicitSchemeTurnModelSelectionSchema,
} from '@/modules/content/generation/scheme-turn-model-contracts'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'

const TURN_TIMEOUT_MS = 120_000
const TURN_MAX_REQUESTS = 5
const TURN_MAX_OUTPUT_TOKENS = 8_192
const TURN_TEMPERATURE_BASIS_POINTS = 2_000
export type SelectableSchemeTurnModel = {
  modelVersionId: string
  providerVersionId: string
  providerDisplayName: string
  modelDisplayName: string
  providerCode: string
  supplierModelId: string
  protocol: 'openai-compatible' | 'openai-responses' | 'anthropic' | 'mock'
  modelVersion: number
}

/** Interaction prompt frozen on the Conversation, used for Provider Call provenance. */
export type FrozenSchemeTurnPrompt = {
  versionId: string
  configurationHash: string
  systemPolicyVersion: string
  outputSchemaVersion: 'agent-turn-output.v1'
  taskPromptTemplate: string
  repairPromptTemplate: string
  variableAllowlist: string[]
  repairVariableAllowlist: string[]
}

export type FrozenSchemeTurnModel = {
  provider: typeof generationProviderVersions.$inferSelect
  model: typeof generationModelVersions.$inferSelect
  prompt: FrozenSchemeTurnPrompt
  price: typeof generationPriceCatalogVersions.$inferSelect | null
  selection: ExplicitSchemeTurnModelSelection
}

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看方案辅助模型', 'INSUFFICIENT_PERMISSION')
  }
}

function supportsSchemeChat(
  provider: typeof generationProviderVersions.$inferSelect,
  model: typeof generationModelVersions.$inferSelect,
  environment: GovernanceEnvironment,
): provider is typeof generationProviderVersions.$inferSelect & {
  protocol: SelectableSchemeTurnModel['protocol']
} {
  return (
    provider.protocol !== 'cli-bridge' &&
    provider.status === 'active' &&
    !provider.archivedAt &&
    provider.validationStatus === 'passed' &&
    provider.allowedEnvironments.includes(environment) &&
    provider.capabilities.structuredOutput &&
    provider.capabilities.toolCalling &&
    provider.capabilities.operations.includes('scheme_chat') &&
    model.status === 'active' &&
    model.validationStatus === 'passed' &&
    !model.disabledReason &&
    model.allowedEnvironments.includes(environment) &&
    model.allowedOperations.includes('scheme_chat') &&
    model.capabilities.structuredOutput &&
    model.capabilities.toolCalling &&
    (provider.protocol !== 'mock' || environment !== 'production')
  )
}

async function readySchemeModelRows(environment: GovernanceEnvironment, handle: DbHandle = db) {
  const rows = await handle
    .select({ provider: generationProviderVersions, model: generationModelVersions })
    .from(generationModelVersions)
    .innerJoin(
      generationProviderVersions,
      eq(generationProviderVersions.id, generationModelVersions.providerVersionId),
    )
    .where(
      and(
        eq(generationProviderVersions.status, 'active'),
        eq(generationModelVersions.status, 'active'),
      ),
    )
  return rows.flatMap((row) => {
    if (!supportsSchemeChat(row.provider, row.model, environment)) return []
    if (row.provider.protocol !== 'mock') {
      try {
        decryptProviderApiKey(row.provider.encryptedApiKey)
      } catch {
        return []
      }
    }
    return [{ ...row, provider: row.provider }]
  })
}

export async function listSelectableSchemeTurnModels(
  environment: GovernanceEnvironment,
  actor: ContentActor,
  handle: DbHandle = db,
): Promise<SelectableSchemeTurnModel[]> {
  assertRead(actor)
  return (await readySchemeModelRows(environment, handle)).map(({ provider, model }) => ({
    modelVersionId: model.id,
    providerVersionId: provider.id,
    providerDisplayName: provider.displayName,
    modelDisplayName: model.displayName,
    providerCode: provider.code,
    supplierModelId: model.supplierModelId,
    protocol: provider.protocol,
    modelVersion: model.version,
  }))
}

export async function resolveExplicitSchemeTurnModel(
  rawInput: unknown,
  handle: DbHandle = db,
): Promise<FrozenSchemeTurnModel> {
  const parsed = z
    .strictObject({
      environment: z.enum(['local', 'test', 'staging', 'production']),
      conversationId: z.uuid(),
      modelVersionId: z.uuid(),
      /** The Turn's message; decides whether it resumes a paused Objective. */
      text: z.string().optional(),
    })
    .safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('方案 Turn 模型选择格式不正确', 'VALIDATION_FAILED')
  }
  const { configuration, configurationHash } = await resolveTurnConfiguration(
    { conversationId: parsed.data.conversationId, text: parsed.data.text },
    handle,
  )
  const now = new Date()
  const [readyRows, prices] = await Promise.all([
    readySchemeModelRows(parsed.data.environment, handle),
    handle
      .select()
      .from(generationPriceCatalogVersions)
      .where(
        and(
          eq(generationPriceCatalogVersions.status, 'active'),
          lte(generationPriceCatalogVersions.effectiveAt, now),
        ),
      )
      .orderBy(desc(generationPriceCatalogVersions.effectiveAt)),
  ])
  const row = readyRows.find((candidate) => candidate.model.id === parsed.data.modelVersionId)
  if (!row) {
    throw new ContentServiceError('所选模型当前不能执行方案对话', 'INVALID_STATE')
  }
  const routePrompt = configuration.promptOperations['interaction.intent.route']
  if (routePrompt?.kind !== 'interaction') {
    throw new ContentServiceError('Conversation 冻结的 Interaction Prompt 不可用', 'INVALID_STATE')
  }
  if (
    configuration.policy.platformPolicy.version !== currentAgentPolicyRefs().platformPolicy.version
  ) {
    throw new ContentServiceError(
      '当前需求冻结的 Platform Policy 已过期，请新建会话',
      'INVALID_STATE',
    )
  }
  const prompt: FrozenSchemeTurnPrompt = {
    versionId: agentConfigurationPromptVersionId(configurationHash),
    configurationHash: configurationHash,
    systemPolicyVersion: configuration.policy.platformPolicy.version,
    outputSchemaVersion: 'agent-turn-output.v1',
    taskPromptTemplate: routePrompt.taskPromptTemplate,
    repairPromptTemplate: routePrompt.repairPromptTemplate,
    variableAllowlist: routePrompt.variableAllowlist,
    repairVariableAllowlist: routePrompt.repairVariableAllowlist,
  }
  const price =
    prices.find(
      (candidate) =>
        candidate.providerVersionId === row.provider.id &&
        candidate.modelVersionId === row.model.id,
    ) ?? null
  const selection = explicitSchemeTurnModelSelectionSchema.parse({
    schemaVersion: 'scheme-turn-model-selection.v2',
    environment: parsed.data.environment,
    providerVersionId: row.provider.id,
    modelVersionId: row.model.id,
    agentConfigurationHash: configurationHash,
    provider: row.provider.code,
    model: row.model.supplierModelId,
    protocol: row.provider.protocol,
    temperatureBasisPoints: TURN_TEMPERATURE_BASIS_POINTS,
    timeoutMs: TURN_TIMEOUT_MS,
    maxOutputTokens: Math.min(row.model.maxOutputTokens, TURN_MAX_OUTPUT_TOKENS),
    maxRequests: TURN_MAX_REQUESTS,
  })
  return {
    provider: row.provider,
    model: row.model,
    prompt,
    price,
    selection,
  }
}
