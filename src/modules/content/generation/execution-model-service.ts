import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { generationModelVersions, generationProviderVersions } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import {
  type ExplicitContentModelSelection,
  explicitContentModelSelectionSchema,
} from './execution-model-contracts'
import { decryptProviderApiKey } from './provider-secret'
import {
  providerConnectionDisplayName,
  providerSubscriptionVendor,
  type SubscriptionVendor,
} from './subscription-vendors'

export type SelectableContentModel = {
  modelVersionId: string
  providerVersionId: string
  providerDisplayName: string
  subscriptionVendor?: SubscriptionVendor
  modelDisplayName: string
  providerCode: string
  supplierModelId: string
  protocol: 'openai-compatible' | 'openai-responses' | 'anthropic' | 'cli-bridge' | 'mock'
  modelVersion: number
}

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容生成模型', 'INSUFFICIENT_PERMISSION')
  }
}

function isSelectable(
  row: {
    provider: typeof generationProviderVersions.$inferSelect
    model: typeof generationModelVersions.$inferSelect
  },
  environment: ReturnType<typeof getServerEnvironment>,
) {
  if (row.provider.protocol !== 'mock') {
    try {
      decryptProviderApiKey(row.provider.encryptedApiKey)
    } catch {
      return false
    }
  }
  return (
    (row.provider.protocol !== 'mock' ||
      (environment.APP_ENV !== 'production' && environment.CONTENT_GENERATION_MOCK)) &&
    row.provider.status === 'active' &&
    !row.provider.archivedAt &&
    row.provider.validationStatus === 'passed' &&
    row.provider.allowedEnvironments.includes(environment.APP_ENV) &&
    row.provider.capabilities.structuredOutput &&
    row.provider.capabilities.operations.includes('content_generation') &&
    row.model.status === 'active' &&
    row.model.validationStatus === 'passed' &&
    !row.model.disabledReason &&
    row.model.allowedEnvironments.includes(environment.APP_ENV) &&
    row.model.capabilities.structuredOutput &&
    row.model.allowedOperations.includes('content_generation')
  )
}

async function selectableRows(handle: DbHandle = db) {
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
  const environment = getServerEnvironment()
  return rows.filter((row) => isSelectable(row, environment))
}

export async function listSelectableContentModels(
  actor: ContentActor,
): Promise<SelectableContentModel[]> {
  assertRead(actor)
  return (await selectableRows()).map(({ provider, model }) => ({
    modelVersionId: model.id,
    providerVersionId: provider.id,
    providerDisplayName: providerConnectionDisplayName(provider),
    subscriptionVendor: providerSubscriptionVendor(provider),
    modelDisplayName: model.displayName,
    providerCode: provider.code,
    supplierModelId: model.supplierModelId,
    protocol: provider.protocol,
    modelVersion: model.version,
  }))
}

/**
 * Words are generated independently from near-identical prompts; deterministic decoding makes them
 * converge on one story, so content generation keeps moderate sampling. Reasoning models may ignore
 * it, which is why the per-word creation card carries the variety.
 */
const CONTENT_GENERATION_TEMPERATURE = 0.7

export async function resolveExplicitContentModelSelection(
  rawModelVersionId: unknown,
  handle: DbHandle = db,
): Promise<ExplicitContentModelSelection> {
  const modelVersionId = z.uuid().safeParse(rawModelVersionId)
  if (!modelVersionId.success) {
    throw new ContentServiceError('生产模型版本标识不正确', 'VALIDATION_FAILED')
  }
  const row = (await selectableRows(handle)).find(({ model }) => model.id === modelVersionId.data)
  if (!row) {
    throw new ContentServiceError('所选模型当前不能执行内容生产', 'INVALID_STATE')
  }
  return explicitContentModelSelectionSchema.parse({
    providerVersionId: row.provider.id,
    modelVersionId: row.model.id,
    provider: row.provider.code,
    model: row.model.supplierModelId,
    protocol: row.provider.protocol,
    temperature: CONTENT_GENERATION_TEMPERATURE,
    timeoutMs: 300_000,
    maxOutputTokens: row.model.maxOutputTokens,
    ...(row.model.thinkingMode === 'default' ? {} : { thinking: row.model.thinkingMode }),
  })
}
