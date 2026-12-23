import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, max, ne } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversationTraceSteps,
  generationConnectionChecks,
  generationModelVersions,
  generationPriceCatalogVersions,
  generationPromptBundleVersions,
  generationProviderCallDiagnostics,
  generationProviderCalls,
  generationProviderVersions,
  generationRoutingPolicyVersions,
  generationRunStages,
} from '@/db/schema'
import { listAuditLogs } from '@/modules/audit/query-service'
import { appendAuditLog, type DbHandle, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { ProviderGenerationError } from '@/modules/content/generation/adapter'
import { agentInteractionPromptConfigurationHash } from '@/modules/content/generation/agent-configuration-hash'
import { currentAgentPolicyRefs } from '@/modules/content/generation/agent-policy'
import { collapseModelRemovalChanges } from '@/modules/content/generation/governance-audit'
import {
  apiProviderProtocols,
  connectionCheckInputSchema,
  type DiscoveredProviderModel,
  draftConnectionCheckInputSchema,
  type GovernanceEnvironment,
  type GovernanceTarget,
  governanceTargetSchema,
  modelServiceInputSchema,
  modelServiceUpdateSchema,
  modelVersionInputSchema,
  normalizeProviderBaseUrl,
  type ProviderModelDiscoveryInput,
  type ProviderModelTestResult,
  type ProviderProtocolCheckResult,
  type ProviderSettingsUpdate,
  priceCatalogVersionInputSchema,
  promptBundleVersionInputSchema,
  providerArchiveSchema,
  providerAvailabilityUpdateSchema,
  providerCallFilterSchema,
  providerModelDiscoveryInputSchema,
  providerModelRemovalSchema,
  providerModelTestInputSchema,
  providerModelThinkingSchema,
  providerProtocolCheckInputSchema,
  providerVersionInputSchema,
  routingPolicyVersionInputSchema,
  templateVariables,
} from '@/modules/content/generation/governance-contracts'
import { containsForbiddenOfficialExamMaterial } from '@/modules/content/generation/official-content-policy'
import {
  type MinimalProviderCallResult,
  sendMinimalProviderCall,
} from '@/modules/content/generation/provider-minimal-call'
import {
  decryptProviderApiKey,
  encryptProviderApiKey,
  ProviderSecretError,
  providerApiKeyHint,
} from '@/modules/content/generation/provider-secret'
import {
  SCHEME_AGENT_SYSTEM_POLICY_SAFETY_SUMMARY,
  SCHEME_AGENT_SYSTEM_POLICY_VERSION,
} from '@/modules/content/generation/scheme-chat-provider'
import { listSelectableSchemeTurnModels } from '@/modules/content/generation/scheme-turn-model-service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'
import {
  type CliBridgeMetadata,
  cliBridgeBaseUrl,
  cliBridgeMetadataSchema,
  generateThroughCliBridge,
  inspectCliBridge,
} from './cli-bridge-client'
import {
  providerConnectionDisplayName,
  providerSubscriptionVendor,
  type SubscriptionVendor,
} from './subscription-vendors'
import {
  isThinkingLevel,
  selectableThinkingModes,
  type ThinkingMode,
  thinkingModes,
} from './thinking-modes'

type ValidationIssue = { code: string; path: string; message: string }

function validationError(message: string, issues?: ValidationIssue[]): ContentServiceError {
  return new ContentServiceError(
    message,
    'VALIDATION_FAILED',
    issues?.reduce<Record<string, string[]>>((fields, issue) => {
      fields[issue.path] = [...(fields[issue.path] ?? []), issue.message]
      return fields
    }, {}),
  )
}

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { generationConfig: ['read'] })) {
    throw new ContentServiceError('没有查看模型服务的权限', 'INSUFFICIENT_PERMISSION')
  }
}

function assertWrite(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { generationConfig: ['write'] }) || actor.role !== 'admin') {
    throw new ContentServiceError('只有管理员可以修改模型服务', 'INSUFFICIENT_PERMISSION')
  }
}

function nextVersion(rows: Array<{ value: number | null }>): number {
  const [row] = rows
  return Number(row?.value ?? 0) + 1
}

function auditActor(actor: ContentActor) {
  return { adminUserId: actor.adminUserId, requestId: actor.requestId }
}

function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)]
}

function providerApiKeyIsUsable(encryptedApiKey: string): boolean {
  try {
    return decryptProviderApiKey(encryptedApiKey).length > 0
  } catch {
    return false
  }
}

function encryptProviderApiKeyForStorage(apiKey: string): string {
  try {
    return encryptProviderApiKey(apiKey)
  } catch (error) {
    if (error instanceof ProviderSecretError) {
      throw new ContentServiceError(error.message, 'INVALID_STATE')
    }
    throw error
  }
}

function decryptStoredProviderApiKey(encryptedApiKey: string): string {
  try {
    return decryptProviderApiKey(encryptedApiKey)
  } catch (error) {
    if (error instanceof ProviderSecretError) {
      throw new ContentServiceError(error.message, 'INVALID_STATE')
    }
    throw error
  }
}

function zodIssues(error: {
  issues: Array<{ path: PropertyKey[]; message: string }>
}): ValidationIssue[] {
  return error.issues.map((issue) => ({
    code: 'SCHEMA_INVALID',
    path: issue.path.join('.') || 'root',
    message: issue.message,
  }))
}

function internalCatalogCode(prefix: 'provider' | 'model'): string {
  return `${prefix}-${randomUUID()}`
}

const providerModelListSchema = z
  .object({
    data: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(240),
            display_name: z.string().trim().min(1).max(240).optional(),
          })
          .passthrough(),
      )
      .max(5_000),
  })
  .passthrough()

const defaultModelCompatibility = {
  contextWindowTokens: 128_000,
  maxOutputTokens: 16_384,
  thinkingMode: 'default' as const,
  capabilities: {
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    cacheReadTokens: false,
    cacheWriteTokens: false,
  },
  allowedOperations: ['scheme_chat', 'content_generation'] as const,
}

type ProviderVersionRow = typeof generationProviderVersions.$inferSelect

function normalizedConnectionUrl(protocol: ProviderVersionRow['protocol'], value: string) {
  return protocol === 'cli-bridge' ? cliBridgeBaseUrl(value) : normalizeProviderBaseUrl(value)
}

function cliBridgeCapabilities() {
  return {
    structuredOutput: true,
    toolCalling: false,
    streaming: false,
    cacheTokenCategories: false,
    operations: ['content_generation'] as Array<'content_generation'>,
  }
}

function assertCliBridgeCapabilities(
  operations: readonly string[],
  capabilities: { toolCalling: boolean; streaming: boolean },
) {
  if (
    operations.length !== 1 ||
    operations[0] !== 'content_generation' ||
    capabilities.toolCalling ||
    capabilities.streaming
  ) {
    throw validationError('CLI Bridge 仅支持内容生成，不能开启工具调用或流式输出')
  }
}

async function insertProviderVersion(
  input: Omit<typeof providerVersionInputSchema._output, 'apiKey'> & {
    maxConcurrentCalls?: number
    encryptedApiKey: string
    apiKeyHint: string
    apiKeyEncryptionVersion: number
    apiKeyUpdatedAt: Date
  },
  actor: ContentActor,
  tx: DbTransaction,
  activateOnCreate = false,
  bridgeMetadata?: CliBridgeMetadata,
  subscriptionVendor?: SubscriptionVendor,
) {
  const version = nextVersion(
    await tx
      .select({ value: max(generationProviderVersions.version) })
      .from(generationProviderVersions)
      .where(eq(generationProviderVersions.code, input.code)),
  )
  const [created] = await tx
    .insert(generationProviderVersions)
    .values({
      ...input,
      version,
      createdByAdminUserId: actor.adminUserId,
      ...(activateOnCreate
        ? {
            status: 'active' as const,
            validationStatus: 'passed' as const,
            validationSummary: {
              source: 'model-service-form',
              ...(bridgeMetadata ? { bridge: bridgeMetadata } : {}),
              ...(subscriptionVendor ? { subscriptionVendor } : {}),
            },
            validatedAt: new Date(),
            validatedByAdminUserId: actor.adminUserId,
            activatedAt: new Date(),
            activatedByAdminUserId: actor.adminUserId,
          }
        : {}),
    })
    .returning()
  if (!created) throw new Error('Provider version insert did not return a row')
  await appendAuditLog(
    auditActor(actor),
    {
      action: 'generation.provider_version.created',
      targetType: 'generation_provider_version',
      targetId: created.id,
      metadata: { code: created.code, version: created.version, result: 'succeeded' },
    },
    tx,
  )
  return created
}

async function insertModelVersion(
  input: typeof modelVersionInputSchema._output,
  provider: ProviderVersionRow,
  actor: ContentActor,
  tx: DbTransaction,
  initialStatus: 'draft' | 'active' | 'inactive' = 'draft',
) {
  if (provider.protocol === 'cli-bridge')
    assertCliBridgeCapabilities(input.allowedOperations, input.capabilities)
  const version = nextVersion(
    await tx
      .select({ value: max(generationModelVersions.version) })
      .from(generationModelVersions)
      .where(
        and(
          eq(generationModelVersions.providerCode, provider.code),
          eq(generationModelVersions.modelCode, input.modelCode),
        ),
      ),
  )
  const [created] = await tx
    .insert(generationModelVersions)
    .values({
      ...input,
      providerCode: provider.code,
      version,
      createdByAdminUserId: actor.adminUserId,
      ...(initialStatus !== 'draft'
        ? {
            status: initialStatus,
            validationStatus: 'passed' as const,
            validationSummary: { source: 'model-service-form' },
            validatedAt: new Date(),
            validatedByAdminUserId: actor.adminUserId,
            ...(initialStatus === 'active'
              ? {
                  activatedAt: new Date(),
                  activatedByAdminUserId: actor.adminUserId,
                }
              : {}),
          }
        : {}),
    })
    .returning()
  if (!created) throw new Error('Model version insert did not return a row')
  await appendAuditLog(
    auditActor(actor),
    {
      action: 'generation.model_version.created',
      targetType: 'generation_model_version',
      targetId: created.id,
      metadata: {
        providerCode: created.providerCode,
        modelCode: created.modelCode,
        version: created.version,
        result: 'succeeded',
      },
    },
    tx,
  )
  return created
}

function modelVersionForSupplierId(
  provider: ProviderVersionRow,
  supplierModelId: string,
): typeof modelVersionInputSchema._output {
  return {
    providerVersionId: provider.id,
    modelCode: internalCatalogCode('model'),
    supplierModelId,
    displayName: supplierModelId,
    ...defaultModelCompatibility,
    ...(provider.protocol === 'cli-bridge'
      ? {
          allowedOperations: ['content_generation'],
          capabilities: {
            ...defaultModelCompatibility.capabilities,
            toolCalling: false,
            streaming: false,
          },
        }
      : { allowedOperations: [...defaultModelCompatibility.allowedOperations] }),
    allowedEnvironments: provider.allowedEnvironments as Array<
      'local' | 'test' | 'staging' | 'production'
    >,
  }
}

async function assertSupplierModelIdsAvailable(
  providerVersionId: string,
  supplierModelIds: string[],
  tx: DbTransaction,
) {
  const existing = await tx
    .select({ supplierModelId: generationModelVersions.supplierModelId })
    .from(generationModelVersions)
    .where(
      and(
        eq(generationModelVersions.providerVersionId, providerVersionId),
        inArray(generationModelVersions.supplierModelId, supplierModelIds),
      ),
    )
  if (existing.length) {
    throw validationError('模型供应商中已存在相同的模型 ID', [
      {
        code: 'MODEL_ID_EXISTS',
        path: 'supplierModelIds',
        message: `已存在：${existing.map((item) => item.supplierModelId).join('、')}`,
      },
    ])
  }
}

export async function createModelService(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: { fetcher?: typeof fetch } = {},
) {
  assertWrite(actor)
  const parsed = modelServiceInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型供应商字段不正确', zodIssues(parsed.error))
  let baseUrl: string
  try {
    baseUrl = normalizedConnectionUrl(parsed.data.protocol, parsed.data.baseUrl)
  } catch (error) {
    throw validationError('模型供应商地址不正确', [
      { code: 'BASE_URL_INVALID', path: 'baseUrl', message: String(error) },
    ])
  }

  let bridgeMetadata: CliBridgeMetadata | undefined
  if (parsed.data.protocol === 'cli-bridge') {
    const check = await inspectCliBridge(
      { baseUrl, apiKey: parsed.data.apiKey },
      dependencies.fetcher,
      parsed.data.subscriptionVendor,
    )
    if (check.status === 'failed')
      throw validationError(check.errorMessage, [
        { code: check.errorCode, path: 'baseUrl', message: check.errorMessage },
      ])
    if (parsed.data.supplierModelIds.some((id) => !check.modelIds.includes(id))) {
      throw validationError('请从订阅服务提供的模型中选择')
    }
    bridgeMetadata = check.metadata
  }
  const encryptedApiKey = encryptProviderApiKeyForStorage(parsed.data.apiKey)
  return db.transaction(async (tx) => {
    const provider = await insertProviderVersion(
      {
        code: internalCatalogCode('provider'),
        displayName: parsed.data.displayName,
        protocol: parsed.data.protocol,
        baseUrl,
        allowedEnvironments: parsed.data.allowedEnvironments,
        maxConcurrentCalls: parsed.data.maxConcurrentCalls,
        capabilities:
          parsed.data.protocol === 'cli-bridge'
            ? cliBridgeCapabilities()
            : {
                structuredOutput: true,
                toolCalling: true,
                streaming: true,
                cacheTokenCategories: false,
                operations: ['scheme_chat', 'content_generation'],
              },
        encryptedApiKey,
        apiKeyHint: providerApiKeyHint(parsed.data.apiKey),
        apiKeyEncryptionVersion: 1,
        apiKeyUpdatedAt: new Date(),
      },
      actor,
      tx,
      true,
      bridgeMetadata,
      parsed.data.protocol === 'cli-bridge' ? parsed.data.subscriptionVendor : undefined,
    )
    const models = []
    for (const supplierModelId of parsed.data.supplierModelIds) {
      models.push(
        await insertModelVersion(
          modelVersionForSupplierId(provider, supplierModelId),
          provider,
          actor,
          tx,
          'active',
        ),
      )
    }
    return { id: provider.id, provider, models }
  })
}

function assertProviderManageable(provider: ProviderVersionRow | undefined): ProviderVersionRow {
  if (!provider) throw new ContentServiceError('模型供应商不存在', 'NOT_FOUND')
  if (provider.archivedAt) throw new ContentServiceError('模型供应商已删除', 'INVALID_STATE')
  return provider
}

async function currentProviderForManagement(
  providerVersionId: string,
  handle: DbHandle,
): Promise<ProviderVersionRow> {
  const provider = assertProviderManageable(
    (
      await handle
        .select()
        .from(generationProviderVersions)
        .where(eq(generationProviderVersions.id, providerVersionId))
        .limit(1)
        .for('update')
    )[0],
  )
  const [latest] = await handle
    .select({ version: max(generationProviderVersions.version) })
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.code, provider.code))
  if (latest?.version !== provider.version) {
    throw new ContentServiceError('模型供应商已经更新，请刷新后重试', 'INVALID_STATE')
  }
  return provider
}

function normalizedProviderSettingsUrl(input: ProviderSettingsUpdate) {
  try {
    return normalizedConnectionUrl(input.protocol, input.baseUrl)
  } catch (error) {
    throw validationError('模型供应商地址不正确', [
      { code: 'BASE_URL_INVALID', path: 'baseUrl', message: String(error) },
    ])
  }
}

/**
 * Append a connection version, optionally omitting models from its new catalog or changing a
 * model's thinking mode. Removals and thinking changes keep the earlier validation.
 */
async function replaceProviderSettings(
  input: ProviderSettingsUpdate,
  provider: ProviderVersionRow,
  actor: ContentActor,
  tx: DbTransaction,
  removedModelVersionIds: readonly string[] = [],
  thinkingModes: ReadonlyMap<string, ThinkingMode> = new Map(),
  bridgeMetadata?: CliBridgeMetadata,
  /** The connection or environments changed too, so earlier validation no longer holds. */
  settingsChanged = false,
) {
  const baseUrl = normalizedProviderSettingsUrl(input)
  const subscriptionVendor = providerSubscriptionVendor(provider) ?? bridgeMetadata?.engine
  const models = await tx
    .select()
    .from(generationModelVersions)
    .where(eq(generationModelVersions.providerVersionId, provider.id))
  const removedModels = models.filter((model) => removedModelVersionIds.includes(model.id))
  if (removedModels.length !== new Set(removedModelVersionIds).size) {
    throw new ContentServiceError('模型不属于当前供应商版本，请刷新后重试', 'INVALID_STATE')
  }
  const keepValidation = !settingsChanged && (removedModels.length > 0 || thinkingModes.size > 0)
  if ([...thinkingModes.keys()].some((id) => !models.some((model) => model.id === id))) {
    throw new ContentServiceError('模型不属于当前供应商版本，请刷新后重试', 'INVALID_STATE')
  }
  const modelIds = models.map((model) => model.id)
  const prices = modelIds.length
    ? await tx
        .select()
        .from(generationPriceCatalogVersions)
        .where(
          and(
            inArray(generationPriceCatalogVersions.modelVersionId, modelIds),
            eq(generationPriceCatalogVersions.status, 'active'),
          ),
        )
    : []
  const nextProviderStatus = provider.status === 'active' ? 'active' : 'inactive'

  await tx
    .update(generationProviderVersions)
    .set({ status: 'inactive' })
    .where(eq(generationProviderVersions.id, provider.id))
  if (modelIds.length) {
    await tx
      .update(generationModelVersions)
      .set({ status: 'inactive' })
      .where(inArray(generationModelVersions.id, modelIds))
  }

  const createdProvider = await insertProviderVersion(
    {
      code: provider.code,
      displayName: input.displayName,
      protocol: input.protocol,
      baseUrl,
      allowedEnvironments: input.allowedEnvironments,
      maxConcurrentCalls: provider.maxConcurrentCalls,
      capabilities: {
        ...provider.capabilities,
        operations: provider.capabilities.operations as Array<'scheme_chat' | 'content_generation'>,
      },
      encryptedApiKey: input.apiKey
        ? encryptProviderApiKeyForStorage(input.apiKey)
        : provider.encryptedApiKey,
      apiKeyHint: input.apiKey ? providerApiKeyHint(input.apiKey) : provider.apiKeyHint,
      apiKeyEncryptionVersion: provider.apiKeyEncryptionVersion,
      apiKeyUpdatedAt: input.apiKey ? new Date() : provider.apiKeyUpdatedAt,
    },
    actor,
    tx,
  )
  const [nextProvider] = await tx
    .update(generationProviderVersions)
    .set({
      status: nextProviderStatus,
      validationStatus: keepValidation ? provider.validationStatus : 'stale',
      validationSummary: {
        source:
          thinkingModes.size > 0
            ? 'model-thinking-update'
            : keepValidation
              ? 'model-removal'
              : 'provider-settings-update',
        previousVersionId: provider.id,
        ...(subscriptionVendor ? { subscriptionVendor } : {}),
        ...(keepValidation && provider.protocol === 'cli-bridge'
          ? { bridge: provider.validationSummary?.bridge }
          : bridgeMetadata
            ? { bridge: bridgeMetadata }
            : {}),
      },
      ...(nextProviderStatus === 'active'
        ? {
            activatedAt: new Date(),
            activatedByAdminUserId: actor.adminUserId,
          }
        : {}),
    })
    .where(eq(generationProviderVersions.id, createdProvider.id))
    .returning()
  if (!nextProvider) throw new Error('Provider settings update did not return a row')

  const nextModels = []
  const nextModelByPreviousId = new Map<string, string>()
  for (const model of models) {
    if (removedModelVersionIds.includes(model.id)) continue
    const nextModel = await insertModelVersion(
      {
        providerVersionId: nextProvider.id,
        modelCode: model.modelCode,
        supplierModelId: model.supplierModelId,
        displayName: model.displayName,
        contextWindowTokens: model.contextWindowTokens,
        maxOutputTokens: model.maxOutputTokens,
        thinkingMode: thinkingModes.get(model.id) ?? model.thinkingMode,
        capabilities: model.capabilities,
        allowedOperations: model.allowedOperations as Array<'scheme_chat' | 'content_generation'>,
        allowedEnvironments: keepValidation
          ? (model.allowedEnvironments as GovernanceEnvironment[])
          : input.allowedEnvironments,
        ...(model.disabledReason ? { disabledReason: model.disabledReason } : {}),
      },
      nextProvider,
      actor,
      tx,
      nextProviderStatus === 'active' && model.status === 'active' ? 'active' : 'inactive',
    )
    if (keepValidation) {
      const [preservedModel] = await tx
        .update(generationModelVersions)
        .set({
          validationStatus: model.validationStatus,
          validationSummary: model.validationSummary,
          validatedAt: model.validatedAt,
          validatedByAdminUserId: model.validatedByAdminUserId,
        })
        .where(eq(generationModelVersions.id, nextModel.id))
        .returning()
      if (!preservedModel) throw new Error('Model validation copy did not return a row')
      nextModels.push(preservedModel)
    } else {
      nextModels.push(nextModel)
    }
    nextModelByPreviousId.set(model.id, nextModel.id)
  }

  for (const price of prices) {
    const nextModelVersionId = nextModelByPreviousId.get(price.modelVersionId)
    if (!nextModelVersionId) continue
    const version = nextVersion(
      await tx
        .select({ value: max(generationPriceCatalogVersions.version) })
        .from(generationPriceCatalogVersions)
        .where(eq(generationPriceCatalogVersions.code, price.code)),
    )
    await tx.insert(generationPriceCatalogVersions).values({
      code: price.code,
      version,
      status: 'active',
      providerVersionId: nextProvider.id,
      modelVersionId: nextModelVersionId,
      currency: price.currency,
      unitTokens: price.unitTokens,
      inputCostMicros: price.inputCostMicros,
      outputCostMicros: price.outputCostMicros,
      cacheReadCostMicros: price.cacheReadCostMicros,
      cacheWriteCostMicros: price.cacheWriteCostMicros,
      effectiveAt: price.effectiveAt,
      source: price.source,
      validationStatus: price.validationStatus,
      activatedAt: new Date(),
      activatedByAdminUserId: actor.adminUserId,
      createdByAdminUserId: actor.adminUserId,
    })
  }

  await appendAuditLog(
    auditActor(actor),
    {
      action: 'generation.provider.updated',
      targetType: 'generation_provider_version',
      targetId: nextProvider.id,
      metadata: {
        previousVersionId: provider.id,
        previousVersion: provider.version,
        version: nextProvider.version,
        ...(input.apiKey ? { apiKeyReplaced: true } : {}),
        clonedModels: nextModels.length,
        clonedPrices: prices.filter((price) => nextModelByPreviousId.has(price.modelVersionId))
          .length,
        result: 'succeeded',
      },
    },
    tx,
  )
  for (const removedModel of removedModels) {
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.model.removed',
        targetType: 'generation_model_version',
        targetId: removedModel.id,
        metadata: {
          supplierModelId: removedModel.supplierModelId,
          previousProviderVersionId: provider.id,
          providerVersionId: nextProvider.id,
          existingRunsUnaffected: true,
          affectsNewSelectionsOnly: true,
          result: 'succeeded',
        },
      },
      tx,
    )
  }
  return { id: nextProvider.id, provider: nextProvider, models: nextModels }
}

export async function removeProviderModel(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = providerModelRemovalSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型删除参数不正确', zodIssues(parsed.error))
  return db.transaction(async (tx) => {
    const provider = await currentProviderForManagement(parsed.data.providerVersionId, tx)
    return replaceProviderSettings(
      {
        providerVersionId: provider.id,
        displayName: provider.displayName,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        allowedEnvironments: provider.allowedEnvironments as GovernanceEnvironment[],
      },
      provider,
      actor,
      tx,
      [parsed.data.modelVersionId],
    )
  })
}

/**
 * Sets how much a model thinks. Like other catalog edits it appends a provider version; batches
 * already created keep the setting frozen in their runs. A level on a subscription model is checked
 * against the running Bridge, since one built before levels would reject every call.
 */
export async function updateProviderModelThinking(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: { fetcher?: typeof fetch } = {},
) {
  assertWrite(actor)
  const parsed = providerModelThinkingSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('思考等级参数不正确', zodIssues(parsed.error))
  const { thinkingMode } = parsed.data
  const [row] = await db
    .select()
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.id, parsed.data.providerVersionId))
    .limit(1)
  // Versions are append-only, so the protocol, address and token checked here cannot change.
  const stored = assertProviderManageable(row)
  const vendor = providerSubscriptionVendor(stored)
  if (
    thinkingMode !== 'default' &&
    !selectableThinkingModes(stored.protocol, vendor).includes(thinkingMode)
  )
    throw validationError('该模型不支持所选思考等级')
  if (stored.protocol === 'cli-bridge' && isThinkingLevel(thinkingMode)) {
    const check = await inspectCliBridge(
      {
        baseUrl: stored.baseUrl,
        apiKey: decryptStoredProviderApiKey(stored.encryptedApiKey),
      },
      dependencies.fetcher,
      vendor,
    )
    if (check.status === 'failed') throw validationError(check.errorMessage)
    if (!check.thinkingLevels.includes(thinkingMode))
      throw validationError('当前订阅服务版本不支持思考等级，请升级后重试')
  }
  return db.transaction(async (tx) => {
    const provider = await currentProviderForManagement(stored.id, tx)
    const result = await replaceProviderSettings(
      {
        providerVersionId: provider.id,
        displayName: provider.displayName,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        allowedEnvironments: provider.allowedEnvironments as GovernanceEnvironment[],
      },
      provider,
      actor,
      tx,
      [],
      new Map([[parsed.data.modelVersionId, parsed.data.thinkingMode]]),
    )
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.model.thinking_updated',
        targetType: 'generation_model_version',
        targetId: parsed.data.modelVersionId,
        metadata: {
          thinkingMode: parsed.data.thinkingMode,
          providerVersionId: result.id,
          existingRunsUnaffected: true,
          result: 'succeeded',
        },
      },
      tx,
    )
    return result
  })
}

/**
 * Saves the edit drawer in one transaction: a new provider version for the connection, key,
 * environments and removed models when any of them changed, then the added models. A subscription
 * address or token is checked against its Bridge first, and added models must be on its list.
 * The concurrency limit is an operating setting the Worker reads live, so it changes in place and
 * leaves the version, its models and their checks alone.
 */
export async function updateModelService(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: { fetcher?: typeof fetch } = {},
) {
  assertWrite(actor)
  const parsed = modelServiceUpdateSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型供应商字段不正确', zodIssues(parsed.error))
  const input = parsed.data
  const [row] = await db
    .select()
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.id, input.providerVersionId))
    .limit(1)
  const stored = assertProviderManageable(row)
  if ((stored.protocol === 'cli-bridge') !== (input.protocol === 'cli-bridge'))
    throw validationError('请新建模型供应商以更换接入方式')
  const baseUrl = normalizedProviderSettingsUrl(input)
  const addIds = [...new Set(input.addSupplierModelIds)]
  const connectionChanged =
    Boolean(input.apiKey) || input.protocol !== stored.protocol || baseUrl !== stored.baseUrl
  const settingsChanged =
    connectionChanged ||
    input.displayName !== stored.displayName ||
    [...input.allowedEnvironments].sort().join() !== [...stored.allowedEnvironments].sort().join()
  const nextLimit = input.maxConcurrentCalls
  if (
    !settingsChanged &&
    !addIds.length &&
    !input.removeModelVersionIds.length &&
    (nextLimit === undefined || nextLimit === stored.maxConcurrentCalls)
  )
    throw validationError('没有需要保存的变更')

  let bridgeMetadata: CliBridgeMetadata | undefined
  if (input.protocol === 'cli-bridge' && (connectionChanged || addIds.length)) {
    const check = await inspectCliBridge(
      { baseUrl, apiKey: input.apiKey ?? decryptStoredProviderApiKey(stored.encryptedApiKey) },
      dependencies.fetcher,
      providerSubscriptionVendor(stored),
    )
    if (check.status === 'failed') throw validationError(check.errorMessage)
    if (addIds.some((id) => !check.modelIds.includes(id)))
      throw validationError('请从订阅服务提供的模型中选择')
    if (connectionChanged) bridgeMetadata = check.metadata
  }

  return db.transaction(async (tx) => {
    let provider = await currentProviderForManagement(input.providerVersionId, tx)
    if (provider.encryptedApiKey !== stored.encryptedApiKey)
      throw new ContentServiceError('模型供应商已经更新，请刷新后重试', 'INVALID_STATE')
    if (nextLimit !== undefined && nextLimit !== provider.maxConcurrentCalls) {
      const previousLimit = provider.maxConcurrentCalls
      await tx
        .update(generationProviderVersions)
        .set({ maxConcurrentCalls: nextLimit })
        .where(eq(generationProviderVersions.id, provider.id))
      provider = { ...provider, maxConcurrentCalls: nextLimit }
      await appendAuditLog(
        auditActor(actor),
        {
          action: 'generation.provider.concurrency_updated',
          targetType: 'generation_provider_version',
          targetId: provider.id,
          metadata: {
            previousMaxConcurrentCalls: previousLimit,
            maxConcurrentCalls: nextLimit,
            result: 'succeeded',
          },
        },
        tx,
      )
    }
    const previousProviderVersionId = provider.id
    const removed = input.removeModelVersionIds.length
      ? await tx
          .select({ supplierModelId: generationModelVersions.supplierModelId })
          .from(generationModelVersions)
          .where(inArray(generationModelVersions.id, input.removeModelVersionIds))
      : []
    if (settingsChanged || input.removeModelVersionIds.length) {
      const replaced = await replaceProviderSettings(
        {
          providerVersionId: provider.id,
          displayName: input.displayName,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          allowedEnvironments: input.allowedEnvironments,
          ...(input.apiKey ? { apiKey: input.apiKey } : {}),
        },
        provider,
        actor,
        tx,
        input.removeModelVersionIds,
        new Map(),
        bridgeMetadata,
        settingsChanged,
      )
      provider = replaced.provider
    }
    if (addIds.length) {
      await assertSupplierModelIdsAvailable(provider.id, addIds, tx)
      for (const supplierModelId of addIds) {
        await insertModelVersion(
          modelVersionForSupplierId(provider, supplierModelId),
          provider,
          actor,
          tx,
          provider.status === 'active' ? 'active' : 'inactive',
        )
      }
    }
    if (addIds.length || removed.length) {
      await appendAuditLog(
        auditActor(actor),
        {
          action: 'generation.provider_models.synced',
          targetType: 'generation_provider_version',
          targetId: provider.id,
          metadata: {
            previousProviderVersionId,
            added: addIds,
            removed: removed.map((model) => model.supplierModelId),
            existingRunsUnaffected: true,
            affectsNewSelectionsOnly: true,
            result: 'succeeded',
          },
        },
        tx,
      )
    }
    return { id: provider.id }
  })
}

export async function updateProviderAvailability(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = providerAvailabilityUpdateSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型供应商状态参数不正确', zodIssues(parsed.error))
  return db.transaction(async (tx) => {
    const provider = await currentProviderForManagement(parsed.data.providerVersionId, tx)
    const models = await tx
      .select()
      .from(generationModelVersions)
      .where(eq(generationModelVersions.providerVersionId, provider.id))
    const status = parsed.data.enabled ? ('active' as const) : ('inactive' as const)

    if (parsed.data.enabled) {
      await tx
        .update(generationProviderVersions)
        .set({ status: 'inactive' })
        .where(
          and(
            eq(generationProviderVersions.code, provider.code),
            eq(generationProviderVersions.status, 'active'),
            ne(generationProviderVersions.id, provider.id),
          ),
        )
      for (const model of models) {
        await tx
          .update(generationModelVersions)
          .set({ status: 'inactive' })
          .where(
            and(
              eq(generationModelVersions.providerCode, model.providerCode),
              eq(generationModelVersions.modelCode, model.modelCode),
              eq(generationModelVersions.status, 'active'),
              ne(generationModelVersions.id, model.id),
            ),
          )
      }
    }

    const [updated] = await tx
      .update(generationProviderVersions)
      .set({
        status,
        ...(parsed.data.enabled
          ? { activatedAt: new Date(), activatedByAdminUserId: actor.adminUserId }
          : {}),
      })
      .where(eq(generationProviderVersions.id, provider.id))
      .returning()
    if (!updated) throw new Error('Provider availability update did not return a row')
    if (models.length) {
      await tx
        .update(generationModelVersions)
        .set({
          status,
          ...(parsed.data.enabled
            ? { activatedAt: new Date(), activatedByAdminUserId: actor.adminUserId }
            : {}),
        })
        .where(
          inArray(
            generationModelVersions.id,
            models.map((model) => model.id),
          ),
        )
    }
    await appendAuditLog(
      auditActor(actor),
      {
        action: parsed.data.enabled
          ? 'generation.provider.enabled'
          : 'generation.provider.disabled',
        targetType: 'generation_provider_version',
        targetId: provider.id,
        metadata: {
          result: 'succeeded',
          existingRunsUnaffected: true,
          affectsNewSelectionsOnly: true,
        },
      },
      tx,
    )
    return { id: updated.id, status: updated.status }
  })
}

export async function archiveProvider(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = providerArchiveSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型供应商删除参数不正确', zodIssues(parsed.error))
  return db.transaction(async (tx) => {
    const provider = await currentProviderForManagement(parsed.data.providerVersionId, tx)
    const now = new Date()
    const [archived] = await tx
      .update(generationProviderVersions)
      .set({
        status: 'inactive',
        archivedAt: now,
        archivedByAdminUserId: actor.adminUserId,
      })
      .where(eq(generationProviderVersions.id, provider.id))
      .returning({ id: generationProviderVersions.id })
    if (!archived) throw new Error('Provider archive did not return a row')
    await tx
      .update(generationModelVersions)
      .set({ status: 'inactive' })
      .where(eq(generationModelVersions.providerVersionId, provider.id))
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.provider.archived',
        targetType: 'generation_provider_version',
        targetId: provider.id,
        metadata: {
          result: 'succeeded',
          existingRunsUnaffected: true,
          affectsNewSelectionsOnly: true,
        },
      },
      tx,
    )
    return archived
  })
}

export async function createProviderVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = providerVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('Provider 目录字段不正确', zodIssues(parsed.error))
  let baseUrl: string
  try {
    baseUrl = normalizedConnectionUrl(parsed.data.protocol, parsed.data.baseUrl)
  } catch (error) {
    throw validationError('Provider 服务地址不正确', [
      { code: 'BASE_URL_INVALID', path: 'baseUrl', message: String(error) },
    ])
  }
  if (parsed.data.protocol === 'cli-bridge')
    assertCliBridgeCapabilities(parsed.data.capabilities.operations, parsed.data.capabilities)
  const { apiKey, ...providerInput } = parsed.data
  return db.transaction((tx) =>
    insertProviderVersion(
      {
        ...providerInput,
        baseUrl,
        encryptedApiKey: encryptProviderApiKeyForStorage(apiKey),
        apiKeyHint: providerApiKeyHint(apiKey),
        apiKeyEncryptionVersion: 1,
        apiKeyUpdatedAt: new Date(),
      },
      actor,
      tx,
    ),
  )
}

export async function createModelVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = modelVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型目录字段不正确', zodIssues(parsed.error))
  if (parsed.data.maxOutputTokens > parsed.data.contextWindowTokens) {
    throw validationError('模型输出上限不能超过上下文窗口', [
      { code: 'MODEL_LIMIT_INVALID', path: 'maxOutputTokens', message: '必须小于等于上下文窗口' },
    ])
  }
  return db.transaction(async (tx) => {
    const [provider] = await tx
      .select()
      .from(generationProviderVersions)
      .where(eq(generationProviderVersions.id, parsed.data.providerVersionId))
      .limit(1)
    if (!provider) throw validationError('模型归属的 Provider 版本不存在')
    return insertModelVersion(parsed.data, provider, actor, tx)
  })
}

const forbiddenPromptSecurityPattern =
  /(?:api[_ -]?key|secret|credential|password|批准|激活|发布|任意\s*(?:sql|shell|web))/iu

function promptIssues(input: {
  operation: string
  taskPromptTemplate: string
  repairPromptTemplate: string
  variableAllowlist: string[]
  repairVariableAllowlist: string[]
}): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const taskVariables = dedupe(templateVariables(input.taskPromptTemplate))
  const repairVariables = dedupe(templateVariables(input.repairPromptTemplate))
  const allowedTask = new Set(input.variableAllowlist)
  const allowedRepair = new Set(input.repairVariableAllowlist)
  const taskVariableRegistry: Record<string, string[]> = {
    scheme_chat: ['message', 'conversation', 'pendingClarification'],
    content_generation: [
      'scheme',
      'word',
      'sources',
      'reviewedContexts',
      'purpose',
      'operatorNote',
      'creationCard',
      'difficultyGuide',
    ],
  }
  const registeredTaskVariables = new Set(taskVariableRegistry[input.operation] ?? [])
  const registeredRepairVariables = new Set(['candidate', 'errors'])
  for (const variable of input.variableAllowlist) {
    if (!registeredTaskVariables.has(variable)) {
      issues.push({
        code: 'PROMPT_VARIABLE_NOT_REGISTERED',
        path: 'variableAllowlist',
        message: `变量 ${variable} 未在 ${input.operation} 的结构化输入注册表中声明`,
      })
    }
  }
  for (const variable of input.repairVariableAllowlist) {
    if (!registeredRepairVariables.has(variable)) {
      issues.push({
        code: 'REPAIR_VARIABLE_EXPANDS_INPUT',
        path: 'repairVariableAllowlist',
        message: `Repair 变量 ${variable} 会扩大原候选与结构化错误之外的输入`,
      })
    }
  }
  for (const variable of taskVariables) {
    if (!allowedTask.has(variable)) {
      issues.push({
        code: 'PROMPT_VARIABLE_NOT_ALLOWED',
        path: 'taskPromptTemplate',
        message: `变量 ${variable} 不在 Task 白名单中`,
      })
    }
  }
  for (const variable of repairVariables) {
    if (!allowedRepair.has(variable)) {
      issues.push({
        code: 'REPAIR_VARIABLE_NOT_ALLOWED',
        path: 'repairPromptTemplate',
        message: `变量 ${variable} 不在 Repair 白名单中`,
      })
    }
  }
  if (
    !repairVariables.includes('candidate') ||
    !repairVariables.includes('errors') ||
    input.repairVariableAllowlist.length !== 2 ||
    !input.repairVariableAllowlist.every((variable) => registeredRepairVariables.has(variable))
  ) {
    issues.push({
      code: 'REPAIR_INPUT_INCOMPLETE',
      path: 'repairVariableAllowlist',
      message: 'Repair 必须只基于原候选 candidate 与结构化错误 errors',
    })
  }
  const promptText = `${input.taskPromptTemplate}\n${input.repairPromptTemplate}`
  if (
    forbiddenPromptSecurityPattern.test(promptText) ||
    containsForbiddenOfficialExamMaterial(promptText)
  ) {
    issues.push({
      code: 'PROMPT_SAFETY_VIOLATION',
      path: 'taskPromptTemplate',
      message: 'Prompt 包含密钥、越权操作或复制/冒充官方考试材料的要求',
    })
  }
  return issues
}

export async function createPromptBundleVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = promptBundleVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('Prompt Bundle 字段不正确', zodIssues(parsed.error))
  const issues = promptIssues(parsed.data)
  if (issues.length) throw validationError('Prompt Bundle 未通过安全检查', issues)
  const purpose = parsed.data.operation === 'scheme_chat' ? 'agent_interaction' : 'content_stage'
  const systemPolicyVersion =
    purpose === 'agent_interaction'
      ? currentAgentPolicyRefs().platformPolicy.version
      : SCHEME_AGENT_SYSTEM_POLICY_VERSION
  const renderedPromptHash =
    purpose === 'agent_interaction'
      ? agentInteractionPromptConfigurationHash(parsed.data)
      : stableGenerationHash({
          systemPolicyVersion,
          task: parsed.data.taskPromptTemplate,
          repair: parsed.data.repairPromptTemplate,
          taskVariables: parsed.data.variableAllowlist,
          repairVariables: parsed.data.repairVariableAllowlist,
          inputSchemaVersion: parsed.data.inputSchemaVersion,
          outputSchemaVersion: parsed.data.outputSchemaVersion,
        })
  return db.transaction(async (tx) => {
    const version = nextVersion(
      await tx
        .select({ value: max(generationPromptBundleVersions.version) })
        .from(generationPromptBundleVersions)
        .where(eq(generationPromptBundleVersions.code, parsed.data.code)),
    )
    const [created] = await tx
      .insert(generationPromptBundleVersions)
      .values({
        ...parsed.data,
        purpose,
        systemPolicyVersion,
        applicationVersion: process.env.npm_package_version ?? '0.1.0',
        systemPolicySafetySummary:
          purpose === 'agent_interaction'
            ? 'Platform 与 Content Domain Policy 由代码固定，Prompt 不能扩大权限。'
            : SCHEME_AGENT_SYSTEM_POLICY_SAFETY_SUMMARY,
        renderedPromptHash,
        version,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!created) throw new Error('Prompt version insert did not return a row')
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.prompt_bundle_version.created',
        targetType: 'generation_prompt_bundle_version',
        targetId: created.id,
        metadata: { code: created.code, version: created.version, result: 'succeeded' },
      },
      tx,
    )
    return created
  })
}

export async function createRoutingPolicyVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = routingPolicyVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('Routing Policy 字段不正确', zodIssues(parsed.error))
  const orders = parsed.data.candidates.map((candidate) => candidate.order)
  if (dedupe(orders).length !== orders.length) {
    throw validationError('降级候选顺序不能重复', [
      { code: 'FALLBACK_ORDER_DUPLICATE', path: 'candidates', message: 'order 必须唯一' },
    ])
  }
  const candidateKeys = parsed.data.candidates.map(
    (candidate) => `${candidate.providerVersionId}:${candidate.modelVersionId}`,
  )
  const primaryKey = `${parsed.data.primaryProviderVersionId}:${parsed.data.primaryModelVersionId}`
  if (dedupe(candidateKeys).length !== candidateKeys.length || candidateKeys.includes(primaryKey)) {
    throw validationError('主路由与降级候选不能重复', [
      {
        code: 'ROUTING_CANDIDATE_DUPLICATE',
        path: 'candidates',
        message: '每个 Provider/模型组合只能出现一次',
      },
    ])
  }
  const configurationHash = stableGenerationHash(parsed.data)
  return db.transaction(async (tx) => {
    const version = nextVersion(
      await tx
        .select({ value: max(generationRoutingPolicyVersions.version) })
        .from(generationRoutingPolicyVersions)
        .where(eq(generationRoutingPolicyVersions.code, parsed.data.code)),
    )
    const [created] = await tx
      .insert(generationRoutingPolicyVersions)
      .values({
        ...parsed.data,
        candidates: [...parsed.data.candidates].sort((left, right) => left.order - right.order),
        configurationHash,
        version,
        createdByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!created) throw new Error('Routing version insert did not return a row')
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.routing_policy_version.created',
        targetType: 'generation_routing_policy_version',
        targetId: created.id,
        metadata: {
          code: created.code,
          version: created.version,
          environment: created.environment,
          operation: created.operation,
          result: 'succeeded',
        },
      },
      tx,
    )
    return created
  })
}

export async function createPriceCatalogVersion(rawInput: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = priceCatalogVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('价格目录字段不正确', zodIssues(parsed.error))
  if (
    parsed.data.inputCostMicros === null &&
    parsed.data.outputCostMicros === null &&
    parsed.data.cacheReadCostMicros === null &&
    parsed.data.cacheWriteCostMicros === null
  ) {
    throw validationError('价格目录不能全部未知')
  }
  return db.transaction(async (tx) => {
    const version = nextVersion(
      await tx
        .select({ value: max(generationPriceCatalogVersions.version) })
        .from(generationPriceCatalogVersions)
        .where(eq(generationPriceCatalogVersions.code, parsed.data.code)),
    )
    const [created] = await tx
      .insert(generationPriceCatalogVersions)
      .values({ ...parsed.data, version, createdByAdminUserId: actor.adminUserId })
      .returning()
    if (!created) throw new Error('Price version insert did not return a row')
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.price_catalog_version.created',
        targetType: 'generation_price_catalog_version',
        targetId: created.id,
        metadata: { code: created.code, version: created.version, result: 'succeeded' },
      },
      tx,
    )
    return created
  })
}

async function providerValidationIssues(id: string, handle: DbHandle): Promise<ValidationIssue[]> {
  const [provider] = await handle
    .select()
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.id, id))
    .limit(1)
  if (!provider) throw new ContentServiceError('Provider 版本不存在', 'NOT_FOUND')
  const issues: ValidationIssue[] = []
  if (dedupe(provider.allowedEnvironments).length !== provider.allowedEnvironments.length) {
    issues.push({
      code: 'ENVIRONMENT_DUPLICATE',
      path: 'allowedEnvironments',
      message: '环境不能重复',
    })
  }
  if (
    provider.protocol === 'cli-bridge' &&
    (provider.validationStatus !== 'passed' ||
      !cliBridgeMetadataSchema.safeParse(provider.validationSummary?.bridge).success)
  ) {
    issues.push({
      code: 'CLI_BRIDGE_CONNECTION_REQUIRED',
      path: 'baseUrl',
      message: '请先通过订阅服务连接检查',
    })
  }
  if (provider.protocol === 'mock' && provider.allowedEnvironments.includes('production')) {
    issues.push({
      code: 'MOCK_PRODUCTION_FORBIDDEN',
      path: 'protocol',
      message: 'Mock 不能用于 production',
    })
  }
  return issues
}

async function modelValidationIssues(id: string, handle: DbHandle): Promise<ValidationIssue[]> {
  const [row] = await handle
    .select({ model: generationModelVersions, provider: generationProviderVersions })
    .from(generationModelVersions)
    .innerJoin(
      generationProviderVersions,
      eq(generationModelVersions.providerVersionId, generationProviderVersions.id),
    )
    .where(eq(generationModelVersions.id, id))
    .limit(1)
  if (!row) throw new ContentServiceError('模型版本不存在', 'NOT_FOUND')
  const issues: ValidationIssue[] = []
  if (row.model.providerCode !== row.provider.code) {
    issues.push({
      code: 'PROVIDER_MISMATCH',
      path: 'providerCode',
      message: '模型 Provider code 不匹配',
    })
  }
  for (const environment of row.model.allowedEnvironments) {
    if (!row.provider.allowedEnvironments.includes(environment)) {
      issues.push({
        code: 'ENVIRONMENT_NOT_ALLOWED',
        path: 'allowedEnvironments',
        message: `${environment} 不在 Provider 允许环境中`,
      })
    }
  }
  for (const operation of row.model.allowedOperations) {
    if (!row.provider.capabilities.operations.includes(operation)) {
      issues.push({
        code: 'OPERATION_NOT_ALLOWED',
        path: 'allowedOperations',
        message: `${operation} 不在 Provider 能力范围中`,
      })
    }
  }
  if (row.model.capabilities.toolCalling && !row.provider.capabilities.toolCalling) {
    issues.push({
      code: 'CAPABILITY_MISMATCH',
      path: 'capabilities.toolCalling',
      message: '模型 Tool Calling 超出 Provider 能力',
    })
  }
  if (row.model.capabilities.streaming && !row.provider.capabilities.streaming) {
    issues.push({
      code: 'CAPABILITY_MISMATCH',
      path: 'capabilities.streaming',
      message: '模型流式能力超出 Provider 能力',
    })
  }
  if (row.model.capabilities.structuredOutput && !row.provider.capabilities.structuredOutput) {
    issues.push({
      code: 'CAPABILITY_MISMATCH',
      path: 'capabilities.structuredOutput',
      message: '模型结构化输出能力超出 Provider 能力',
    })
  }
  if (
    (row.model.capabilities.cacheReadTokens || row.model.capabilities.cacheWriteTokens) &&
    !row.provider.capabilities.cacheTokenCategories
  ) {
    issues.push({
      code: 'CAPABILITY_MISMATCH',
      path: 'capabilities.cacheReadTokens',
      message: '模型缓存 token 分类超出 Provider 能力',
    })
  }
  return issues
}

async function promptValidationIssues(id: string, handle: DbHandle): Promise<ValidationIssue[]> {
  const [prompt] = await handle
    .select()
    .from(generationPromptBundleVersions)
    .where(eq(generationPromptBundleVersions.id, id))
    .limit(1)
  if (!prompt) throw new ContentServiceError('Prompt Bundle 版本不存在', 'NOT_FOUND')
  const issues = promptIssues(prompt)
  const expectedSystemPolicyVersion =
    prompt.purpose === 'agent_interaction'
      ? currentAgentPolicyRefs().platformPolicy.version
      : SCHEME_AGENT_SYSTEM_POLICY_VERSION
  if (prompt.systemPolicyVersion !== expectedSystemPolicyVersion) {
    issues.push({
      code: 'SYSTEM_POLICY_VERSION_STALE',
      path: 'systemPolicyVersion',
      message: 'Prompt Bundle 绑定的 System Policy 已不是当前代码版本',
    })
  }
  return issues
}

async function priceValidationIssues(id: string, handle: DbHandle): Promise<ValidationIssue[]> {
  const [row] = await handle
    .select({ price: generationPriceCatalogVersions, model: generationModelVersions })
    .from(generationPriceCatalogVersions)
    .innerJoin(
      generationModelVersions,
      eq(generationPriceCatalogVersions.modelVersionId, generationModelVersions.id),
    )
    .where(eq(generationPriceCatalogVersions.id, id))
    .limit(1)
  if (!row) throw new ContentServiceError('价格目录版本不存在', 'NOT_FOUND')
  return row.price.providerVersionId === row.model.providerVersionId
    ? []
    : [
        {
          code: 'PRICE_PROVIDER_MISMATCH',
          path: 'providerVersionId',
          message: '价格 Provider 与模型归属不一致',
        },
      ]
}

async function routingValidationIssues(id: string, handle: DbHandle): Promise<ValidationIssue[]> {
  const [route] = await handle
    .select()
    .from(generationRoutingPolicyVersions)
    .where(eq(generationRoutingPolicyVersions.id, id))
    .limit(1)
  if (!route) throw new ContentServiceError('Routing Policy 版本不存在', 'NOT_FOUND')
  const [provider, model, prompt] = await Promise.all([
    handle
      .select()
      .from(generationProviderVersions)
      .where(eq(generationProviderVersions.id, route.primaryProviderVersionId))
      .limit(1),
    handle
      .select()
      .from(generationModelVersions)
      .where(eq(generationModelVersions.id, route.primaryModelVersionId))
      .limit(1),
    handle
      .select()
      .from(generationPromptBundleVersions)
      .where(eq(generationPromptBundleVersions.id, route.promptBundleVersionId))
      .limit(1),
  ])
  const issues: ValidationIssue[] = []
  const providerRow = provider[0]
  const modelRow = model[0]
  const promptRow = prompt[0]
  if (providerRow?.status !== 'active')
    issues.push({
      code: 'PROVIDER_NOT_ACTIVE',
      path: 'primaryProviderVersionId',
      message: '主 Provider 版本未激活',
    })
  if (providerRow && !providerApiKeyIsUsable(providerRow.encryptedApiKey))
    issues.push({
      code: 'PROVIDER_API_KEY_UNAVAILABLE',
      path: 'primaryProviderVersionId',
      message: '主模型供应商的 API 密钥当前无法使用',
    })
  if (modelRow?.status !== 'active')
    issues.push({
      code: 'MODEL_NOT_ACTIVE',
      path: 'primaryModelVersionId',
      message: '主模型版本未激活',
    })
  const promptOwnedByConversation = route.operation === 'scheme_chat'
  if (!promptOwnedByConversation && promptRow?.status !== 'active')
    issues.push({
      code: 'PROMPT_NOT_ACTIVE',
      path: 'promptBundleVersionId',
      message: 'Prompt Bundle 未激活',
    })
  if (
    !promptOwnedByConversation &&
    promptRow &&
    promptRow.systemPolicyVersion !== SCHEME_AGENT_SYSTEM_POLICY_VERSION
  )
    issues.push({
      code: 'SYSTEM_POLICY_VERSION_STALE',
      path: 'promptBundleVersionId',
      message: 'Prompt Bundle 绑定的 System Policy 已不是当前代码版本',
    })
  if (providerRow && !providerRow.allowedEnvironments.includes(route.environment))
    issues.push({
      code: 'PROVIDER_ENVIRONMENT_MISMATCH',
      path: 'environment',
      message: 'Provider 不允许当前环境',
    })
  if (
    modelRow &&
    (!modelRow.allowedEnvironments.includes(route.environment) ||
      !modelRow.allowedOperations.includes(route.operation))
  )
    issues.push({
      code: 'MODEL_SCOPE_MISMATCH',
      path: 'primaryModelVersionId',
      message: '模型不允许当前环境或操作',
    })
  if (modelRow?.providerVersionId !== route.primaryProviderVersionId)
    issues.push({
      code: 'MODEL_PROVIDER_MISMATCH',
      path: 'primaryModelVersionId',
      message: '模型不属于主 Provider 版本',
    })
  if (!promptOwnedByConversation && promptRow?.operation !== route.operation)
    issues.push({
      code: 'PROMPT_OPERATION_MISMATCH',
      path: 'promptBundleVersionId',
      message: 'Prompt Bundle 不适用当前操作',
    })
  if (route.environment === 'production' && providerRow?.protocol === 'mock')
    issues.push({
      code: 'MOCK_PRODUCTION_FORBIDDEN',
      path: 'primaryProviderVersionId',
      message: 'production 不能激活 Mock',
    })
  for (const [index, candidate] of route.candidates.entries()) {
    const [candidateProviderRows, candidateModelRows] = await Promise.all([
      handle
        .select()
        .from(generationProviderVersions)
        .where(eq(generationProviderVersions.id, candidate.providerVersionId))
        .limit(1),
      handle
        .select()
        .from(generationModelVersions)
        .where(eq(generationModelVersions.id, candidate.modelVersionId))
        .limit(1),
    ])
    const candidateProvider = candidateProviderRows[0]
    const candidateModel = candidateModelRows[0]
    const path = `candidates.${index}`
    if (candidateProvider?.status !== 'active')
      issues.push({
        code: 'FALLBACK_PROVIDER_NOT_ACTIVE',
        path,
        message: `降级候选 ${index + 1} 的 Provider 未激活`,
      })
    if (candidateProvider && !providerApiKeyIsUsable(candidateProvider.encryptedApiKey))
      issues.push({
        code: 'FALLBACK_API_KEY_UNAVAILABLE',
        path,
        message: `降级候选 ${index + 1} 的 API 密钥当前无法使用`,
      })
    if (candidateModel?.status !== 'active')
      issues.push({
        code: 'FALLBACK_MODEL_NOT_ACTIVE',
        path,
        message: `降级候选 ${index + 1} 的模型未激活`,
      })
    if (candidateModel?.providerVersionId !== candidate.providerVersionId)
      issues.push({
        code: 'FALLBACK_MODEL_PROVIDER_MISMATCH',
        path,
        message: `降级候选 ${index + 1} 的模型不属于所选 Provider`,
      })
    if (candidateProvider && !candidateProvider.allowedEnvironments.includes(route.environment))
      issues.push({
        code: 'FALLBACK_PROVIDER_ENVIRONMENT_MISMATCH',
        path,
        message: `降级候选 ${index + 1} 的 Provider 不允许当前环境`,
      })
    if (
      candidateModel &&
      (!candidateModel.allowedEnvironments.includes(route.environment) ||
        !candidateModel.allowedOperations.includes(route.operation))
    )
      issues.push({
        code: 'FALLBACK_MODEL_SCOPE_MISMATCH',
        path,
        message: `降级候选 ${index + 1} 的模型不允许当前环境或操作`,
      })
    if (route.environment === 'production' && candidateProvider?.protocol === 'mock')
      issues.push({
        code: 'FALLBACK_MOCK_PRODUCTION_FORBIDDEN',
        path,
        message: `降级候选 ${index + 1} 不能在 production 使用 Mock`,
      })
  }
  if (!promptOwnedByConversation && promptRow?.evaluationResult?.status !== 'passed')
    issues.push({
      code: 'PROMPT_EVALUATION_MISSING',
      path: 'promptBundleVersionId',
      message: 'Prompt Bundle 固定评测未通过',
    })
  if (route.evaluationResult?.status !== 'passed')
    issues.push({
      code: 'ROUTING_EVALUATION_MISSING',
      path: 'evaluationResult',
      message: 'Routing Policy 固定评测未通过',
    })
  return issues
}

async function validationIssues(
  target: GovernanceTarget,
  handle: DbHandle,
): Promise<ValidationIssue[]> {
  if (target.kind === 'provider') return providerValidationIssues(target.id, handle)
  if (target.kind === 'model') return modelValidationIssues(target.id, handle)
  if (target.kind === 'prompt') return promptValidationIssues(target.id, handle)
  if (target.kind === 'routing') return routingValidationIssues(target.id, handle)
  return priceValidationIssues(target.id, handle)
}

async function setValidation(
  target: GovernanceTarget,
  status: 'passed' | 'failed',
  issues: ValidationIssue[],
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [provider] =
    target.kind === 'provider'
      ? await tx
          .select()
          .from(generationProviderVersions)
          .where(eq(generationProviderVersions.id, target.id))
          .limit(1)
      : []
  const subscriptionVendor = provider && providerSubscriptionVendor(provider)
  const values = {
    validationStatus: status,
    validationSummary: {
      issues,
      ...(subscriptionVendor ? { subscriptionVendor } : {}),
      ...(provider?.protocol === 'cli-bridge' && status === 'passed'
        ? { bridge: provider.validationSummary?.bridge }
        : {}),
    },
    validatedAt: new Date(),
    validatedByAdminUserId: actor.adminUserId,
  }
  if (target.kind === 'provider')
    await tx
      .update(generationProviderVersions)
      .set(values)
      .where(eq(generationProviderVersions.id, target.id))
  else if (target.kind === 'model')
    await tx
      .update(generationModelVersions)
      .set(values)
      .where(eq(generationModelVersions.id, target.id))
  else if (target.kind === 'prompt')
    await tx
      .update(generationPromptBundleVersions)
      .set(values)
      .where(eq(generationPromptBundleVersions.id, target.id))
  else if (target.kind === 'routing')
    await tx
      .update(generationRoutingPolicyVersions)
      .set(values)
      .where(eq(generationRoutingPolicyVersions.id, target.id))
  else if (target.kind === 'price')
    await tx
      .update(generationPriceCatalogVersions)
      .set({ validationStatus: status })
      .where(eq(generationPriceCatalogVersions.id, target.id))
}

export async function validateGovernanceVersion(rawTarget: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = governanceTargetSchema.safeParse(rawTarget)
  if (!parsed.success) throw validationError('治理对象标识不正确')
  return db.transaction(async (tx) => {
    const issues = await validationIssues(parsed.data, tx)
    const status = issues.length ? 'failed' : 'passed'
    await setValidation(parsed.data, status, issues, actor, tx)
    await appendAuditLog(
      auditActor(actor),
      {
        action: `generation.${parsed.data.kind}_version.validated`,
        targetType: `generation_${parsed.data.kind}_version`,
        targetId: parsed.data.id,
        metadata: { result: status, issues },
      },
      tx,
    )
    return { status, issues }
  })
}

export async function runGovernanceFixedEvaluation(rawTarget: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = governanceTargetSchema.safeParse(rawTarget)
  if (!parsed.success || !['prompt', 'routing'].includes(parsed.data.kind)) {
    throw validationError('固定评测只适用于 Prompt Bundle 或 Routing Policy')
  }
  return db.transaction(async (tx) => {
    let issues = await validationIssues(parsed.data, tx)
    let providerVersionId: string | null = null
    let modelVersionId: string | null = null
    if (parsed.data.kind === 'routing') {
      issues = issues.filter((issue) => issue.code !== 'ROUTING_EVALUATION_MISSING')
      const [route] = await tx
        .select()
        .from(generationRoutingPolicyVersions)
        .where(eq(generationRoutingPolicyVersions.id, parsed.data.id))
        .limit(1)
      if (!route) throw new ContentServiceError('Routing Policy 版本不存在', 'NOT_FOUND')
      providerVersionId = route.primaryProviderVersionId
      modelVersionId = route.primaryModelVersionId
    } else {
      const [prompt] = await tx
        .select()
        .from(generationPromptBundleVersions)
        .where(eq(generationPromptBundleVersions.id, parsed.data.id))
        .limit(1)
      if (!prompt) throw new ContentServiceError('Prompt Bundle 版本不存在', 'NOT_FOUND')
      const candidates = await tx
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
        .orderBy(desc(generationModelVersions.activatedAt))
      const candidate = candidates.find(({ model }) =>
        model.allowedOperations.includes(prompt.operation),
      )
      if (candidate) {
        providerVersionId = candidate.provider.id
        modelVersionId = candidate.model.id
      } else {
        issues.push({
          code: 'EVALUATION_MODEL_MISSING',
          path: 'operation',
          message: '缺少适用于当前操作的已激活 Provider/模型，不能冻结评测运行身份',
        })
      }
    }
    const result = {
      status: issues.length ? 'failed' : 'passed',
      suiteVersion: 'provider-governance-config-suite.v1',
      providerVersionId,
      modelVersionId,
      configurationHash: stableGenerationHash({
        target: parsed.data,
        providerVersionId,
        modelVersionId,
        issues,
      }),
      cases: [
        {
          id: 'schema-and-variable-boundary',
          passed: !issues.some(
            (issue) =>
              issue.code.includes('PROMPT') ||
              issue.code.includes('REPAIR') ||
              issue.code.includes('SCHEMA'),
          ),
        },
        {
          id: 'provider-model-compatibility',
          passed: !issues.some(
            (issue) => issue.code.includes('PROVIDER') || issue.code.includes('MODEL'),
          ),
        },
      ],
      failures: issues,
    }
    if (parsed.data.kind === 'prompt') {
      const [prompt] = await tx
        .select()
        .from(generationPromptBundleVersions)
        .where(eq(generationPromptBundleVersions.id, parsed.data.id))
        .limit(1)
      if (!prompt) throw new ContentServiceError('Prompt Bundle 版本不存在', 'NOT_FOUND')
      await tx
        .update(generationPromptBundleVersions)
        .set({
          evaluationSuiteVersion: result.suiteVersion,
          evaluationProviderVersionId: providerVersionId,
          evaluationModelVersionId: modelVersionId,
          evaluationConfigurationHash: result.configurationHash,
          evaluationResult: result,
          evaluatedAt: new Date(),
        })
        .where(eq(generationPromptBundleVersions.id, parsed.data.id))
    } else {
      await tx
        .update(generationRoutingPolicyVersions)
        .set({
          evaluationSuiteVersion: result.suiteVersion,
          evaluationResult: result,
          evaluatedAt: new Date(),
        })
        .where(eq(generationRoutingPolicyVersions.id, parsed.data.id))
    }
    await appendAuditLog(
      auditActor(actor),
      {
        action: `generation.${parsed.data.kind}_version.evaluated`,
        targetType: `generation_${parsed.data.kind}_version`,
        targetId: parsed.data.id,
        metadata: { result: result.status, suiteVersion: result.suiteVersion, failures: issues },
      },
      tx,
    )
    return result
  })
}

async function activationState(target: GovernanceTarget, handle: DbHandle) {
  if (target.kind === 'provider') {
    const row = (
      await handle
        .select()
        .from(generationProviderVersions)
        .where(eq(generationProviderVersions.id, target.id))
        .limit(1)
    )[0]
    return row
      ? { status: row.status, validationStatus: row.validationStatus, evaluationStatus: null }
      : null
  }
  if (target.kind === 'model') {
    const row = (
      await handle
        .select()
        .from(generationModelVersions)
        .where(eq(generationModelVersions.id, target.id))
        .limit(1)
    )[0]
    return row
      ? { status: row.status, validationStatus: row.validationStatus, evaluationStatus: null }
      : null
  }
  if (target.kind === 'prompt') {
    const row = (
      await handle
        .select()
        .from(generationPromptBundleVersions)
        .where(eq(generationPromptBundleVersions.id, target.id))
        .limit(1)
    )[0]
    return row
      ? {
          status: row.status,
          validationStatus: row.validationStatus,
          evaluationStatus: row.evaluationResult?.status ?? null,
        }
      : null
  }
  if (target.kind === 'routing') {
    const row = (
      await handle
        .select()
        .from(generationRoutingPolicyVersions)
        .where(eq(generationRoutingPolicyVersions.id, target.id))
        .limit(1)
    )[0]
    return row
      ? {
          status: row.status,
          validationStatus: row.validationStatus,
          evaluationStatus: row.evaluationResult?.status ?? null,
        }
      : null
  }
  const row = (
    await handle
      .select()
      .from(generationPriceCatalogVersions)
      .where(eq(generationPriceCatalogVersions.id, target.id))
      .limit(1)
  )[0]
  return row
    ? { status: row.status, validationStatus: row.validationStatus, evaluationStatus: null }
    : null
}

async function activateRow(target: GovernanceTarget, actor: ContentActor, tx: DbTransaction) {
  const now = new Date()
  const active = {
    status: 'active' as const,
    activatedAt: now,
    activatedByAdminUserId: actor.adminUserId,
  }
  if (target.kind === 'provider') {
    const row = (
      await tx
        .select()
        .from(generationProviderVersions)
        .where(eq(generationProviderVersions.id, target.id))
        .limit(1)
    )[0]
    if (!row) throw new ContentServiceError('Provider 版本不存在', 'NOT_FOUND')
    await tx
      .update(generationProviderVersions)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(generationProviderVersions.code, row.code),
          eq(generationProviderVersions.status, 'active'),
          ne(generationProviderVersions.id, row.id),
        ),
      )
    await tx
      .update(generationProviderVersions)
      .set(active)
      .where(eq(generationProviderVersions.id, row.id))
  } else if (target.kind === 'model') {
    const row = (
      await tx
        .select()
        .from(generationModelVersions)
        .where(eq(generationModelVersions.id, target.id))
        .limit(1)
    )[0]
    if (!row) throw new ContentServiceError('模型版本不存在', 'NOT_FOUND')
    await tx
      .update(generationModelVersions)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(generationModelVersions.providerCode, row.providerCode),
          eq(generationModelVersions.modelCode, row.modelCode),
          eq(generationModelVersions.status, 'active'),
          ne(generationModelVersions.id, row.id),
        ),
      )
    await tx
      .update(generationModelVersions)
      .set(active)
      .where(eq(generationModelVersions.id, row.id))
  } else if (target.kind === 'prompt') {
    const row = (
      await tx
        .select()
        .from(generationPromptBundleVersions)
        .where(eq(generationPromptBundleVersions.id, target.id))
        .limit(1)
    )[0]
    if (!row) throw new ContentServiceError('Prompt Bundle 版本不存在', 'NOT_FOUND')
    await tx
      .update(generationPromptBundleVersions)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(generationPromptBundleVersions.code, row.code),
          eq(generationPromptBundleVersions.status, 'active'),
          ne(generationPromptBundleVersions.id, row.id),
        ),
      )
    await tx
      .update(generationPromptBundleVersions)
      .set(active)
      .where(eq(generationPromptBundleVersions.id, row.id))
  } else if (target.kind === 'routing') {
    const row = (
      await tx
        .select()
        .from(generationRoutingPolicyVersions)
        .where(eq(generationRoutingPolicyVersions.id, target.id))
        .limit(1)
    )[0]
    if (!row) throw new ContentServiceError('Routing Policy 版本不存在', 'NOT_FOUND')
    await tx
      .update(generationRoutingPolicyVersions)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(generationRoutingPolicyVersions.environment, row.environment),
          eq(generationRoutingPolicyVersions.operation, row.operation),
          eq(generationRoutingPolicyVersions.status, 'active'),
          ne(generationRoutingPolicyVersions.id, row.id),
        ),
      )
    await tx
      .update(generationRoutingPolicyVersions)
      .set(active)
      .where(eq(generationRoutingPolicyVersions.id, row.id))
  } else {
    const row = (
      await tx
        .select()
        .from(generationPriceCatalogVersions)
        .where(eq(generationPriceCatalogVersions.id, target.id))
        .limit(1)
    )[0]
    if (!row) throw new ContentServiceError('价格目录版本不存在', 'NOT_FOUND')
    await tx
      .update(generationPriceCatalogVersions)
      .set({ status: 'inactive' })
      .where(
        and(
          eq(generationPriceCatalogVersions.providerVersionId, row.providerVersionId),
          eq(generationPriceCatalogVersions.modelVersionId, row.modelVersionId),
          eq(generationPriceCatalogVersions.currency, row.currency),
          eq(generationPriceCatalogVersions.status, 'active'),
          ne(generationPriceCatalogVersions.id, row.id),
        ),
      )
    await tx
      .update(generationPriceCatalogVersions)
      .set(active)
      .where(eq(generationPriceCatalogVersions.id, row.id))
  }
}

export async function activateGovernanceVersion(rawTarget: unknown, actor: ContentActor) {
  assertWrite(actor)
  const parsed = governanceTargetSchema.safeParse(rawTarget)
  if (!parsed.success) throw validationError('治理对象标识不正确')
  return db.transaction(async (tx) => {
    const issues = await validationIssues(parsed.data, tx)
    const row = await activationState(parsed.data, tx)
    if (!row) throw new ContentServiceError('治理版本不存在', 'NOT_FOUND')
    if (row.validationStatus !== 'passed') {
      issues.unshift({
        code: 'VALIDATION_NOT_PASSED',
        path: 'validationStatus',
        message: '必须先通过当前配置校验',
      })
    }
    if (parsed.data.kind === 'prompt' && row.evaluationStatus !== 'passed') {
      issues.push({
        code: 'EVALUATION_NOT_PASSED',
        path: 'evaluationResult',
        message: 'Prompt Bundle 必须先通过固定评测',
      })
    }
    if (parsed.data.kind === 'routing' && row.evaluationStatus !== 'passed') {
      issues.push({
        code: 'EVALUATION_NOT_PASSED',
        path: 'evaluationResult',
        message: 'Routing Policy 必须先通过固定评测',
      })
    }
    if (issues.length) throw validationError('当前版本不能激活', issues)
    const wasHistorical = row.status === 'inactive'
    await activateRow(parsed.data, actor, tx)
    await appendAuditLog(
      auditActor(actor),
      {
        action: wasHistorical
          ? `generation.${parsed.data.kind}_version.rolled_back`
          : `generation.${parsed.data.kind}_version.activated`,
        targetType: `generation_${parsed.data.kind}_version`,
        targetId: parsed.data.id,
        metadata: { result: 'succeeded', previousStatus: row.status },
      },
      tx,
    )
    return {
      id: parsed.data.id,
      status: 'active' as const,
      action: wasHistorical ? ('rollback' as const) : ('activate' as const),
    }
  })
}

function sanitizedConnectionError(error: unknown): { code: string; message: string } {
  if (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
    return { code: 'TIMEOUT', message: '连接检查超时' }
  if (error instanceof TypeError)
    return { code: 'NETWORK_ERROR', message: '服务地址不可达或 TLS 校验失败' }
  return { code: 'PROVIDER_UNAVAILABLE', message: '供应商拒绝连接检查或返回不可用状态' }
}

type ProviderModelCatalogConnection = Pick<
  typeof generationProviderVersions.$inferSelect,
  'protocol' | 'baseUrl'
> & { apiKey: string }

function providerModelListRequests(
  provider: ProviderModelCatalogConnection,
  secret: string,
): Array<{ url: string; headers: Record<string, string> }> {
  const url = new URL(provider.baseUrl)
  const pathname = url.pathname.replace(/\/+$/u, '')
  url.pathname = pathname.endsWith('/chat/completions')
    ? `${pathname.slice(0, -'/chat/completions'.length)}/models`
    : pathname.endsWith('/responses')
      ? `${pathname.slice(0, -'/responses'.length)}/models`
      : pathname.endsWith('/messages')
        ? `${pathname.slice(0, -'/messages'.length)}/models`
        : pathname.endsWith('/models')
          ? pathname
          : /\/v\d+$/u.test(pathname)
            ? `${pathname}/models`
            : `${pathname}/v1/models`

  const requests: Array<{ url: string; headers: Record<string, string> }> = [
    {
      url: url.toString(),
      headers: { authorization: `Bearer ${secret}` },
    },
  ]
  if (provider.protocol === 'anthropic') {
    const nativeUrl = new URL(url)
    nativeUrl.searchParams.set('limit', '1000')
    requests.push({
      url: nativeUrl.toString(),
      headers: {
        'x-api-key': secret,
        'anthropic-version': '2023-06-01',
      },
    })
  }
  return requests
}

function modelDiscoveryHttpError(status: number): ContentServiceError {
  if (status === 401 || status === 403) {
    return validationError('API 密钥无效或无权读取模型列表，请检查后重试', [
      { code: 'MODEL_DISCOVERY_UNAUTHORIZED', path: 'apiKey', message: '供应商拒绝鉴权' },
    ])
  }
  if (status === 404 || status === 405) {
    return validationError('该模型供应商不支持自动获取模型列表，请手动填写模型 ID', [
      {
        code: 'MODEL_DISCOVERY_UNSUPPORTED',
        path: 'supplierModelIds',
        message: '供应商没有提供兼容的模型列表接口',
      },
    ])
  }
  if (status === 429) {
    return validationError('供应商请求过于频繁，请稍后重试或手动填写模型 ID')
  }
  return validationError('模型列表暂时无法获取，请稍后重试或手动填写模型 ID')
}

/**
 * The key a form check uses: the one typed in, or, while editing a saved provider with the key
 * field left empty, the provider's stored key. It never leaves the server.
 */
async function connectionApiKey(
  input: { apiKey?: string; providerVersionId?: string },
  dependencies: { secretDecryptor?: (ciphertext: string) => string },
): Promise<string> {
  if (input.apiKey) return input.apiKey
  if (!input.providerVersionId) throw validationError('请填写 API 密钥')
  const [row] = await db
    .select()
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.id, input.providerVersionId))
    .limit(1)
  const provider = assertProviderManageable(row)
  return (dependencies.secretDecryptor ?? decryptStoredProviderApiKey)(provider.encryptedApiKey)
}

/** The connection a catalog request names: a saved provider (with its stored key) or form values. */
async function resolveCatalogConnection(
  input: ProviderModelDiscoveryInput,
  dependencies: { secretDecryptor?: (ciphertext: string) => string },
): Promise<{
  provider: ProviderModelCatalogConnection
  subscriptionVendor: SubscriptionVendor | undefined
  registeredModelIds: string[]
}> {
  let provider: ProviderModelCatalogConnection
  let subscriptionVendor: SubscriptionVendor | undefined
  let registeredModelIds: string[] = []
  if (input.source === 'provider') {
    const [providerRows, modelRows] = await Promise.all([
      db
        .select({
          protocol: generationProviderVersions.protocol,
          baseUrl: generationProviderVersions.baseUrl,
          encryptedApiKey: generationProviderVersions.encryptedApiKey,
          validationSummary: generationProviderVersions.validationSummary,
          archivedAt: generationProviderVersions.archivedAt,
        })
        .from(generationProviderVersions)
        .where(eq(generationProviderVersions.id, input.providerVersionId))
        .limit(1),
      db
        .select({ supplierModelId: generationModelVersions.supplierModelId })
        .from(generationModelVersions)
        .where(eq(generationModelVersions.providerVersionId, input.providerVersionId)),
    ])
    const providerRow = providerRows[0]
    if (!providerRow) throw new ContentServiceError('模型供应商不存在', 'NOT_FOUND')
    if (providerRow.archivedAt) throw new ContentServiceError('模型供应商已删除', 'INVALID_STATE')
    provider = {
      protocol: providerRow.protocol,
      baseUrl: providerRow.baseUrl,
      apiKey: (dependencies.secretDecryptor ?? decryptStoredProviderApiKey)(
        providerRow.encryptedApiKey,
      ),
    }
    subscriptionVendor = providerSubscriptionVendor(providerRow)
    registeredModelIds = modelRows.map((model) => model.supplierModelId)
  } else {
    let baseUrl: string
    try {
      baseUrl = normalizedConnectionUrl(input.protocol, input.baseUrl)
    } catch (error) {
      throw validationError('模型供应商地址不正确', [
        { code: 'BASE_URL_INVALID', path: 'baseUrl', message: String(error) },
      ])
    }
    provider = {
      protocol: input.protocol,
      baseUrl,
      apiKey: await connectionApiKey(input, dependencies),
    }
    subscriptionVendor = input.subscriptionVendor
  }
  return { provider, subscriptionVendor, registeredModelIds }
}

export async function discoverProviderModels(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: {
    fetcher?: typeof fetch
    secretDecryptor?: (ciphertext: string) => string
  } = {},
): Promise<{ models: DiscoveredProviderModel[] }> {
  assertWrite(actor)
  const parsed = providerModelDiscoveryInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('模型列表获取参数不正确', zodIssues(parsed.error))
  const { provider, subscriptionVendor, registeredModelIds } = await resolveCatalogConnection(
    parsed.data,
    dependencies,
  )

  if (provider.protocol === 'cli-bridge') {
    const check = await inspectCliBridge(provider, dependencies.fetcher, subscriptionVendor)
    if (check.status === 'failed')
      throw validationError(check.errorMessage, [
        { code: check.errorCode, path: 'baseUrl', message: check.errorMessage },
      ])
    return {
      models: check.modelIds.map((id) => ({
        id,
        displayName: null,
        registered: registeredModelIds.includes(id),
      })),
    }
  }
  if (provider.protocol === 'mock') {
    throw validationError('Mock 服务不提供模型列表，请手动填写模型 ID')
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  try {
    let lastFailure: ContentServiceError | undefined
    for (const request of providerModelListRequests(provider, provider.apiKey)) {
      const response = await (dependencies.fetcher ?? fetch)(request.url, {
        method: 'GET',
        headers: request.headers,
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
      })
      if (!response.ok) {
        lastFailure = modelDiscoveryHttpError(response.status)
        continue
      }
      const payload = providerModelListSchema.safeParse(await response.json())
      if (!payload.success) {
        lastFailure = validationError('供应商模型列表格式无法识别，请手动填写模型 ID')
        continue
      }
      const registered = new Set(registeredModelIds)
      const seen = new Set<string>()
      const models = payload.data.data.flatMap<DiscoveredProviderModel>((model) => {
        if (seen.has(model.id)) return []
        seen.add(model.id)
        return [
          {
            id: model.id,
            displayName: model.display_name ?? null,
            registered: registered.has(model.id),
          },
        ]
      })
      if (models.length) return { models }
      lastFailure = validationError('供应商没有返回可登记的模型，请手动填写模型 ID')
    }
    throw lastFailure ?? validationError('模型列表暂时无法获取，请稍后重试或手动填写模型 ID')
  } catch (error) {
    if (error instanceof ContentServiceError) throw error
    const sanitized = sanitizedConnectionError(error)
    throw validationError(
      sanitized.code === 'TIMEOUT'
        ? '获取模型列表超时，请重试或手动填写模型 ID'
        : '模型供应商暂时不可达，请检查地址或手动填写模型 ID',
    )
  } finally {
    clearTimeout(timeout)
  }
}

const MINIMAL_CALL_TIMEOUT_MS = 30_000
const BRIDGE_MODEL_TEST_TIMEOUT_MS = 90_000

const bridgeTestFailureMessages: Record<string, string> = {
  timeout: '调用超时',
  rate_limited: '请求过于频繁，请稍后重试',
  rejected: '订阅服务拒绝了这个模型或访问令牌',
  invalid_response: '订阅服务返回的内容无法识别',
  unavailable: '订阅服务暂时不可用',
}

function minimalCallFailureMessage(result: MinimalProviderCallResult): string | null {
  if (result.outcome === 'succeeded') return null
  if (result.outcome === 'unauthorized')
    return result.officialClientOnly
      ? '该服务仅限官方客户端，请选择订阅接入'
      : 'API 密钥无效或无权访问'
  if (result.httpStatus === 404) return '供应商没有这个模型'
  if (result.httpStatus === 429) return '请求过于频繁，请稍后重试'
  return result.httpStatus ? `调用失败（HTTP ${result.httpStatus}）` : '模型供应商暂时不可达'
}

/**
 * Sends one minimal real call per model, so the operator sees which models actually answer before
 * keeping them. Nothing is recorded: it checks the connection, it does not change it.
 */
export async function testProviderModels(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: {
    fetcher?: typeof fetch
    secretDecryptor?: (ciphertext: string) => string
  } = {},
): Promise<{ results: ProviderModelTestResult[] }> {
  assertWrite(actor)
  const parsed = providerModelTestInputSchema.safeParse(rawInput)
  if (!parsed.success)
    throw validationError('请选择 1 至 10 个要测试的模型', zodIssues(parsed.error))
  const { provider } = await resolveCatalogConnection(parsed.data.connection, dependencies)
  const fetcher = dependencies.fetcher ?? fetch
  const modelIds = [...new Set(parsed.data.supplierModelIds)]

  async function test(supplierModelId: string): Promise<ProviderModelTestResult> {
    const startedAt = Date.now()
    const done = (message: string | null): ProviderModelTestResult => ({
      supplierModelId,
      status: message ? 'failed' : 'passed',
      latencyMs: Date.now() - startedAt,
      message,
    })
    if (provider.protocol === 'mock') return done(null)
    if (provider.protocol === 'cli-bridge') {
      try {
        await generateThroughCliBridge(
          {
            baseUrl: provider.baseUrl,
            apiKey: provider.apiKey,
            model: supplierModelId,
            system: 'This is a connection check. Reply with OK.',
            prompt: 'Reply with OK.',
            thinkingMode: 'default',
            timeoutMs: BRIDGE_MODEL_TEST_TIMEOUT_MS,
          },
          fetcher,
        )
        return done(null)
      } catch (error) {
        if (!(error instanceof ProviderGenerationError)) throw error
        return done(bridgeTestFailureMessages[error.category] ?? '调用失败')
      }
    }
    const result = await sendMinimalProviderCall({
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      supplierModelId,
      signal: AbortSignal.timeout(MINIMAL_CALL_TIMEOUT_MS),
      ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}),
    })
    return done(minimalCallFailureMessage(result))
  }

  // A Bridge serves one call at a time; an HTTP provider can take them together.
  if (provider.protocol === 'cli-bridge') {
    const results: ProviderModelTestResult[] = []
    for (const id of modelIds) results.push(await test(id))
    return { results }
  }
  return { results: await Promise.all(modelIds.map(test)) }
}

const PROTOCOL_CHECK_CONCURRENCY = 6

/**
 * Tries each API protocol with one minimal call per model, so the operator can see which protocols
 * the address and key actually serve. Nothing is recorded.
 */
export async function checkProviderProtocols(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: {
    fetcher?: typeof fetch
    secretDecryptor?: (ciphertext: string) => string
  } = {},
): Promise<{ results: ProviderProtocolCheckResult[] }> {
  assertWrite(actor)
  const parsed = providerProtocolCheckInputSchema.safeParse(rawInput)
  if (!parsed.success)
    throw validationError('请检查服务地址、API 密钥和模型', zodIssues(parsed.error))
  const input = parsed.data
  const apiKey = await connectionApiKey(input, dependencies)
  let modelIds = [...new Set(input.supplierModelIds)]
  if (!modelIds.length) {
    const listed = await discoverProviderModels(
      { source: 'connection', protocol: 'openai-compatible', baseUrl: input.baseUrl, apiKey },
      actor,
      dependencies,
    ).catch(() => ({ models: [] }))
    const first = listed.models[0]?.id
    if (!first) throw validationError('请先选择模型，或填写一个模型后点「检测协议」')
    modelIds = [first]
  }
  const jobs = modelIds.flatMap((supplierModelId) =>
    apiProviderProtocols.map((protocol) => ({ supplierModelId, protocol })),
  )
  const results: ProviderProtocolCheckResult[] = []
  for (let index = 0; index < jobs.length; index += PROTOCOL_CHECK_CONCURRENCY) {
    const batch = jobs.slice(index, index + PROTOCOL_CHECK_CONCURRENCY)
    results.push(
      ...(await Promise.all(
        batch.map(async ({ supplierModelId, protocol }) => {
          const startedAt = Date.now()
          let baseUrl: string
          try {
            baseUrl = normalizedConnectionUrl(protocol, input.baseUrl)
          } catch {
            return {
              supplierModelId,
              protocol,
              status: 'failed' as const,
              latencyMs: 0,
              message: '地址不适用于这个协议',
            }
          }
          const result = await sendMinimalProviderCall({
            protocol,
            baseUrl,
            apiKey,
            supplierModelId,
            signal: AbortSignal.timeout(MINIMAL_CALL_TIMEOUT_MS),
            ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}),
          })
          const message = minimalCallFailureMessage(result)
          return {
            supplierModelId,
            protocol,
            status: message ? ('failed' as const) : ('passed' as const),
            latencyMs: Date.now() - startedAt,
            message,
          }
        }),
      )),
    )
  }
  return { results }
}

/**
 * The model the minimal call uses: a registered model the upstream list names when there is one,
 * otherwise any registered model. One model is enough because client-only rules are per account.
 */
async function minimalCallModel(
  providerVersionId: string,
  listedModelIds: Set<string> | null,
): Promise<string | undefined> {
  const models = await db
    .select({ supplierModelId: generationModelVersions.supplierModelId })
    .from(generationModelVersions)
    .where(eq(generationModelVersions.providerVersionId, providerVersionId))
    .orderBy(asc(generationModelVersions.supplierModelId))
  const ids = models.map((model) => model.supplierModelId)
  return ids.find((id) => listedModelIds?.has(id)) ?? ids[0]
}

function minimalCallSummary(call: { supplierModelId: string; result: MinimalProviderCallResult }) {
  return {
    supplierModelId: call.supplierModelId,
    outcome: call.result.outcome,
    httpStatus: call.result.outcome === 'succeeded' ? null : call.result.httpStatus,
  }
}

async function probeProviderConnection({
  provider,
  subscriptionVendor,
  environment,
  chooseModel,
  dependencies,
}: {
  provider: ProviderModelCatalogConnection
  subscriptionVendor?: SubscriptionVendor
  environment?: GovernanceEnvironment
  chooseModel: (listed: Set<string> | null) => string | undefined | Promise<string | undefined>
  dependencies: { fetcher?: typeof fetch }
}) {
  const startedAt = Date.now()
  let result: {
    status: 'passed' | 'failed'
    latencyMs: number
    errorCode?: string
    errorMessage?: string
  }
  let listedModelIds: Set<string> | null = null
  let bridgeMetadata: CliBridgeMetadata | undefined
  let minimalCall: { supplierModelId: string; result: MinimalProviderCallResult } | null = null
  if (provider.protocol === 'mock') {
    result =
      environment === 'production'
        ? {
            status: 'failed',
            latencyMs: 0,
            errorCode: 'MOCK_PRODUCTION_FORBIDDEN',
            errorMessage: 'Mock 不能用于 production',
          }
        : { status: 'passed', latencyMs: 0 }
  } else if (provider.protocol === 'cli-bridge') {
    const check = await inspectCliBridge(provider, dependencies.fetcher, subscriptionVendor)
    const latencyMs = Date.now() - startedAt
    if (check.status === 'passed') {
      listedModelIds = new Set(check.modelIds)
      bridgeMetadata = check.metadata
      result = { status: 'passed', latencyMs }
    } else {
      result = { ...check, latencyMs }
    }
  } else {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    try {
      let lastStatus = 0
      let reached = false
      for (const request of providerModelListRequests(provider, provider.apiKey)) {
        const response = await (dependencies.fetcher ?? fetch)(request.url, {
          method: 'GET',
          headers: request.headers,
          signal: controller.signal,
          cache: 'no-store',
          redirect: 'error',
        })
        if (!response.ok) {
          // Anthropic tries a Bearer request first; the native header request decides.
          lastStatus = response.status
          continue
        }
        reached = true
        const payload = providerModelListSchema.safeParse(await response.json().catch(() => null))
        if (payload.success) listedModelIds = new Set(payload.data.data.map((model) => model.id))
        break
      }
      const callModel = reached ? await chooseModel(listedModelIds) : undefined
      if (callModel) {
        clearTimeout(timeout)
        minimalCall = {
          supplierModelId: callModel,
          result: await sendMinimalProviderCall({
            protocol: provider.protocol,
            baseUrl: provider.baseUrl,
            apiKey: provider.apiKey,
            supplierModelId: callModel,
            signal: AbortSignal.timeout(MINIMAL_CALL_TIMEOUT_MS),
            ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}),
          }),
        }
      }
      const latencyMs = Date.now() - startedAt
      const refused = minimalCall?.result.outcome === 'unauthorized' ? minimalCall.result : null
      result = refused
        ? refused.officialClientOnly
          ? {
              status: 'failed',
              latencyMs,
              errorCode: 'OFFICIAL_CLIENT_ONLY',
              errorMessage: '该服务仅限官方客户端，请选择订阅接入',
            }
          : {
              status: 'failed',
              latencyMs,
              errorCode: 'KEY_INVALID',
              errorMessage: 'API 密钥无效或无权访问',
            }
        : reached
          ? { status: 'passed', latencyMs }
          : lastStatus === 404 || lastStatus === 405
            ? {
                status: 'passed',
                latencyMs,
                errorCode: 'KEY_UNVERIFIED',
                errorMessage: '供应商不提供模型列表接口，地址可访问，密钥未验证',
              }
            : lastStatus === 401 || lastStatus === 403
              ? {
                  status: 'failed',
                  latencyMs,
                  errorCode: 'KEY_INVALID',
                  errorMessage: 'API 密钥无效或无权访问',
                }
              : {
                  status: 'failed',
                  latencyMs,
                  errorCode: `HTTP_${lastStatus}`,
                  errorMessage: '模型供应商暂时不可用',
                }
    } catch (error) {
      result = {
        status: 'failed',
        latencyMs: Date.now() - startedAt,
        ...sanitizedConnectionError(error),
      }
    } finally {
      clearTimeout(timeout)
    }
  }
  return { result, listedModelIds, bridgeMetadata, minimalCall }
}

export async function checkDraftProviderConnection(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: {
    fetcher?: typeof fetch
    secretDecryptor?: (ciphertext: string) => string
  } = {},
) {
  assertWrite(actor)
  const parsed = draftConnectionCheckInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('请检查服务地址、访问凭证和模型 ID')
  const input = parsed.data
  let baseUrl: string
  try {
    baseUrl = normalizedConnectionUrl(input.protocol, input.baseUrl)
    if (
      input.protocol !== 'cli-bridge' &&
      !['https:', 'http:'].includes(new URL(baseUrl).protocol)
    ) {
      throw validationError('模型供应商地址不正确')
    }
  } catch {
    throw validationError('模型供应商地址不正确')
  }
  const apiKey = await connectionApiKey(input, dependencies)
  const { result, listedModelIds, minimalCall } = await probeProviderConnection({
    provider: { protocol: input.protocol, baseUrl, apiKey },
    subscriptionVendor: input.protocol === 'cli-bridge' ? input.subscriptionVendor : undefined,
    chooseModel: (listed) =>
      input.supplierModelIds.find((id) => listed?.has(id)) ??
      input.supplierModelIds[0] ??
      listed?.values().next().value,
    dependencies,
  })
  if (
    input.protocol !== 'cli-bridge' &&
    result.status === 'passed' &&
    !result.errorCode &&
    !minimalCall
  ) {
    return {
      ...result,
      errorCode: 'KEY_UNVERIFIED',
      errorMessage: '供应商未返回模型，请填写一个模型 ID 后重试',
      modelIds: [],
    }
  }
  return {
    ...result,
    modelIds: input.protocol === 'cli-bridge' ? [...(listedModelIds ?? [])] : [],
  }
}

/**
 * Checks the address and API key by reading the provider's model list, then sends one minimal real
 * call with one registered model (ADR 0116 §10). A relay can serve the model list yet refuse every
 * call, so a 401/403 on that call fails the check. A provider without a model list endpoint passes
 * with the key marked unverified and gets no real call. When the list is readable, each registered
 * model is recorded as listed or not listed upstream.
 */
export async function checkProviderConnection(
  rawInput: unknown,
  actor: ContentActor,
  dependencies: {
    fetcher?: typeof fetch
    secretDecryptor?: (ciphertext: string) => string
  } = {},
) {
  assertWrite(actor)
  const parsed = connectionCheckInputSchema.safeParse(rawInput)
  if (!parsed.success) throw validationError('连接检查参数不正确', zodIssues(parsed.error))
  const [provider] = await db
    .select()
    .from(generationProviderVersions)
    .where(eq(generationProviderVersions.id, parsed.data.providerVersionId))
    .limit(1)
  const providerRow = assertProviderManageable(provider)
  if (!providerRow.allowedEnvironments.includes(parsed.data.environment))
    throw validationError('Provider 不允许当前环境')
  const secret = (dependencies.secretDecryptor ?? decryptStoredProviderApiKey)(
    providerRow.encryptedApiKey,
  )
  const subscriptionVendor = providerSubscriptionVendor(providerRow)
  const { result, listedModelIds, bridgeMetadata, minimalCall } = await probeProviderConnection({
    provider: { protocol: providerRow.protocol, baseUrl: providerRow.baseUrl, apiKey: secret },
    subscriptionVendor,
    environment: parsed.data.environment,
    chooseModel: (listed) => minimalCallModel(providerRow.id, listed),
    dependencies,
  })
  return db.transaction(async (tx) => {
    const [check] = await tx
      .insert(generationConnectionChecks)
      .values({
        providerVersionId: providerRow.id,
        environment: parsed.data.environment,
        status: result.status,
        latencyMs: result.latencyMs,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        checkedByAdminUserId: actor.adminUserId,
      })
      .returning()
    if (!check) throw new Error('Connection check insert did not return a row')
    const listed = listedModelIds
    if (listed) {
      const models = await tx
        .select({
          id: generationModelVersions.id,
          supplierModelId: generationModelVersions.supplierModelId,
        })
        .from(generationModelVersions)
        .where(eq(generationModelVersions.providerVersionId, providerRow.id))
      if (models.length) {
        await tx.insert(generationConnectionChecks).values(
          models.map((model) => {
            const found = listed.has(model.supplierModelId)
            return {
              providerVersionId: providerRow.id,
              modelVersionId: model.id,
              environment: parsed.data.environment,
              status: found ? ('passed' as const) : ('failed' as const),
              latencyMs: result.latencyMs,
              ...(found
                ? {}
                : {
                    errorCode: 'MODEL_NOT_LISTED',
                    errorMessage: '供应商模型列表中没有这个模型 ID',
                  }),
              checkedByAdminUserId: actor.adminUserId,
              checkedAt: check.checkedAt,
            }
          }),
        )
      }
    }
    const verifiedVendor = subscriptionVendor ?? bridgeMetadata?.engine
    await tx
      .update(generationProviderVersions)
      .set({
        validationStatus: result.status,
        validationSummary: {
          source: 'connection-check',
          environment: parsed.data.environment,
          errorCode: result.errorCode ?? null,
          ...(verifiedVendor ? { subscriptionVendor: verifiedVendor } : {}),
          ...(bridgeMetadata ? { bridge: bridgeMetadata } : {}),
          ...(minimalCall ? { minimalCall: minimalCallSummary(minimalCall) } : {}),
        },
        validatedAt: new Date(),
        validatedByAdminUserId: actor.adminUserId,
      })
      .where(eq(generationProviderVersions.id, providerRow.id))
    await appendAuditLog(
      auditActor(actor),
      {
        action: 'generation.provider_connection.checked',
        targetType: 'generation_provider_version',
        targetId: providerRow.id,
        metadata: {
          environment: parsed.data.environment,
          result: result.status,
          latencyMs: result.latencyMs,
          errorCode: result.errorCode ?? null,
          ...(listed ? { upstreamModelList: true } : {}),
          ...(minimalCall ? { minimalCall: minimalCallSummary(minimalCall) } : {}),
        },
      },
      tx,
    )
    return check
  })
}

function maskSupplierRequestId(value: string | null): string | null {
  if (!value) return null
  return value.length <= 6 ? '••••••' : `${value.slice(0, 3)}••••${value.slice(-3)}`
}

const syntaxRepairListSchema = z.array(
  z.object({
    kind: z.enum(['quote_escaped', 'closer_replaced']),
    depth: z.number().int(),
    offset: z.number().int(),
    from: z.string(),
    to: z.string(),
  }),
)

/** What the model answered and why the answer was rejected or repaired, for one call. */
export async function getProviderCallDiagnostics(callId: string, actor: ContentActor) {
  assertRead(actor)
  if (!z.uuid().safeParse(callId).success) return null
  const [row] = await db
    .select({
      metadata: generationProviderCalls.metadata,
      generationRunId: generationProviderCalls.generationRunId,
      diagnosedCallId: generationProviderCallDiagnostics.callId,
      responseText: generationProviderCallDiagnostics.responseText,
      validationErrors: generationProviderCallDiagnostics.validationErrors,
    })
    .from(generationProviderCalls)
    .leftJoin(
      generationProviderCallDiagnostics,
      eq(generationProviderCallDiagnostics.callId, generationProviderCalls.id),
    )
    .where(eq(generationProviderCalls.id, callId))
    .limit(1)
  if (!row) return null
  // The Stage keeps the output that passed validation; it belongs to the Run's last call.
  let acceptedOutput: string | null = null
  if (row.generationRunId) {
    const [[stage], [lastCall]] = await Promise.all([
      db
        .select({ status: generationRunStages.status, output: generationRunStages.output })
        .from(generationRunStages)
        .where(eq(generationRunStages.generationRunId, row.generationRunId))
        .limit(1),
      db
        .select({ id: generationProviderCalls.id })
        .from(generationProviderCalls)
        .where(eq(generationProviderCalls.generationRunId, row.generationRunId))
        .orderBy(desc(generationProviderCalls.startedAt))
        .limit(1),
    ])
    if (stage?.status === 'succeeded' && stage.output && lastCall?.id === callId) {
      acceptedOutput = JSON.stringify(stage.output, null, 2)
    }
  }
  if (!row.diagnosedCallId && !acceptedOutput) return null
  let syntaxRepairs: z.infer<typeof syntaxRepairListSchema> = []
  if (typeof row.metadata.candidateSyntaxRepairs === 'string') {
    try {
      const parsed = syntaxRepairListSchema.safeParse(
        JSON.parse(row.metadata.candidateSyntaxRepairs),
      )
      if (parsed.success) syntaxRepairs = parsed.data
    } catch {
      // Malformed diagnostics metadata is shown as no recorded repair.
    }
  }
  return {
    responseText: row.responseText,
    validationErrors: row.validationErrors ?? [],
    syntaxRepairs,
    acceptedOutput,
  }
}

export type ProviderCallDiagnosticsDto = NonNullable<
  Awaited<ReturnType<typeof getProviderCallDiagnostics>>
>

export async function listProviderCalls(rawFilter: unknown, actor: ContentActor) {
  assertRead(actor)
  const parsed = providerCallFilterSchema.safeParse(rawFilter)
  if (!parsed.success) throw validationError('Provider Call 查询条件不正确')
  const filter = parsed.data
  const predicates = [
    filter.from ? gte(generationProviderCalls.startedAt, filter.from) : undefined,
    filter.to ? lte(generationProviderCalls.startedAt, filter.to) : undefined,
    filter.provider ? ilike(generationProviderCalls.provider, `%${filter.provider}%`) : undefined,
    filter.model ? ilike(generationProviderCalls.model, `%${filter.model}%`) : undefined,
    filter.sourceType ? eq(generationProviderCalls.sourceType, filter.sourceType) : undefined,
    filter.turnId ? eq(generationProviderCalls.turnId, filter.turnId) : undefined,
    filter.operation ? eq(generationProviderCalls.operation, filter.operation) : undefined,
    filter.status ? eq(generationProviderCalls.status, filter.status) : undefined,
    filter.callId ? eq(generationProviderCalls.id, filter.callId) : undefined,
  ].filter(isDefined)
  const where = predicates.length ? and(...predicates) : undefined
  const [rows, totalRows] = await Promise.all([
    db
      .select({
        call: generationProviderCalls,
        traceStepId: agentConversationTraceSteps.id,
        traceTurnId: agentConversationTraceSteps.turnTraceId,
        providerDisplayName: generationProviderVersions.displayName,
        providerCode: generationProviderVersions.code,
        providerVersion: generationProviderVersions.version,
        modelSupplierId: generationModelVersions.supplierModelId,
        modelVersion: generationModelVersions.version,
      })
      .from(generationProviderCalls)
      .leftJoin(
        agentConversationTraceSteps,
        eq(agentConversationTraceSteps.providerCallId, generationProviderCalls.id),
      )
      .leftJoin(
        generationProviderVersions,
        eq(generationProviderVersions.id, generationProviderCalls.providerVersionId),
      )
      .leftJoin(
        generationModelVersions,
        eq(generationModelVersions.id, generationProviderCalls.modelVersionId),
      )
      .where(where)
      .orderBy(desc(generationProviderCalls.startedAt))
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize),
    db.select({ value: count() }).from(generationProviderCalls).where(where),
  ])
  // Business pages enforce their own permission again; links only hide what the actor cannot open.
  const canReadContent = hasAdminPermission(actor.role, { content: ['read'] })
  return {
    items: rows.map(({ call: row, ...related }) => {
      const traceTurnId = related.traceTurnId ?? row.turnId
      return {
        ...row,
        sourceId: row.sourceId ?? row.generationRunId ?? 'legacy-provider-call',
        supplierRequestId: maskSupplierRequestId(row.supplierRequestId),
        metadata: {},
        thinkingMode: thinkingModes.find((mode) => mode === row.metadata.thinkingMode) ?? null,
        startedAt: row.startedAt.toISOString(),
        completedAt: row.completedAt?.toISOString() ?? null,
        traceStepId: related.traceStepId,
        frozenProvider:
          row.providerVersionId && related.providerCode && related.providerVersion !== null
            ? {
                id: row.providerVersionId,
                code: related.providerCode,
                displayName: related.providerDisplayName ?? related.providerCode,
                version: related.providerVersion,
              }
            : null,
        frozenModel:
          row.modelVersionId && related.modelSupplierId && related.modelVersion !== null
            ? {
                id: row.modelVersionId,
                supplierModelId: related.modelSupplierId,
                version: related.modelVersion,
              }
            : null,
        returnHref: !canReadContent
          ? null
          : row.sourceType === 'scheme_turn' && row.conversationId
            ? `/dashboard/content-plans?${new URLSearchParams({
                conversationId: row.conversationId,
                ...(traceTurnId ? { turnId: traceTurnId } : {}),
                ...(related.traceStepId ? { stepId: related.traceStepId } : {}),
              }).toString()}`
            : '/dashboard/tasks',
      }
    }),
    total: Number(totalRows[0]?.value ?? 0),
    page: filter.page,
    pageSize: filter.pageSize,
  }
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined
}

type ModelAvailability =
  | { status: 'available' | 'unlisted' }
  | { status: 'unavailable'; reason: string }
  | null

export async function getProviderGovernanceWorkbench(
  input: { environment: GovernanceEnvironment; callFilter?: unknown; skipCalls?: boolean },
  actor: ContentActor,
) {
  assertRead(actor)
  const now = new Date()
  // The application role intentionally has a small connection limit. Keep this management read
  // sequential so one page load cannot consume ten pooled connections and starve Web/Worker work.
  const providers = await db
    .select()
    .from(generationProviderVersions)
    .orderBy(asc(generationProviderVersions.code), desc(generationProviderVersions.version))
  const models = await db
    .select()
    .from(generationModelVersions)
    .orderBy(
      asc(generationModelVersions.providerCode),
      asc(generationModelVersions.modelCode),
      desc(generationModelVersions.version),
    )
  const latestProviderVersions = providers.filter(
    (provider, index) =>
      providers.findIndex((candidate) => candidate.code === provider.code) === index,
  )
  const currentProviders = latestProviderVersions.filter((provider) => !provider.archivedAt)
  const currentProviderIds = new Set(currentProviders.map((provider) => provider.id))
  const currentModels = models.filter((model) => currentProviderIds.has(model.providerVersionId))
  const routes = await db
    .select()
    .from(generationRoutingPolicyVersions)
    .orderBy(
      asc(generationRoutingPolicyVersions.environment),
      asc(generationRoutingPolicyVersions.operation),
      desc(generationRoutingPolicyVersions.version),
    )
  const prices = await db
    .select()
    .from(generationPriceCatalogVersions)
    .orderBy(desc(generationPriceCatalogVersions.effectiveAt))
  // Saving a name, environments or models appends a provider version without touching what was
  // checked, so earlier versions on the same address and protocol keep their checks. A new key
  // still voids them through `apiKeyUpdatedAt`.
  const currentProviderByCode = new Map(
    currentProviders.map((provider) => [provider.code, provider]),
  )
  const sameConnection = new Map<string, (typeof currentProviders)[number]>()
  for (const version of providers) {
    const current = currentProviderByCode.get(version.code)
    if (current && version.protocol === current.protocol && version.baseUrl === current.baseUrl)
      sameConnection.set(version.id, current)
  }
  const modelById = new Map(models.map((model) => [model.id, model]))
  const currentModelIds = new Map(
    currentModels.map((model) => [`${model.providerVersionId}:${model.supplierModelId}`, model.id]),
  )
  const checks = sameConnection.size
    ? await db
        .selectDistinctOn([
          generationConnectionChecks.providerVersionId,
          generationConnectionChecks.modelVersionId,
        ])
        .from(generationConnectionChecks)
        .where(
          and(
            inArray(generationConnectionChecks.providerVersionId, [...sameConnection.keys()]),
            eq(generationConnectionChecks.environment, input.environment),
          ),
        )
        .orderBy(
          asc(generationConnectionChecks.providerVersionId),
          asc(generationConnectionChecks.modelVersionId),
          desc(generationConnectionChecks.checkedAt),
        )
    : []
  checks.sort((a, b) => b.checkedAt.getTime() - a.checkedAt.getTime())
  const providerChecks = new Map<string, (typeof checks)[number]>()
  const legacyProviderChecks = new Map<string, (typeof checks)[number]>()
  const modelChecks = new Map<string, (typeof checks)[number]>()
  for (const check of checks) {
    const provider = sameConnection.get(check.providerVersionId)
    if (!provider || check.checkedAt < provider.apiKeyUpdatedAt) continue
    if (check.modelVersionId === null) {
      if (!providerChecks.has(provider.id)) providerChecks.set(provider.id, check)
      continue
    }
    const checkedModel = modelById.get(check.modelVersionId)
    const modelId = checkedModel
      ? currentModelIds.get(`${provider.id}:${checkedModel.supplierModelId}`)
      : undefined
    if (!modelId) continue
    if (!modelChecks.has(modelId)) modelChecks.set(modelId, check)
    // Use the service check when present, with the most recent legacy model check as a fallback.
    if (!legacyProviderChecks.has(provider.id)) legacyProviderChecks.set(provider.id, check)
  }
  for (const [providerId, check] of legacyProviderChecks) {
    if (!providerChecks.has(providerId)) providerChecks.set(providerId, check)
  }
  const calls = input.skipCalls
    ? { items: [], total: 0, page: 1, pageSize: 25 }
    : await listProviderCalls(input.callFilter ?? {}, actor)
  // Configuration records are the model service slice of the audit log, read through the same
  // query as the audit page; roles without audit.read keep no separate path to these records.
  const canReadAudit = hasAdminPermission(actor.role, { audit: ['read'] })
  const changes = canReadAudit
    ? (
        await listAuditLogs({ domain: 'model_service' }, actor, {
          includeMetadata: true,
          pageSize: 100,
        })
      ).items
    : []
  const selectableSchemeModels = await listSelectableSchemeTurnModels(input.environment, actor)
  const blockers =
    selectableSchemeModels.length > 0
      ? []
      : [
          {
            code: 'SCHEME_MODEL_POOL_EMPTY',
            path: 'models',
            message: `${input.environment} 没有已激活且支持方案对话的模型`,
          },
        ]
  return {
    environment: input.environment,
    canWrite:
      actor.role === 'admin' && hasAdminPermission(actor.role, { generationConfig: ['write'] }),
    providers: currentProviders.map(
      ({
        encryptedApiKey: _encryptedApiKey,
        apiKeyUpdatedAt,
        apiKeyEncryptionVersion: _apiKeyEncryptionVersion,
        archivedAt: _archivedAt,
        archivedByAdminUserId: _archivedByAdminUserId,
        ...provider
      }) => ({
        ...provider,
        displayName: providerConnectionDisplayName(provider),
        subscriptionVendor: providerSubscriptionVendor(provider),
        bridgeMetadata: cliBridgeMetadataSchema.safeParse(provider.validationSummary?.bridge).data,
        apiKeyConfigured: true,
        apiKeyUpdatedAt: apiKeyUpdatedAt.toISOString(),
        apiKeyStatusObservedAt: now.toISOString(),
        createdAt: provider.createdAt.toISOString(),
        activatedAt: provider.activatedAt?.toISOString() ?? null,
        validatedAt: provider.validatedAt?.toISOString() ?? null,
        latestConnection: (() => {
          const check = providerChecks.get(provider.id)
          return check ? { ...check, checkedAt: check.checkedAt.toISOString() } : null
        })(),
      }),
    ),
    models: currentModels.map((row) => {
      const serviceCheck = providerChecks.get(row.providerVersionId)
      const modelCheck = modelChecks.get(row.id)
      let availability: ModelAvailability = null
      if (serviceCheck?.status === 'failed') {
        availability = {
          status: 'unavailable',
          reason: serviceCheck.errorMessage ?? '供应商连接失败',
        }
      } else if (
        serviceCheck &&
        modelCheck &&
        (serviceCheck.modelVersionId !== null ||
          serviceCheck.checkedAt.getTime() === modelCheck.checkedAt.getTime())
      ) {
        if (modelCheck.status === 'passed') availability = { status: 'available' }
        else if (modelCheck.errorCode === 'MODEL_NOT_LISTED') availability = { status: 'unlisted' }
      }
      return {
        ...row,
        availability,
        createdAt: row.createdAt.toISOString(),
        activatedAt: row.activatedAt?.toISOString() ?? null,
        validatedAt: row.validatedAt?.toISOString() ?? null,
      }
    }),
    routes: routes.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      activatedAt: row.activatedAt?.toISOString() ?? null,
      evaluatedAt: row.evaluatedAt?.toISOString() ?? null,
    })),
    prices: prices.map((row) => ({
      ...row,
      currentModelVersionId: (() => {
        const model = models.find((item) => item.id === row.modelVersionId)
        return (
          currentModels.find(
            (item) =>
              item.modelCode === model?.modelCode && item.providerCode === model?.providerCode,
          )?.id ?? null
        )
      })(),
      createdAt: row.createdAt.toISOString(),
      activatedAt: row.activatedAt?.toISOString() ?? null,
      effectiveAt: row.effectiveAt.toISOString(),
    })),
    calls,
    canReadAudit,
    changes: collapseModelRemovalChanges(changes).map((row) => ({
      ...row,
      metadata: row.metadata ?? {},
    })),
    readiness: { ready: blockers.length === 0, blockers },
  }
}

export type ProviderGovernanceWorkbenchDto = Awaited<
  ReturnType<typeof getProviderGovernanceWorkbench>
>
