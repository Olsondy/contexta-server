import { sql } from 'drizzle-orm'
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { AgentPromptPackOperations } from '@/modules/content/generation/agent-configuration-contracts'
import type { ThinkingMode } from '@/modules/content/generation/thinking-modes'
import { adminUsers } from './auth'

export const generationEnvironment = pgEnum('generation_environment', [
  'local',
  'test',
  'staging',
  'production',
])

export const generationGovernanceVersionStatus = pgEnum('generation_governance_version_status', [
  'draft',
  'active',
  'inactive',
])

export const generationPromptPurpose = pgEnum('generation_prompt_purpose', [
  'agent_interaction',
  'content_stage',
])

export const generationProviderProtocol = pgEnum('generation_provider_protocol', [
  'openai-compatible',
  'openai-responses',
  'anthropic',
  'cli-bridge',
  'mock',
])

export const generationGovernanceValidationStatus = pgEnum(
  'generation_governance_validation_status',
  ['pending', 'passed', 'failed', 'stale'],
)

export const generationConnectionCheckStatus = pgEnum('generation_connection_check_status', [
  'passed',
  'failed',
])

export const generationProviderCallSourceType = pgEnum('generation_provider_call_source_type', [
  'scheme_turn',
  'generation_run',
])

export type GenerationProviderCapabilities = {
  structuredOutput: boolean
  toolCalling: boolean
  streaming: boolean
  cacheTokenCategories: boolean
  operations: string[]
}

export type GenerationModelCapabilities = {
  structuredOutput: boolean
  toolCalling: boolean
  streaming: boolean
  cacheReadTokens: boolean
  cacheWriteTokens: boolean
}

export type GenerationRoutingCandidate = {
  providerVersionId: string
  modelVersionId: string
  order: number
  fallbackOn: Array<'timeout' | 'rate_limit' | 'provider_unavailable'>
}

export const generationProviderVersions = pgTable(
  'generation_provider_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('draft'),
    displayName: text('display_name').notNull(),
    protocol: generationProviderProtocol('protocol').notNull(),
    baseUrl: text('base_url').notNull(),
    allowedEnvironments: jsonb('allowed_environments').$type<string[]>().notNull(),
    capabilities: jsonb('capabilities').$type<GenerationProviderCapabilities>().notNull(),
    maxConcurrentCalls: integer('max_concurrent_calls').notNull().default(4),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    apiKeyHint: text('api_key_hint').notNull(),
    apiKeyEncryptionVersion: integer('api_key_encryption_version').notNull().default(1),
    apiKeyUpdatedAt: timestamp('api_key_updated_at', { withTimezone: true }).notNull().defaultNow(),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>(),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    validatedByAdminUserId: text('validated_by_admin_user_id').references(() => adminUsers.id),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedByAdminUserId: text('archived_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_provider_versions_code_version_idx').on(table.code, table.version),
    uniqueIndex('generation_provider_versions_one_active_idx')
      .on(table.code)
      .where(sql`${table.status} = 'active'`),
    index('generation_provider_versions_status_created_idx').on(table.status, table.createdAt),
    check('generation_provider_versions_positive_version', sql`${table.version} > 0`),
    check(
      'generation_provider_versions_max_concurrent_calls',
      sql`${table.maxConcurrentCalls} between 1 and 32`,
    ),
    check(
      'generation_provider_versions_api_key_hint_length',
      sql`length(${table.apiKeyHint}) <= 4`,
    ),
    check(
      'generation_provider_versions_api_key_encryption_version',
      sql`${table.apiKeyEncryptionVersion} = 1`,
    ),
  ],
)

export const generationModelVersions = pgTable(
  'generation_model_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerCode: text('provider_code').notNull(),
    modelCode: text('model_code').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('draft'),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => generationProviderVersions.id),
    supplierModelId: text('supplier_model_id').notNull(),
    displayName: text('display_name').notNull(),
    contextWindowTokens: integer('context_window_tokens').notNull(),
    maxOutputTokens: integer('max_output_tokens').notNull(),
    /** `default` leaves thinking to the model; `disabled` asks for an answer without it. */
    thinkingMode: text('thinking_mode').$type<ThinkingMode>().notNull().default('default'),
    capabilities: jsonb('capabilities').$type<GenerationModelCapabilities>().notNull(),
    allowedOperations: jsonb('allowed_operations').$type<string[]>().notNull(),
    allowedEnvironments: jsonb('allowed_environments').$type<string[]>().notNull(),
    disabledReason: text('disabled_reason'),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>(),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    validatedByAdminUserId: text('validated_by_admin_user_id').references(() => adminUsers.id),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_model_versions_code_version_idx').on(
      table.providerCode,
      table.modelCode,
      table.version,
    ),
    uniqueIndex('generation_model_versions_supplier_version_idx').on(
      table.providerVersionId,
      table.supplierModelId,
      table.version,
    ),
    uniqueIndex('generation_model_versions_one_active_idx')
      .on(table.providerCode, table.modelCode)
      .where(sql`${table.status} = 'active'`),
    index('generation_model_versions_provider_status_idx').on(
      table.providerVersionId,
      table.status,
    ),
    check('generation_model_versions_positive_version', sql`${table.version} > 0`),
    check(
      'generation_model_versions_thinking_mode',
      sql`${table.thinkingMode} in ('default', 'disabled', 'low', 'medium', 'high')`,
    ),
    check(
      'generation_model_versions_token_limits',
      sql`${table.contextWindowTokens} > 0 and ${table.maxOutputTokens} > 0 and ${table.maxOutputTokens} <= ${table.contextWindowTokens}`,
    ),
  ],
)

export const generationPromptBundleVersions = pgTable(
  'generation_prompt_bundle_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    purpose: generationPromptPurpose('purpose').notNull().default('content_stage'),
    operation: text('operation').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('draft'),
    systemPolicyVersion: text('system_policy_version').notNull(),
    applicationVersion: text('application_version').notNull(),
    systemPolicySafetySummary: text('system_policy_safety_summary').notNull(),
    taskPromptTemplate: text('task_prompt_template').notNull(),
    repairPromptTemplate: text('repair_prompt_template').notNull(),
    variableAllowlist: jsonb('variable_allowlist').$type<string[]>().notNull(),
    repairVariableAllowlist: jsonb('repair_variable_allowlist').$type<string[]>().notNull(),
    inputSchemaVersion: text('input_schema_version').notNull(),
    outputSchemaVersion: text('output_schema_version').notNull(),
    operationPrompts: jsonb('operation_prompts').$type<AgentPromptPackOperations>(),
    maxRepairAttempts: integer('max_repair_attempts').notNull().default(1),
    renderedPromptHash: text('rendered_prompt_hash').notNull(),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>(),
    evaluationSuiteVersion: text('evaluation_suite_version'),
    evaluationProviderVersionId: uuid('evaluation_provider_version_id').references(
      () => generationProviderVersions.id,
    ),
    evaluationModelVersionId: uuid('evaluation_model_version_id').references(
      () => generationModelVersions.id,
    ),
    evaluationConfigurationHash: text('evaluation_configuration_hash'),
    evaluationResult: jsonb('evaluation_result').$type<Record<string, unknown>>(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_prompt_bundle_versions_code_version_idx').on(table.code, table.version),
    uniqueIndex('generation_prompt_bundle_versions_one_active_idx')
      .on(table.code)
      .where(sql`${table.status} = 'active'`),
    index('generation_prompt_bundle_versions_operation_status_idx').on(
      table.operation,
      table.status,
    ),
    check('generation_prompt_bundle_versions_positive_version', sql`${table.version} > 0`),
    check(
      'generation_prompt_bundle_versions_repair_range',
      sql`${table.maxRepairAttempts} between 0 and 1`,
    ),
  ],
)

export const generationRoutingPolicyVersions = pgTable(
  'generation_routing_policy_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    environment: generationEnvironment('environment').notNull(),
    operation: text('operation').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('draft'),
    primaryProviderVersionId: uuid('primary_provider_version_id')
      .notNull()
      .references(() => generationProviderVersions.id),
    primaryModelVersionId: uuid('primary_model_version_id')
      .notNull()
      .references(() => generationModelVersions.id),
    promptBundleVersionId: uuid('prompt_bundle_version_id')
      .notNull()
      .references(() => generationPromptBundleVersions.id),
    temperatureBasisPoints: integer('temperature_basis_points'),
    timeoutMs: integer('timeout_ms').notNull(),
    maxOutputTokens: integer('max_output_tokens').notNull(),
    maxRequests: integer('max_requests').notNull(),
    candidates: jsonb('candidates').$type<GenerationRoutingCandidate[]>().notNull().default([]),
    configurationHash: text('configuration_hash').notNull(),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>(),
    evaluationSuiteVersion: text('evaluation_suite_version'),
    evaluationResult: jsonb('evaluation_result').$type<Record<string, unknown>>(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_routing_policy_versions_code_version_idx').on(
      table.code,
      table.version,
    ),
    uniqueIndex('generation_routing_policy_versions_one_active_idx')
      .on(table.environment, table.operation)
      .where(sql`${table.status} = 'active'`),
    index('generation_routing_policy_versions_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
    check('generation_routing_policy_versions_positive_version', sql`${table.version} > 0`),
    check(
      'generation_routing_policy_versions_limits',
      sql`${table.timeoutMs} between 1000 and 120000 and ${table.maxOutputTokens} > 0 and ${table.maxRequests} between 1 and 8`,
    ),
  ],
)

export const generationPriceCatalogVersions = pgTable(
  'generation_price_catalog_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('draft'),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => generationProviderVersions.id),
    modelVersionId: uuid('model_version_id')
      .notNull()
      .references(() => generationModelVersions.id),
    currency: text('currency').notNull(),
    unitTokens: integer('unit_tokens').notNull().default(1_000_000),
    inputCostMicros: bigint('input_cost_micros', { mode: 'number' }),
    outputCostMicros: bigint('output_cost_micros', { mode: 'number' }),
    cacheReadCostMicros: bigint('cache_read_cost_micros', { mode: 'number' }),
    cacheWriteCostMicros: bigint('cache_write_cost_micros', { mode: 'number' }),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    source: text('source').notNull(),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('generation_price_catalog_versions_code_version_idx').on(table.code, table.version),
    uniqueIndex('generation_price_catalog_versions_one_active_idx')
      .on(table.providerVersionId, table.modelVersionId, table.currency)
      .where(sql`${table.status} = 'active'`),
    index('generation_price_catalog_versions_effective_idx').on(
      table.modelVersionId,
      table.effectiveAt,
    ),
    check('generation_price_catalog_versions_positive_version', sql`${table.version} > 0`),
    check('generation_price_catalog_versions_unit_tokens', sql`${table.unitTokens} > 0`),
  ],
)

export const generationConnectionChecks = pgTable(
  'generation_connection_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => generationProviderVersions.id),
    modelVersionId: uuid('model_version_id').references(() => generationModelVersions.id),
    environment: generationEnvironment('environment').notNull(),
    status: generationConnectionCheckStatus('status').notNull(),
    latencyMs: integer('latency_ms'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    checkedByAdminUserId: text('checked_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('generation_connection_checks_provider_checked_idx').on(
      table.providerVersionId,
      table.checkedAt,
    ),
    check(
      'generation_connection_checks_latency',
      sql`${table.latencyMs} is null or ${table.latencyMs} >= 0`,
    ),
  ],
)
