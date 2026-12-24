import { z } from 'zod'
import { subscriptionVendorSchema } from './subscription-vendors'
import { thinkingModes } from './thinking-modes'

export const governanceEnvironmentSchema = z.enum(['local', 'test', 'staging', 'production'])
export type GovernanceEnvironment = z.infer<typeof governanceEnvironmentSchema>

export const governanceOperationSchema = z.enum(['scheme_chat', 'content_generation'])
export type GovernanceOperation = z.infer<typeof governanceOperationSchema>

export const providerProtocolSchema = z.enum([
  'openai-compatible',
  'openai-responses',
  'anthropic',
  'cli-bridge',
  'mock',
])

const codeSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, '必须使用小写 kebab-case')
const environmentsSchema = z.array(governanceEnvironmentSchema).min(1).max(4)
const operationsSchema = z.array(governanceOperationSchema).min(1).max(2)
const supplierModelIdSchema = z.string().trim().min(1).max(240)
const providerApiKeySchema = z
  .string()
  .trim()
  .min(8, 'API Key 至少需要 8 个字符')
  .max(4_096, 'API Key 长度不能超过 4096 个字符')
const supplierModelIdsSchema = z
  .array(supplierModelIdSchema)
  .min(1, '至少填写一个模型 ID')
  .max(100, '一次最多登记 100 个模型 ID')
  .superRefine((values, context) => {
    const seen = new Set<string>()
    values.forEach((value, index) => {
      if (seen.has(value)) {
        context.addIssue({
          code: 'custom',
          path: [index],
          message: '模型 ID 不能重复',
        })
      }
      seen.add(value)
    })
  })

/** The Worker holds at most 32 tasks at once, so a higher limit would never apply. */
export const MAX_PROVIDER_CONCURRENT_CALLS = 32
export const DEFAULT_PROVIDER_CONCURRENT_CALLS = 4
/** Matches the Bridge's own default; calls above its limit spend their timeout in its queue. */
export const DEFAULT_SUBSCRIPTION_CONCURRENT_CALLS = 1
const maxConcurrentCallsSchema = z.number().int().min(1).max(MAX_PROVIDER_CONCURRENT_CALLS)

const modelServiceFields = {
  displayName: z.string().trim().min(1).max(120),
  baseUrl: z.string().url().max(2_000),
  apiKey: providerApiKeySchema,
  allowedEnvironments: environmentsSchema,
  maxConcurrentCalls: maxConcurrentCallsSchema.default(DEFAULT_PROVIDER_CONCURRENT_CALLS),
  supplierModelIds: supplierModelIdsSchema,
}
export const modelServiceInputSchema = z.discriminatedUnion('protocol', [
  z.strictObject({
    ...modelServiceFields,
    protocol: providerProtocolSchema.exclude(['cli-bridge']),
  }),
  z.strictObject({
    ...modelServiceFields,
    protocol: z.literal('cli-bridge'),
    subscriptionVendor: subscriptionVendorSchema,
    maxConcurrentCalls: maxConcurrentCallsSchema.default(DEFAULT_SUBSCRIPTION_CONCURRENT_CALLS),
  }),
])
export type ModelServiceInput = z.infer<typeof modelServiceInputSchema>

/** A provider's connection fields, as `replaceProviderSettings` appends them in a new version. */
export type ProviderSettingsUpdate = Omit<
  ModelServiceUpdate,
  'addSupplierModelIds' | 'removeModelVersionIds'
>

export const providerAvailabilityUpdateSchema = z.strictObject({
  providerVersionId: z.uuid(),
  enabled: z.boolean(),
})
export type ProviderAvailabilityUpdate = z.infer<typeof providerAvailabilityUpdateSchema>

export const providerArchiveSchema = z.strictObject({
  providerVersionId: z.uuid(),
})
export type ProviderArchive = z.infer<typeof providerArchiveSchema>

export const providerModelRemovalSchema = z.strictObject({
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
})

export const providerModelThinkingSchema = z.strictObject({
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
  thinkingMode: z.enum(thinkingModes),
})

export const providerModelDiscoveryInputSchema = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('connection'),
    protocol: providerProtocolSchema,
    baseUrl: z.string().url().max(2_000),
    /** Left out while editing a saved provider to keep using its stored key. */
    apiKey: providerApiKeySchema.optional(),
    providerVersionId: z.uuid().optional(),
    subscriptionVendor: subscriptionVendorSchema.optional(),
  }),
  z.strictObject({
    source: z.literal('provider'),
    providerVersionId: z.uuid(),
  }),
])
export type ProviderModelDiscoveryInput = z.infer<typeof providerModelDiscoveryInputSchema>

/** One real minimal call per model; a subscription Bridge runs them one after another. */
export const providerModelTestInputSchema = z.strictObject({
  connection: providerModelDiscoveryInputSchema,
  supplierModelIds: z.array(supplierModelIdSchema).min(1).max(10),
})

/** Protocols an API provider may speak; the protocol check tries each of them. */
export const apiProviderProtocols = ['openai-compatible', 'openai-responses', 'anthropic'] as const
export type ApiProviderProtocol = (typeof apiProviderProtocols)[number]

/**
 * One minimal call per model and API protocol, at most 30 calls. The models come from the form;
 * with none, the check picks one from the provider's model list.
 */
export const providerProtocolCheckInputSchema = z.strictObject({
  baseUrl: z.string().url().max(2_000),
  apiKey: providerApiKeySchema.optional(),
  providerVersionId: z.uuid().optional(),
  supplierModelIds: z.array(supplierModelIdSchema).max(10),
})

export type ProviderProtocolCheckResult = {
  supplierModelId: string
  protocol: ApiProviderProtocol
  status: 'passed' | 'failed'
  latencyMs: number
  message: string | null
}

/**
 * Saves the whole drawer at once: connection, key (left out keeps the stored one), environments and
 * the model checklist. The access type cannot change; that needs a new provider.
 */
export const modelServiceUpdateSchema = z.strictObject({
  providerVersionId: z.uuid(),
  displayName: z.string().trim().min(1).max(120),
  protocol: providerProtocolSchema,
  baseUrl: z.string().url().max(2_000),
  apiKey: providerApiKeySchema.optional(),
  allowedEnvironments: environmentsSchema,
  /** Absent keeps the current limit. */
  maxConcurrentCalls: maxConcurrentCallsSchema.optional(),
  addSupplierModelIds: z.array(supplierModelIdSchema).max(100),
  removeModelVersionIds: z.array(z.uuid()).max(100),
})
export type ModelServiceUpdate = z.infer<typeof modelServiceUpdateSchema>

export type ProviderModelTestResult = {
  supplierModelId: string
  status: 'passed' | 'failed'
  latencyMs: number
  message: string | null
}

export type DiscoveredProviderModel = {
  id: string
  displayName: string | null
  registered: boolean
}

export const providerVersionInputSchema = z.strictObject({
  code: codeSchema,
  displayName: z.string().trim().min(1).max(120),
  protocol: providerProtocolSchema,
  baseUrl: z.string().url().max(2_000),
  allowedEnvironments: environmentsSchema,
  capabilities: z.strictObject({
    structuredOutput: z.boolean(),
    toolCalling: z.boolean(),
    streaming: z.boolean(),
    cacheTokenCategories: z.boolean(),
    operations: operationsSchema,
  }),
  apiKey: providerApiKeySchema,
})
export type ProviderVersionInput = z.infer<typeof providerVersionInputSchema>

export const modelVersionInputSchema = z.strictObject({
  providerVersionId: z.uuid(),
  modelCode: codeSchema,
  supplierModelId: supplierModelIdSchema,
  displayName: z.string().trim().min(1).max(120),
  contextWindowTokens: z.number().int().positive().max(10_000_000),
  maxOutputTokens: z.number().int().positive().max(1_000_000),
  thinkingMode: z.enum(thinkingModes).default('default'),
  capabilities: z.strictObject({
    structuredOutput: z.boolean(),
    toolCalling: z.boolean(),
    streaming: z.boolean(),
    cacheReadTokens: z.boolean(),
    cacheWriteTokens: z.boolean(),
  }),
  allowedOperations: operationsSchema,
  allowedEnvironments: environmentsSchema,
  disabledReason: z.string().trim().min(1).max(500).optional(),
})
export type ModelVersionInput = z.infer<typeof modelVersionInputSchema>

export const promptBundleVersionInputSchema = z.strictObject({
  code: codeSchema,
  operation: governanceOperationSchema,
  taskPromptTemplate: z.string().trim().min(1).max(40_000),
  repairPromptTemplate: z.string().trim().min(1).max(20_000),
  variableAllowlist: z.array(z.string().trim().min(1).max(120)).min(1).max(80),
  repairVariableAllowlist: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  inputSchemaVersion: z.string().trim().min(1).max(120),
  outputSchemaVersion: z.string().trim().min(1).max(120),
  maxRepairAttempts: z.number().int().min(0).max(1),
})
export type PromptBundleVersionInput = z.infer<typeof promptBundleVersionInputSchema>

export const routingCandidateSchema = z.strictObject({
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
  order: z.number().int().positive().max(8),
  fallbackOn: z
    .array(z.enum(['timeout', 'rate_limit', 'provider_unavailable']))
    .min(1)
    .max(3),
})

export const routingPolicyVersionInputSchema = z.strictObject({
  code: codeSchema,
  environment: governanceEnvironmentSchema,
  operation: governanceOperationSchema,
  primaryProviderVersionId: z.uuid(),
  primaryModelVersionId: z.uuid(),
  promptBundleVersionId: z.uuid(),
  temperatureBasisPoints: z.number().int().min(0).max(20000).nullable(),
  timeoutMs: z.number().int().min(1_000).max(120_000),
  maxOutputTokens: z.number().int().positive().max(1_000_000),
  maxRequests: z.number().int().min(1).max(8),
  candidates: z.array(routingCandidateSchema).max(7),
})
export type RoutingPolicyVersionInput = z.infer<typeof routingPolicyVersionInputSchema>

const nullableNonnegativeMicros = z.number().int().nonnegative().nullable()

export const priceCatalogVersionInputSchema = z.strictObject({
  code: codeSchema,
  providerVersionId: z.uuid(),
  modelVersionId: z.uuid(),
  currency: z
    .string()
    .trim()
    .length(3)
    .transform((value) => value.toUpperCase()),
  unitTokens: z.number().int().positive().max(1_000_000_000).default(1_000_000),
  inputCostMicros: nullableNonnegativeMicros,
  outputCostMicros: nullableNonnegativeMicros,
  cacheReadCostMicros: nullableNonnegativeMicros,
  cacheWriteCostMicros: nullableNonnegativeMicros,
  effectiveAt: z.coerce.date(),
  source: z.string().trim().min(1).max(1_000),
})
export type PriceCatalogVersionInput = z.infer<typeof priceCatalogVersionInputSchema>

export const governanceTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('provider'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('model'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('prompt'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('routing'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('price'), id: z.uuid() }),
])
export type GovernanceTarget = z.infer<typeof governanceTargetSchema>

export const connectionCheckInputSchema = z.strictObject({
  providerVersionId: z.uuid(),
  environment: governanceEnvironmentSchema,
})

const draftConnectionFields = {
  baseUrl: modelServiceFields.baseUrl,
  apiKey: modelServiceFields.apiKey.optional(),
  providerVersionId: z.uuid().optional(),
  supplierModelIds: z.array(supplierModelIdSchema).max(100),
}

export const draftConnectionCheckInputSchema = z.discriminatedUnion('protocol', [
  z.strictObject({
    ...draftConnectionFields,
    protocol: providerProtocolSchema.exclude(['cli-bridge', 'mock']),
  }),
  z.strictObject({
    ...draftConnectionFields,
    protocol: z.literal('cli-bridge'),
    subscriptionVendor: subscriptionVendorSchema,
  }),
])

export const providerCallFilterSchema = z
  .strictObject({
    from: z.coerce.date({ error: '请输入有效的开始时间' }).optional(),
    to: z.coerce.date({ error: '请输入有效的结束时间' }).optional(),
    provider: z.string().trim().max(80, '供应商条件不能超过 80 个字符').optional(),
    model: z.string().trim().max(160, '模型条件不能超过 160 个字符').optional(),
    sourceType: z.enum(['scheme_turn', 'generation_run']).optional(),
    turnId: z.string().trim().min(1).max(160, '对话轮次 ID 不能超过 160 个字符').optional(),
    operation: z.string().trim().max(120, '操作条件不能超过 120 个字符').optional(),
    status: z.enum(['running', 'succeeded', 'failed', 'unknown', 'cancelled']).optional(),
    callId: z.uuid().optional(),
    page: z.number().int().positive().default(1),
    pageSize: z.number().int().min(1).max(100).default(25),
  })
  .refine((filter) => !filter.from || !filter.to || filter.from <= filter.to, {
    message: '开始时间不能晚于结束时间',
    path: ['from'],
  })

export function normalizeProviderBaseUrl(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Provider 服务地址不能包含凭证、查询参数或片段')
  }
  url.pathname = url.pathname.replace(/\/+$/u, '') || '/'
  return url.toString().replace(/\/$/u, '')
}

export function templateVariables(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/gu)].map((match) => match[1] ?? '')
}
