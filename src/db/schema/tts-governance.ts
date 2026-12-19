import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import { adminUsers } from './auth'
import {
  generationConnectionCheckStatus,
  generationEnvironment,
  generationGovernanceValidationStatus,
  generationGovernanceVersionStatus,
} from './generation-governance'

export type TtsProviderCapabilities = {
  synthesis: boolean
  languages: string[]
}

// Input media has a separate lifecycle from generated audio; retained by immutable voice versions.
export const ttsReferenceAssets = pgTable(
  'tts_reference_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    storageBackend: text('storage_backend').notNull(),
    objectKey: text('object_key').notNull().unique(),
    sha256: text('sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    mimeType: text('mime_type').$type<'audio/wav' | 'audio/mpeg'>().notNull(),
    fileName: text('file_name').notNull(),
    durationMs: integer('duration_ms').notNull(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('tts_reference_assets_size', sql`${table.byteSize} > 0 and ${table.byteSize} <= 7340032`),
    check('tts_reference_assets_mime', sql`${table.mimeType} in ('audio/wav', 'audio/mpeg')`),
    check(
      'tts_reference_assets_duration',
      sql`${table.durationMs} > 0 and ${table.durationMs} <= 60000`,
    ),
    check('tts_reference_assets_sha256', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
  ],
)

export const ttsProviderVersions = pgTable(
  'tts_provider_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('inactive'),
    displayName: text('display_name').notNull(),
    remark: text('remark'),
    adapterKey: text('adapter_key').notNull(),
    baseUrl: text('base_url').notNull(),
    allowedEnvironments: jsonb('allowed_environments').$type<string[]>().notNull(),
    capabilities: jsonb('capabilities').$type<TtsProviderCapabilities>().notNull(),
    encryptedCredentials: text('encrypted_credentials').notNull(),
    credentialsHint: text('credentials_hint').notNull(),
    credentialsEncryptionVersion: integer('credentials_encryption_version').notNull().default(1),
    credentialsUpdatedAt: timestamp('credentials_updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    validationStatus: generationGovernanceValidationStatus('validation_status')
      .notNull()
      .default('pending'),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>(),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    validatedByAdminUserId: text('validated_by_admin_user_id').references(() => adminUsers.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    activatedByAdminUserId: text('activated_by_admin_user_id').references(() => adminUsers.id),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('tts_provider_versions_code_version_idx').on(table.code, table.version),
    // One speech service is active per environment (ADR 0077).
    uniqueIndex('tts_provider_versions_single_active_idx')
      .on(table.status)
      .where(sql`${table.status} = 'active'`),
    index('tts_provider_versions_status_created_idx').on(table.status, table.createdAt),
    check('tts_provider_versions_positive_version', sql`${table.version} > 0`),
    check(
      'tts_provider_versions_credentials_hint_length',
      sql`length(${table.credentialsHint}) <= 4`,
    ),
    check(
      'tts_provider_versions_credentials_encryption_version',
      sql`${table.credentialsEncryptionVersion} = 1`,
    ),
  ],
)

export const ttsVoiceVersions = pgTable(
  'tts_voice_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerCode: text('provider_code').notNull(),
    voiceCode: text('voice_code').notNull(),
    version: integer('version').notNull(),
    status: generationGovernanceVersionStatus('status').notNull().default('inactive'),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => ttsProviderVersions.id),
    supplierVoiceId: text('supplier_voice_id').notNull(),
    mode: text('mode').$type<'direct' | 'reference'>().notNull().default('direct'),
    synthesisModel: text('synthesis_model'),
    referenceAssetId: uuid('reference_asset_id').references(() => ttsReferenceAssets.id),
    /** What the reference audio says, for presets that send it with the audio (ADR 0111). */
    referenceText: text('reference_text'),
    preparationId: uuid('preparation_id').references(() => ttsVoicePreparations.id),
    displayName: text('display_name').notNull(),
    language: text('language').notNull(),
    accent: text('accent').$type<TtsAccentRequirement>(),
    allowedEnvironments: jsonb('allowed_environments').$type<string[]>().notNull(),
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
    uniqueIndex('tts_voice_versions_code_version_idx').on(
      table.providerCode,
      table.voiceCode,
      table.version,
    ),
    uniqueIndex('tts_voice_versions_supplier_version_idx').on(
      table.providerVersionId,
      table.supplierVoiceId,
      table.version,
    ),
    uniqueIndex('tts_voice_versions_one_active_idx')
      .on(table.providerCode, table.voiceCode)
      .where(sql`${table.status} = 'active'`),
    index('tts_voice_versions_provider_status_idx').on(table.providerVersionId, table.status),
    check('tts_voice_versions_positive_version', sql`${table.version} > 0`),
    check('tts_voice_versions_language', sql`${table.language} = 'en'`),
    check('tts_voice_versions_accent', sql`${table.accent} in ('american', 'british')`),
    check(
      'tts_voice_versions_mode',
      sql`(${table.mode} = 'direct' and ${table.referenceAssetId} is null and ${table.preparationId} is null) or (${table.mode} = 'reference' and ${table.referenceAssetId} is not null and ${table.synthesisModel} is not null)`,
    ),
    check(
      'tts_voice_versions_reference_text',
      sql`${table.referenceText} is null or (${table.mode} = 'reference' and char_length(${table.referenceText}) between 1 and 500)`,
    ),
  ],
)

export const ttsVoicePreparations = pgTable(
  'tts_voice_preparations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => ttsProviderVersions.id),
    referenceAssetId: uuid('reference_asset_id')
      .notNull()
      .references(() => ttsReferenceAssets.id),
    targetModel: text('target_model').notNull(),
    prefix: text('prefix').notNull(),
    state: text('state')
      .$type<'pending' | 'submitting' | 'preparing' | 'ready' | 'failed' | 'unknown'>()
      .notNull()
      .default('pending'),
    supplierVoiceId: text('supplier_voice_id'),
    errorCode: text('error_code'),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    createdByAdminUserId: text('created_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tts_voice_preparations_poll_idx').on(table.state, table.nextAttemptAt),
    check(
      'tts_voice_preparations_state',
      sql`${table.state} in ('pending', 'submitting', 'preparing', 'ready', 'failed', 'unknown')`,
    ),
    check(
      'tts_voice_preparations_identity',
      sql`${table.state} not in ('preparing', 'ready') or ${table.supplierVoiceId} is not null`,
    ),
  ],
)

// Keyed by the stable codes rather than a version row, so the choice survives new versions.
// Historical defaults used to initialize the business parameter. Only the active service's are used.
export const ttsDefaultVoices = pgTable(
  'tts_default_voices',
  {
    providerCode: text('provider_code').notNull(),
    accent: text('accent').$type<TtsAccentRequirement>().notNull(),
    voiceCode: text('voice_code').notNull(),
    updatedByAdminUserId: text('updated_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.providerCode, table.accent] }),
    check('tts_default_voices_accent', sql`${table.accent} in ('american', 'british')`),
  ],
)

export const ttsConnectionChecks = pgTable(
  'tts_connection_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    providerVersionId: uuid('provider_version_id')
      .notNull()
      .references(() => ttsProviderVersions.id),
    environment: generationEnvironment('environment').notNull(),
    status: generationConnectionCheckStatus('status').notNull(),
    latencyMs: integer('latency_ms'),
    errorCode: text('error_code'),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    checkedByAdminUserId: text('checked_by_admin_user_id')
      .notNull()
      .references(() => adminUsers.id),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tts_connection_checks_provider_environment_idx').on(
      table.providerVersionId,
      table.environment,
      table.checkedAt,
    ),
    check(
      'tts_connection_checks_latency_nonnegative',
      sql`${table.latencyMs} is null or ${table.latencyMs} >= 0`,
    ),
  ],
)
